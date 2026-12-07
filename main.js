const { app, BrowserWindow, Tray, Menu, Notification, nativeImage, nativeTheme, globalShortcut, ipcMain, screen, shell, dialog, powerMonitor } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
const providers = require('./providers');
const { createPoller } = require('./poller');
const i18n = require('./i18n');
const updates = require('./updates');
const { net } = require('electron');
const MAC = process.platform === 'darwin';

app.setName('TokenMeter');
// This small panel needs no GPU; use software rendering across display changes.
app.disableHardwareAcceleration();
if (!app.requestSingleInstanceLock()) app.quit();

// ---- config ---------------------------------------------------------------
// userData, because __dirname is inside the read-only asar in a packaged build
const CFG_FILE = path.join(app.getPath('userData'), 'config.json');
const LOG_FILE = path.join(app.getPath('userData'), 'lifecycle.log');
function log(event, details) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, JSON.stringify({ time: new Date().toISOString(), pid: process.pid, event, details }) + '\n');
  } catch (error) { console.error('Unable to write lifecycle log:', error.message); }
}
log('start', { version: app.getVersion(), electron: process.versions.electron });
process.on('uncaughtExceptionMonitor', error => log('uncaught-exception', error.stack));
process.on('warning', warning => log('warning', warning.stack));
process.on('exit', code => log('exit', { code }));
app.on('render-process-gone', (_, __, details) => log('render-process-gone', details));
app.on('child-process-gone', (_, details) => log('child-process-gone', details));
const DEFAULT_CFG = {
  hotkey: 'Ctrl+Alt+U',
  theme: 'dark',
  lang: 'en',
  pollSeconds: 60,
  checkForUpdates: true,
  accounts: [
    { id: 'codex-1', type: 'codex', home: '~/.codex' },
    { id: 'codex-2', type: 'codex', home: '~/.codex-2' },
    { id: 'claude-1', type: 'claude', home: '~/.claude' },
  ],
};
const firstRun = !fs.existsSync(CFG_FILE);
const cfg = firstRun ? structuredClone(DEFAULT_CFG) : { ...DEFAULT_CFG, ...JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')) };
const saveCfg = () => fs.writeFileSync(CFG_FILE, JSON.stringify(cfg, null, 2));
if (firstRun) saveCfg();

// ---- state / polling -------------------------------------------------------
let availableUpdate = null, checkingUpdate = false, installingUpdate = false, notifiedUpdate = null;
let win, tray, trayContext, trayIconKey, pollTimer, updateTimer, suppressHide = false, quitting = false;
const poller = createPoller({
  providers,
  getAccounts: () => cfg.accounts,
  getLang: () => cfg.lang,
  i18n,
  onUpdate: () => { if (tray) push(); },
});
const { state } = poller;

// TOKENMETER_DEMO fills the window with fake accounts, for docs screenshots
const DEMO = process.env.TOKENMETER_DEMO && [
  { id: 'codex-1', type: 'codex', loggedIn: true, name: 'alex@example.com', plan: 'pro', updatedAt: Date.now(),
    windows: [{ label: i18n(cfg.lang).weekly, usedPct: 23, resetsAt: Date.now() + 4.3 * 864e5 }] },
  { id: 'codex-2', type: 'codex', loggedIn: true, name: 'alex.work@example.com', plan: 'plus', updatedAt: Date.now(),
    windows: [{ label: i18n(cfg.lang).weekly, usedPct: 68, resetsAt: Date.now() + 2.1 * 864e5 }] },
  { id: 'claude-1', type: 'claude', loggedIn: true, name: 'alex@example.com', plan: 'max 5x', updatedAt: Date.now(),
    windows: [{ label: i18n(cfg.lang).fiveHour, usedPct: 41, resetsAt: Date.now() + 2.7 * 36e5 },
              { label: i18n(cfg.lang).weekly, usedPct: 12, resetsAt: Date.now() + 3.8 * 864e5 },
              { label: i18n(cfg.lang).weekly + ' Opus', usedPct: 87, resetsAt: Date.now() + 3.8 * 864e5 }] },
];

async function poll(options = false) {
  if (quitting) return;
  if (DEMO) { DEMO.forEach(d => { state[d.id] = d; }); cfg.accounts = DEMO.map(({ id, type }) => ({ id, type, home: `~/.${id}` })); return push(); }
  return poller.poll(options);
}

const LANGS = ['en', 'zh', 'ko'];
const LANG_NAMES = [['ko', '한국어'], ['en', 'English'], ['zh', '中文']]; // dropdown order
function trayMenu() {
  const t = i18n(cfg.lang);
  trayContext = Menu.buildFromTemplate([
    { label: t.trayOpenClose, click: toggle },
    { label: t.trayRefresh, click: () => poll({ force: true, onDemand: true }) },
    { type: 'separator' },
    { label: t.trayAutostart, type: 'checkbox', checked: isAutostart(), enabled: canAutostart, click: m => autostart(m.checked) },
    { label: t.trayOpenConfig, click: () => shell.openPath(CFG_FILE) },
    { type: 'separator' },
    { id: 'check-updates', label: t.trayCheckUpdates, enabled: !checkingUpdate && !installingUpdate, click: () => checkForUpdate(true) },
    { id: 'auto-updates', label: t.trayAutoUpdates, type: 'checkbox', checked: cfg.checkForUpdates, click: m => {
      cfg.checkForUpdates = m.checked; saveCfg(); trayMenu();
      if (m.checked) checkForUpdate();
    } },
    { id: 'install-update', label: installingUpdate ? t.updateInstalling : t.trayInstallUpdate(availableUpdate?.tag || ''),
      visible: !!availableUpdate, enabled: !installingUpdate, click: installUpdate },
    { type: 'separator' },
    { label: t.trayQuit, click: () => app.quit() },
  ]);
  // macOS: a menu attached with setContextMenu would also take the left click; see the right-click handler.
  if (!MAC) tray.setContextMenu(trayContext);
}

const updateState = () => (availableUpdate
  ? { tag: availableUpdate.tag, version: availableUpdate.version, installing: installingUpdate }
  : null);

function sendState() {
  if (!win || win.isDestroyed()) return;
  const list = cfg.accounts.map(a => state[a.id] || a);
  win.webContents.send('state', { list, hotkey: cfg.hotkey, theme: cfg.theme, lang: cfg.lang, update: updateState() });
}

function syncUpdateUI() {
  sendState();
  if (tray) trayMenu();
}

function push() {
  const list = cfg.accounts.map(a => state[a.id] || a);
  if (win && !win.isDestroyed()) {
    win.webContents.send('state', { list, hotkey: cfg.hotkey, theme: cfg.theme, lang: cfg.lang, update: updateState() });
  }
  if (!tray) return;
  const used = list.flatMap(s => (s.windows || []).map(w => w.usedPct));
  const worst = used.length ? Math.max(...used) : null;
  // Every new tray image holds a fresh HICON (1 USER + 3 GDI objects) until V8 collects it,
  // and push() runs after every account update; repaint only when the gauge changes.
  const iconKey = `${worst}|${MAC && nativeTheme.shouldUseDarkColors}`;
  if (iconKey !== trayIconKey) { trayIconKey = iconKey; tray.setImage(icon(worst)); }
  const t = i18n(cfg.lang);
  tray.setToolTip(list.map(s => {
    const p = providers[s.type];
    const summary = s.loggedIn
      ? (s.windows || []).map(w => `${w.label} ${Math.round(100 - w.usedPct)}% ${t.left}`).join(' · ') || '-'
      : (p?.onDemand && !s.error && !s.updatedAt ? t.antigravityOpenToCheck : t.loginRequired);
    return `${s.name || s.id}: ${summary}`;
  }).join('\n'));
  trayMenu();
}

// ---- updates ---------------------------------------------------------------
function updateNotice(content, iconType = 'info') {
  if (!MAC) return tray.displayBalloon({ title: 'TokenMeter', content, iconType, respectQuietTime: true });
  if (Notification.isSupported()) new Notification({ title: 'TokenMeter', body: content }).show();
}
async function checkForUpdate(manual = false) {
  if (checkingUpdate || installingUpdate || (!manual && !cfg.checkForUpdates)) return;
  checkingUpdate = true;
  if (tray) trayMenu();
  try {
    availableUpdate = await updates.check(app.getVersion(), (url, init) => net.fetch(url, init));
    const t = i18n(cfg.lang);
    if (availableUpdate && (manual || notifiedUpdate !== availableUpdate.tag)) {
      notifiedUpdate = availableUpdate.tag;
      updateNotice(t.updateAvailable(availableUpdate.tag));
    } else if (manual && !availableUpdate) updateNotice(t.updateCurrent(app.getVersion()));
  } catch (error) {
    console.error('Update check failed:', error.message);
    if (manual) updateNotice(i18n(cfg.lang).updateCheckFailed, 'warning');
  } finally {
    checkingUpdate = false;
    syncUpdateUI();
  }
}
async function installUpdate() {
  if (!availableUpdate || installingUpdate) return { started: false };
  installingUpdate = true;
  syncUpdateUI();
  let restart = false;
  let failed = false;
  try {
    if (!app.isPackaged || !availableUpdate.installer) {
      await shell.openExternal(availableUpdate.url);
    } else {
      updateNotice(i18n(cfg.lang).updateDownloading(availableUpdate.tag));
      const file = await updates.download(availableUpdate, path.join(app.getPath('userData'), 'updates'),
        (url, init) => net.fetch(url, init));
      await updates.install(file, process.execPath);
      restart = true;
    }
  } catch (error) {
    failed = true;
    console.error('Update install failed:', error.message);
    updateNotice(i18n(cfg.lang).updateInstallFailed, 'warning');
  } finally {
    installingUpdate = false;
    syncUpdateUI();
  }
  if (restart) app.quit();
  return { started: true, restart, failed };
}

// ---- tray icon: ring gauge rendered to PNG ---------------------------------
function png(w, h, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function icon(usedPct) {
  const S = 32, c = (S - 1) / 2, R = 14.5, r = 8.5, buf = Buffer.alloc(S * S * 4);
  const col = usedPct == null ? [150, 154, 170] : usedPct < 50 ? [52, 211, 153] : usedPct < 80 ? [251, 191, 36] : [248, 113, 113];
  // the unused track follows the macOS menu bar appearance; the Windows tray is always dark enough for white
  const track = MAC && !nativeTheme.shouldUseDarkColors ? [0, 0, 0] : [255, 255, 255];
  const frac = (usedPct ?? 0) / 100;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const dx = x - c, dy = y - c, d = Math.hypot(dx, dy);
    const cov = Math.min(1, Math.max(0, R + 0.5 - d)) * Math.min(1, Math.max(0, d - r + 0.5));
    if (cov <= 0) continue;
    let ang = Math.atan2(dx, -dy); if (ang < 0) ang += Math.PI * 2;
    const on = ang / (Math.PI * 2) <= frac;
    const [cr, cg, cb] = on ? col : track;
    const i = (y * S + x) * 4;
    buf[i] = cr; buf[i + 1] = cg; buf[i + 2] = cb; buf[i + 3] = Math.round(255 * cov * (on ? 1 : 0.3));
  }
  return nativeImage.createFromBuffer(png(S, S, buf), { scaleFactor: 2 });
}

// ---- window ----------------------------------------------------------------
const W = 400;
function place(h) {
  if (!win || win.isDestroyed()) return;
  if (MAC) {
    // drop down from the menu bar icon, on the display that holds it
    const t = tray.getBounds();
    const wa = screen.getDisplayNearestPoint({ x: Math.round(t.x + t.width / 2), y: t.y }).workArea;
    const H = Math.max(160, Math.min(Math.ceil(h), wa.height - 12));
    const x = t.width ? Math.round(t.x + t.width / 2 - W / 2) : wa.x + wa.width - W - 8;
    return win.setBounds({ x: Math.max(wa.x + 8, Math.min(x, wa.x + wa.width - W - 8)), y: wa.y + 6, width: W, height: H });
  }
  const wa = screen.getPrimaryDisplay().workArea;
  const H = Math.max(160, Math.min(Math.ceil(h), wa.height - 24));
  win.setBounds({ x: wa.x + wa.width - W - 12, y: wa.y + wa.height - H - 12, width: W, height: H });
}
function toggle() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible()) return hidePanel();
  sendState();
  place(win.getBounds().height);
  win.show(); win.focus();
  poll({ force: true, onDemand: true });
}
// macOS: also deactivate, so focus returns to the app that had it before the panel opened
function hidePanel() {
  if (!win || win.isDestroyed()) return;
  win.hide();
  if (MAC) app.hide();
}

