const { app, BrowserWindow, Menu, Notification, Tray, net, shell } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { EventEmitter, once, on } = require('node:events');
const updates = require('./updates');
const i18n = require('./i18n');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenmeter-update-ui-'));
app.setPath('userData', data);
fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({
  accounts: [], hotkey: 'Ctrl+Alt+Shift+F10', lang: 'ko', customSetting: 'preserved',
}));
process.env.TOKENMETER_DEMO = '1';
delete process.env.TOKENMETER_SHOT;

const events = new EventEmitter();
const notices = [];
let menu, requestCount = 0, downloadRequests = 0, mode = 'current', installCalls = 0;
let currentTag = 'v99.0.0';
let initialResponse;
const initial = new Promise(resolve => { initialResponse = resolve; });
let downloadGate = null;
const body = Buffer.from('verified installer UI fixture');

function releaseFor(tag) {
  const version = tag.replace(/^v/i, '');
  const asset = process.platform === 'darwin' ? `TokenMeter-${version}-mac-${process.arch}.zip` : `TokenMeter-Setup-${version}.exe`;
  return {
    tag_name: tag, html_url: `https://github.com/HSoo-Kim/TokenMeter/releases/tag/${tag}`,
    assets: [{
      name: asset,
      browser_download_url: `https://github.com/HSoo-Kim/TokenMeter/releases/download/${tag}/${asset}`,
      digest: `sha256:${createHash('sha256').update(body).digest('hex')}`, size: body.length,
    }],
  };
}

const build = Menu.buildFromTemplate.bind(Menu);
Menu.buildFromTemplate = template => {
  const result = build(template);
  if (result.getMenuItemById('check-updates')) {
    menu = result;
    events.emit('menu');
  }
  return result;
};
// Windows announces through the tray balloon, macOS through Notification Center.
Tray.prototype.displayBalloon = options => { notices.push(options.content); };
Notification.prototype.show = function () { notices.push(this.body); };
const t = i18n('ko');
net.fetch = async url => {
  if (url.endsWith('/releases/latest')) {
    requestCount++;
    if (requestCount === 1) { events.emit('initial'); await initial; }
    if (mode === 'check-error') return new Response(null, { status: 503 });
    if (mode === 'unknown') return new Response(null, { status: 404 });
    if (mode === 'current') return Response.json(releaseFor(`v${app.getVersion()}`));
    if (mode === 'older') return Response.json(releaseFor('v1.0.0'));
    return Response.json(releaseFor(currentTag));
  }
  downloadRequests++;
  events.emit('download-started');
  if (downloadGate) await downloadGate;
  const active = releaseFor(currentTag);
  assert.equal(url, active.assets[0].browser_download_url);
  return new Response(mode === 'bad-download' ? Buffer.alloc(body.length) : body);
};
let opened;
shell.openExternal = async url => { opened = url; };
updates.install = async (file, executable) => {
  installCalls++;
  assert.deepEqual(fs.readFileSync(file), body);
  assert.equal(executable, process.execPath);
};
const nativeInterval = global.setInterval;
let autoCheck;
global.setInterval = (callback, interval, ...args) => {
  if (interval === 6 * 60 * 60 * 1000) autoCheck = callback;
  return nativeInterval(callback, interval, ...args);
};
const fail = error => { console.error(error); app.exit(1); };
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
const timeout = setTimeout(() => fail(new Error('Update UI test did not finish')), 25000);
const item = id => menu.getMenuItemById(id);
async function waitMenu(predicate) {
  while (!predicate()) await once(events, 'menu', { signal: AbortSignal.timeout(10000) });
}
async function actionAndMenu(action, predicate) {
  const changed = (async () => {
    for await (const _event of on(events, 'menu', { signal: AbortSignal.timeout(10000) })) {
      if (predicate()) return;
    }
  })();
  action();
  await changed;
}
async function readPanel(win) {
  await win.webContents.executeJavaScript('new Promise(r => setTimeout(r, 40))');
  return win.webContents.executeJavaScript(`(() => {
    const bar = document.querySelector('#updateBar');
    const btn = document.querySelector('#updateBtn');
    const rect = btn.getBoundingClientRect();
    return {
      hidden: bar.hidden || btn.hidden,
      disabled: btn.disabled,
      busy: btn.getAttribute('aria-busy'),
      text: btn.textContent.trim(),
      visibleWithoutScroll: rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight && document.querySelector('#list').scrollTop === 0,
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  })()`);
}