// ---- login / logout ----------------------------------------------------------
async function login(a) {
  const home = a.home ? providers.expand(a.home) : '', p = providers[a.type], t = i18n(cfg.lang);
  if (!p.shared && home) fs.mkdirSync(home, { recursive: true });
  if (p.login) {
    try { await p.login(home, cfg.lang); await poll({ force: true, onDemand: !!p.onDemand }); }
    catch (error) {
      const prev = state[a.id] || {};
      const hasStale = Boolean(prev.loggedIn && Array.isArray(prev.windows) && prev.windows.length);
      state[a.id] = { ...a, ...prev, loggedIn: hasStale, loading: false, error: error.message };
      push();
    }
    return;
  }
  if (MAC) openTerminal(t.loginTitle(a.id), p.loginCmd, p.env(home), t.loginDone);
  else spawn('cmd.exe', ['/c', 'start', `"${t.loginTitle(a.id)}"`, 'cmd', '/c', `"${p.loginCmd} & echo. & echo ${t.loginDone} & pause"`],
    { env: { ...process.env, ...p.env(home) }, detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  const f = p.credFile(home);
  const stamp = async () => (p.stamp ? p.stamp(home) : fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0);
  const before = await stamp();
  let n = 0, busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    const changed = await stamp().then(now => now !== before, () => true);
    busy = false;
    if (changed || ++n > 150) { clearInterval(timer); poll({ force: true, onDemand: false }); }
  }, 2000);
}
// macOS: run the CLI login in Terminal from a self-deleting .command script in the per-user temp folder
function openTerminal(title, command, env, done) {
  const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const file = path.join(app.getPath('temp'), `tokenmeter-login-${Date.now()}.command`);
  fs.writeFileSync(file, [
    '#!/bin/sh', 'rm -f "$0"', `printf '\\033]0;%s\\007' ${q(title)}`,
    ...Object.entries(env).map(([k, v]) => (v == null ? `unset ${k}` : `export ${k}=${q(v)}`)),
    command, 'echo', `echo ${q(done)}`, 'read -r _',
  ].join('\n') + '\n', { mode: 0o700 });
  spawn('/usr/bin/open', ['-a', 'Terminal', file], { detached: true, stdio: 'ignore' }).unref();
}
async function logout(a) {
  const p = providers[a.type], home = a.home ? providers.expand(a.home) : '', f = p.credFile ? p.credFile(home) : '', t = i18n(cfg.lang);
  const service = p.keychainService?.(home);
  suppressHide = true;
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', buttons: [t.logoutConfirm, t.cancel], defaultId: 1, cancelId: 1,
    message: t.logoutTitle(state[a.id]?.name || a.id),
    detail: p.logout ? t.webLogoutDetail : service ? t.logoutKeychainDetail(service) : t.logoutDetail(f),
  });
  suppressHide = false;
  if (response === 0) {
    if (p.logout) await p.logout(home);
    else if (p.clear) await p.clear(home);
    else if (f) fs.rmSync(f, { force: true });
    poller.clearAccount(a.id); poll({ force: true, onDemand: false });
  }
}
function addAccount(type) {
  const p = providers[type];
  if (p.shared && cfg.accounts.some(a => a.type === type)) {
    const existing = cfg.accounts.find(a => a.type === type);
    return state[existing.id]?.loggedIn ? poll({ force: true, onDemand: true }) : login(existing);
  }
  let n = 1; while (cfg.accounts.some(a => a.id === `${type}-${n}`)) n++;
  const a = p.shared
    ? { id: `${type}-${n}`, type }
    : { id: `${type}-${n}`, type, home: p.accountHome ? p.accountHome(n) : `~/.${type}-${n}` };
  cfg.accounts.push(a); saveCfg();
  if (p.shared) { poll({ force: true, onDemand: true }); return; }
  poll({ force: true, onDemand: false }); login(a);
}
const move = (from, to) => { cfg.accounts.splice(to, 0, ...cfg.accounts.splice(from, 1)); saveCfg(); push(); };
const popup = template => { suppressHide = true; Menu.buildFromTemplate(template).popup({ window: win, callback: () => { suppressHide = false; } }); };