const started = once(events, 'initial', { signal: AbortSignal.timeout(10000) });
require('./main.js');
app.whenReady().then(async () => {
  await started;
  const win = BrowserWindow.getAllWindows()[0];
  if (win.webContents.isLoading()) await once(win.webContents, 'did-finish-load', { signal: AbortSignal.timeout(10000) });

  // 1. Before initial check resolves: tray install hidden, panel button hidden, IPC install rejected by main
  assert.equal(item('check-updates').enabled, false);
  assert.equal(item('install-update').visible, false);
  assert.equal((await readPanel(win)).hidden, true, 'no update button before check completes');
  const noopResult = await win.webContents.executeJavaScript('api.installUpdate({ url: "https://evil.example/bad.exe" })');
  assert.equal(noopResult.started, false, 'main rejects install-update when no verified update is available');
  assert.equal(opened, undefined);
  assert.equal(downloadRequests, 0);

  // 2. Current, older, and unknown (404) versions never show the panel button or tray install item
  const finishedCurrent = waitMenu(() => item('check-updates').enabled);
  initialResponse();
  await finishedCurrent;
  assert.equal(item('install-update').visible, false);
  assert.equal((await readPanel(win)).hidden, true, 'no button on current version');

  for (const checkMode of ['older', 'unknown']) {
    mode = checkMode;
    await actionAndMenu(() => item('check-updates').click(), () => item('check-updates').enabled);
    assert.equal(item('install-update').visible, false, `tray install hidden on ${checkMode}`);
    assert.equal((await readPanel(win)).hidden, true, `panel button hidden on ${checkMode}`);
  }
  assert.equal(downloadRequests, 0);

  // 3. Check completes while panel is OPEN -> button becomes visible immediately without scrolling, localized ko/en/zh, keyboard focusable
  win.show();
  mode = 'valid';
  currentTag = 'v99.0.0';
  const noticesBefore = notices.length;
  await actionAndMenu(() => item('check-updates').click(), () => item('install-update').visible && item('check-updates').enabled);
  assert.equal(notices.length, noticesBefore + 1, 'newer stable release notifies once');
  assert.equal(downloadRequests, 0, 'showing update button never downloads installer');

  let panel = await readPanel(win);
  assert.equal(panel.hidden, false, 'panel button visible on check completion while open');
  assert.equal(panel.disabled, false);
  assert.equal(panel.text, 'v99.0.0 업데이트');
  assert.equal(panel.visibleWithoutScroll, true, 'panel button visible without scrolling');
  assert.equal(panel.overflow, false);
  const focused = await win.webContents.executeJavaScript('(() => { const b = document.querySelector("#updateBtn"); b.focus(); return document.activeElement === b; })()');
  assert.equal(focused, true, 'panel button supports keyboard focus');

  // Verify en/zh/ko localization on live panel
  for (const [lang, expected] of [['en', 'Update to v99.0.0'], ['zh', '更新到 v99.0.0'], ['ko', 'v99.0.0 업데이트']]) {
    await win.webContents.executeJavaScript(`api.setLang(${JSON.stringify(lang)})`);
    panel = await readPanel(win);
    assert.equal(panel.text, expected, `localized button label for ${lang}`);
    assert.equal(panel.overflow, false);
  }
  for (const lang of ['ko', 'en', 'zh']) {
    assert.ok(i18n(lang).trayCheckUpdates);
    assert.ok(i18n(lang).trayInstallUpdate('v99.0.0'));
  }

  // 4. Preserve automatic-check deduplication, toggle persistence, manual check, and check-error handling
  assert.equal(typeof autoCheck, 'function');
  const noticesAfterFirst = notices.length;
  await autoCheck();
  assert.equal(notices.length, noticesAfterFirst, 'periodic checks do not repeat the same notification');
  assert.equal(item('auto-updates').checked, true);
  item('auto-updates').click(item('auto-updates'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'config.json'))).checkForUpdates, false);
  const requests = requestCount;
  await autoCheck();
  assert.equal(requestCount, requests, 'disabled automatic checks do not request releases');
  await actionAndMenu(() => item('check-updates').click(), () => item('check-updates').enabled);
  assert.equal(requestCount, requests + 1, 'manual checking still works');
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'config.json'))).customSetting, 'preserved');

  mode = 'check-error';
  await actionAndMenu(() => item('check-updates').click(), () => item('check-updates').enabled);
  assert.equal(notices.at(-1), t.updateCheckFailed);
  assert.equal(item('check-updates').enabled, true);

  // 5. Check completes while panel is HIDDEN -> button is immediately visible on next open
  win.hide();
  assert.equal(win.isVisible(), false);
  mode = 'valid';
  currentTag = 'v99.1.0';
  await actionAndMenu(() => item('check-updates').click(), () => item('check-updates').enabled && item('install-update').label.includes('v99.1.0'));
  app.emit('second-instance');
  assert.equal(win.isVisible(), true);
  panel = await readPanel(win);
  assert.equal(panel.hidden, false, 'panel button immediately visible on next open');
  assert.equal(panel.text, 'v99.1.0 업데이트');
  assert.equal(downloadRequests, 0, 'still no downloads before clicking update');

  // 6. Source-mode official release-page fallback via panel button + main ignores renderer-supplied URLs/paths/releases
  await actionAndMenu(() => win.webContents.executeJavaScript('document.querySelector("#updateBtn").click()'),
    () => item('install-update').enabled);
  assert.equal(opened, 'https://github.com/HSoo-Kim/TokenMeter/releases/tag/v99.1.0', 'source runs open official release page');
  assert.equal(installCalls, 0);
  assert.equal(downloadRequests, 0);

  opened = undefined;
  await actionAndMenu(() => win.webContents.executeJavaScript(
    'api.installUpdate({ url: "https://evil.example/payload.exe", path: "C:\\\\evil.exe", release: { tag: "v999.0.0", url: "https://evil.example" } })'
  ), () => item('install-update').enabled);
  assert.equal(opened, 'https://github.com/HSoo-Kim/TokenMeter/releases/tag/v99.1.0', 'main ignores renderer-supplied URLs/paths/releases');

  // 7. Packaged mode: disabled while installing, duplicate clicks blocked, error retry, then verified install handoff
  Object.defineProperty(app, 'isPackaged', { value: true, configurable: true });
  mode = 'bad-download';
  let releaseDownload;
  downloadGate = new Promise(resolve => { releaseDownload = resolve; });
  const dlStarted = once(events, 'download-started', { signal: AbortSignal.timeout(10000) });
  win.webContents.executeJavaScript('document.querySelector("#updateBtn").click()');
  await dlStarted;

  panel = await readPanel(win);
  assert.equal(panel.disabled, true, 'panel button disabled while installing');
  assert.equal(panel.busy, 'true', 'panel button sets aria-busy while installing');
  assert.equal(panel.text, '업데이트 중…');
  assert.equal(item('install-update').enabled, false, 'tray install item disabled while installing');

  // Duplicate UI click and direct IPC invocation while installing must be ignored
  const dupRes = await win.webContents.executeJavaScript('document.querySelector("#updateBtn").click(); api.installUpdate();');
  assert.equal(dupRes.started, false, 'main blocks duplicate install while already installing');
  assert.equal(downloadRequests, 1, 'no duplicate download started');

  const afterFailure = waitMenu(() => item('install-update').enabled);
  releaseDownload();
  downloadGate = null;
  await afterFailure;
  assert.equal(installCalls, 0, 'tampered download never reaches the installer');
  assert.equal(notices.at(-1), t.updateInstallFailed);
  panel = await readPanel(win);
  assert.equal(panel.hidden, false, 'button stays visible after failed install for retry');
  assert.equal(panel.disabled, false, 'button re-enables after failed install for retry');
  assert.equal(panel.busy, 'false');
  assert.equal(panel.text, 'v99.1.0 업데이트');

  // Successful retry via panel button
  mode = 'valid';
  app.on('will-quit', () => {
    assert.equal(installCalls, 1, 'successful retry handoff quits only after launching the verified installer');
    clearTimeout(timeout);
    console.log('PASS: panel update button (hidden/open/reopen/ko/en/zh/focus/disabled/duplicate/retry/IPC validation/source fallback) + tray checks + verified install handoff');
  });
  win.webContents.executeJavaScript('document.querySelector("#updateBtn").click()');
}).catch(fail);