// ---- autostart -----------------------------------------------------------------
// macOS registers the app bundle itself; an unpackaged run would register Electron.app instead.
const canAutostart = !MAC || app.isPackaged;
const loginItem = MAC ? {} : app.isPackaged ? { path: process.execPath, args: [] } : { path: process.execPath, args: [path.resolve(__dirname)] };
// Electron's Windows getLoginItemSettings opens StartupApproved\Run and never closes it: one leaked
// registry handle per call. trayMenu() runs after every poll update, so ask once and track our own changes.
let autostartOn;
const autostart = on => { app.setLoginItemSettings({ openAtLogin: on, ...loginItem }); autostartOn = on; };
const isAutostart = () => canAutostart && (autostartOn ??= app.getLoginItemSettings(loginItem).openAtLogin);

// ---- settings ----------------------------------------------------------------------
function setHotkey(acc) {
  if (acc === cfg.hotkey) return { ok: true };
  globalShortcut.unregister(cfg.hotkey);
  if (!globalShortcut.register(acc, toggle)) { globalShortcut.register(cfg.hotkey, toggle); return { ok: false, error: i18n(cfg.lang).hotkeyFailed }; }
  cfg.hotkey = acc; saveCfg(); push();
  return { ok: true };
}

// ---- ipc -------------------------------------------------------------------------
ipcMain.handle('set-hotkey', (_, acc) => setHotkey(acc));
ipcMain.handle('set-theme', (_, t) => { cfg.theme = t === 'light' ? 'light' : 'dark'; saveCfg(); push(); });
ipcMain.handle('set-lang', (_, l) => { if (LANGS.includes(l)) { cfg.lang = l; saveCfg(); push(); } });
ipcMain.handle('reorder', (_, ids) => {          // ids: the account order the drag ended on
  const byId = new Map(cfg.accounts.map(a => [a.id, a]));
  const next = ids.map(id => byId.get(id)).filter(Boolean);
  for (const a of cfg.accounts) if (!ids.includes(a.id)) next.push(a);
  cfg.accounts = next; saveCfg(); push();
});
ipcMain.handle('menu-lang', () => popup(LANG_NAMES.map(([id, label]) => ({
  label, type: 'radio', checked: cfg.lang === id, click: () => { cfg.lang = id; saveCfg(); push(); },
}))));
ipcMain.handle('refresh', () => poll({ force: true, onDemand: true }));
ipcMain.handle('hide', () => hidePanel());
ipcMain.handle('resize', (_, h) => place(h));
// Always route through main's verified installUpdate(); ignore any renderer-supplied arguments.
ipcMain.handle('install-update', () => installUpdate());
ipcMain.handle('menu-add', () => { const t = i18n(cfg.lang); popup([
  { label: t.addCodex, click: () => addAccount('codex') },
  { label: t.addClaude, click: () => addAccount('claude') },
  { label: t.addGeminiWeb, click: () => addAccount('gemini-web') },
  { label: t.addGeminiCli, click: () => addAccount('gemini') },
  { label: t.addAntigravity, click: () => addAccount('antigravity') },
]); });
ipcMain.handle('menu', (_, id) => {
  const i = cfg.accounts.findIndex(x => x.id === id), a = cfg.accounts[i], s = state[id] || {}, t = i18n(cfg.lang);
  if (!a) return;
  const p = providers[a.type];
  const items = [
    { label: p?.shared ? t.openAntigravity : s.loggedIn ? t.reLoginWeb : t.loginWeb, click: () => login(a) },
    { label: t.logout, enabled: !!s.loggedIn && !p?.shared, click: () => logout(a) },
  ];
  if (!p?.shared && a.home) {
    items.push({ type: 'separator' }, { label: t.openCredFolder, click: () => shell.openPath(providers.expand(a.home)) });
  }
  items.push(
    { type: 'separator' },
    { label: t.moveUp, enabled: i > 0, click: () => move(i, i - 1) },
    { label: t.moveDown, enabled: i < cfg.accounts.length - 1, click: () => move(i, i + 1) },
    { type: 'separator' },
    { label: t.removeAccount, click: () => { cfg.accounts = cfg.accounts.filter(x => x.id !== id); saveCfg(); poller.clearAccount(id); push(); } },
  );
  popup(items);
});

// ---- boot --------------------------------------------------------------------------
app.whenReady().then(() => {
  if (MAC) app.dock?.hide(); // menu bar only; packaged builds also set LSUIElement
  for (const event of ['suspend', 'resume', 'lock-screen', 'unlock-screen']) powerMonitor.on(event, () => log(event));
  win = new BrowserWindow({
    // A transparent native window can stop painting after an RDP session switch,
    // even with software rendering. Keep the native surface opaque.
    width: W, height: 420, show: false, frame: false, transparent: false, resizable: false, movable: false,
    // macOS: with no Dock icon a minimized or full-screen panel would be hard to get back
    ...(MAC && { minimizable: false, maximizable: false, fullscreenable: false }),
    backgroundColor: cfg.theme === 'light' ? '#ffffff' : '#15161c',
    skipTaskbar: true, alwaysOnTop: true, webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  // macOS: open over full-screen apps and on whichever Space is current
  if (MAC) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    hidePanel();
    log('window-close-hidden');
  });
  win.on('session-end', () => log('session-end'));
  win.on('blur', () => { if (!suppressHide) win.hide(); });
  win.webContents.on('did-finish-load', push);
  if (process.env.TOKENMETER_SHOT) win.webContents.on('did-finish-load', () => setTimeout(async () => { // self-check: render once, save PNG, quit
    win.show(); await new Promise(r => setTimeout(r, 1500));
    fs.writeFileSync(process.env.TOKENMETER_SHOT, (await win.webContents.capturePage()).toPNG()); app.quit();
  }, 5000));

  tray = new Tray(icon(null));
  tray.on('click', toggle);
  if (MAC) {
    tray.setIgnoreDoubleClickEvents(true);
    tray.on('right-click', () => tray.popUpContextMenu(trayContext));
    nativeTheme.on('updated', push); // redraw the icon track for the new menu bar appearance
  }
  trayMenu();

  checkForUpdate();
  updateTimer = setInterval(checkForUpdate, 6 * 60 * 60 * 1000);

  const registered = globalShortcut.register(cfg.hotkey, toggle);
  log('hotkey', { accelerator: cfg.hotkey, registered });
  if (!registered) console.error('hotkey register failed:', cfg.hotkey);
  if (firstRun && canAutostart) autostart(true);
  app.on('second-instance', () => { if (!win.isVisible()) toggle(); });

  poll({ force: true, onDemand: false });
  pollTimer = setInterval(() => poll({ force: false, onDemand: false }), cfg.pollSeconds * 1000);
});
app.on('before-quit', () => {
  quitting = true;
  clearInterval(pollTimer);
  clearInterval(updateTimer);
  providers.antigravity.cleanup?.();
  log('before-quit');
});
app.on('will-quit', () => {
  providers.antigravity.cleanup?.();
  globalShortcut.unregisterAll();
  log('will-quit');
});
app.on('window-all-closed', e => { e.preventDefault(); log('window-all-closed'); });
