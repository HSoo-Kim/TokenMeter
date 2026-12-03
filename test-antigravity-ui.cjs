const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const i18n = require('./i18n');

app.disableHardwareAcceleration();
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'tokenmeter-ag-ui-')));
const fail = error => { console.error(error); app.exit(1); };
process.on('unhandledRejection', fail);
const timeout = setTimeout(() => fail(new Error('Antigravity UI test timed out')), 30000);
const evidence = process.env.TOKENMETER_QA_DIR || path.join(os.tmpdir(), 'tokenmeter-antigravity-ui');
fs.mkdirSync(evidence, { recursive: true });

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 400, height: 600, frame: false, show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  let maxHeight = 600;
  ipcMain.handle('resize', (_, h) => win.setSize(400, Math.min(h, maxHeight)));
  let installClicks = 0;
  ipcMain.handle('install-update', () => { installClicks++; return { started: true }; });
  await win.loadFile(path.join(__dirname, 'index.html'));

  // 1. Initial on-demand loading state (no false "Login required" flash, spinner active, update button hidden)
  win.webContents.send('state', {
    list: [{ id: 'antigravity-1', type: 'antigravity', loading: true }],
    hotkey: 'Ctrl+Alt+U', theme: 'dark', lang: 'ko', update: null,
  });
  await win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const loadingState = await win.webContents.executeJavaScript(`(() => ({
    text: document.querySelector('.card').innerText,
    hasBtn: !!document.querySelector('.card .btn'),
    spinning: document.querySelector('#refresh').classList.contains('spin'),
    ariaBusy: document.querySelector('#refresh').getAttribute('aria-busy'),
    updateHidden: document.querySelector('#updateBtn').hidden && document.querySelector('#updateBar').hidden,
  }))()`);
  assert.match(loadingState.text, /불러오는 중/);
  assert.equal(loadingState.hasBtn, false);
  assert.equal(loadingState.spinning, true);
  assert.equal(loadingState.ariaBusy, 'true');
  assert.equal(loadingState.updateHidden, true);

  // 2. Stale Gemini-only reading preserved with timestamp + localized error + bundled local marks across en/ko/zh
  for (const lang of ['en', 'ko', 'zh']) {
    const t = i18n(lang);
    win.webContents.send('state', {
      list: [
        { id: 'codex-1', type: 'codex', name: 'codex@example.test', loggedIn: true, plan: 'pro',
          updatedAt: Date.parse('2026-12-03T10:50:00Z'), windows: [{ label: t.weekly, usedPct: 22 }] },
        { id: 'claude-1', type: 'claude', name: 'claude@example.test', loggedIn: true, plan: 'max 5x',
          updatedAt: Date.parse('2026-12-03T10:50:00Z'), windows: [{ label: t.fiveHour, usedPct: 40 }] },
        { id: 'gemini-web-1', type: 'gemini-web', name: 'web@example.test', loggedIn: true, plan: 'Pro',
          updatedAt: Date.parse('2026-12-03T10:50:00Z'), windows: [{ label: t.fiveHour, usedPct: 15 }] },
        { id: 'antigravity-1', type: 'antigravity', loggedIn: true, loading: false,
          updatedAt: Date.parse('2026-12-03T10:50:00Z'),
          error: t.antigravityTimeout,
          windows: [
            { label: `Gemini ${t.weekly}`, usedPct: 6.4, resetsAt: Date.parse('2026-12-08T06:58:10Z') },
            { label: `Gemini ${t.fiveHour}`, usedPct: 5.2, resetsAt: Date.parse('2026-12-03T15:08:21Z') },
          ],
        },
      ],
      hotkey: 'Ctrl+Alt+U', theme: 'dark', lang,
      update: { tag: 'v1.6.0', version: '1.6.0', installing: false },
    });
    await win.webContents.executeJavaScript(`Promise.all([...document.querySelectorAll('.mark img')].map(img => img.complete ? Promise.resolve() : new Promise(r => { img.onload = r; img.onerror = r; })))`);
    await win.webContents.executeJavaScript('new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 160))');
    const res = await win.webContents.executeJavaScript(`(() => {
      const btn = document.querySelector('#updateBtn');
      const rect = btn.getBoundingClientRect();
      btn.focus();
      const imgs = [...document.querySelectorAll('.mark img')].map(img => ({
        src: img.getAttribute('src'),
        ok: img.complete && img.naturalWidth > 0,
        fallback: img.closest('.mark').classList.contains('fallback'),
      }));
      const agCard = document.querySelector('.card[data-id="antigravity-1"]');
      return {
        overflow: document.documentElement.scrollWidth > innerWidth,
        clippedLabels: [...document.querySelectorAll('.lbl')].filter(el => el.scrollWidth > el.clientWidth).map(el => el.textContent),
        note: agCard.querySelector('.note')?.textContent || '',
        agWinCount: agCard.querySelectorAll('.win').length,
        agHasThirdParty: /claude|gpt/i.test(agCard.innerText),
        spinning: document.querySelector('#refresh').classList.contains('spin'),
        invalid: /NaN|Invalid Date/.test(document.body.innerText),
        imgs,
        updateText: btn.textContent.trim(),
        updateHidden: btn.hidden || document.querySelector('#updateBar').hidden,
        updateDisabled: btn.disabled,
        updateVisibleWithoutScroll: rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight && document.querySelector('#list').scrollTop === 0,
        updateFocused: document.activeElement === btn,
      };
    })()`);
    console.log(JSON.stringify({ lang, overflow: res.overflow, updateText: res.updateText, agWinCount: res.agWinCount }));
    assert.equal(res.overflow, false);
    assert.deepEqual(res.clippedLabels, []);
    assert.equal(res.agWinCount, 2);
    assert.equal(res.agHasThirdParty, false, 'Antigravity card must not show shared Claude/GPT pools');
    assert.ok(res.note.includes(t.antigravityTimeout));
    assert.equal(res.spinning, false);
    assert.equal(res.invalid, false);
    assert.equal(res.imgs.length, 4);
    for (const img of res.imgs) {
      assert.equal(img.ok, true, `bundled mark ${img.src} must load locally`);
      assert.equal(img.fallback, false, `bundled mark ${img.src} should not fall back`);
    }
    assert.equal(res.updateHidden, false);
    assert.equal(res.updateDisabled, false);
    assert.ok(res.updateText.includes('v1.6.0'));
    assert.equal(res.updateVisibleWithoutScroll, true);
    assert.equal(res.updateFocused, true);
  }

  // 3. Invalid / unknown update tags never render the button; short-height dark & light keep button visible without scrolling
  for (const bad of [null, undefined, {}, { tag: '' }, { tag: 'unknown' }, { tag: 'v1.6.0-beta.1' }]) {
    win.webContents.send('state', { list: [], hotkey: 'Ctrl+Alt+U', theme: 'dark', lang: 'en', update: bad });
    await win.webContents.executeJavaScript('new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 160))');
    const hidden = await win.webContents.executeJavaScript('document.querySelector("#updateBtn").hidden && document.querySelector("#updateBar").hidden');
    assert.equal(hidden, true, `invalid update state ${JSON.stringify(bad)} must keep update button hidden`);
  }

  // 4. Short height (420px) in both light and dark themes keeps update button visible without scrolling, and installing disables clicks
  maxHeight = 420;
  for (const theme of ['dark', 'light']) {
    win.setSize(400, 420);
    win.webContents.send('state', {
      list: [
        { id: 'codex-1', type: 'codex', name: 'codex@example.test', loggedIn: true, plan: 'pro', updatedAt: Date.now(), windows: [{ label: '주간', usedPct: 23 }] },
        { id: 'claude-1', type: 'claude', name: 'claude@example.test', loggedIn: true, plan: 'max 5x', updatedAt: Date.now(), windows: [{ label: '5시간', usedPct: 41 }, { label: '주간', usedPct: 12 }] },
        { id: 'antigravity-1', type: 'antigravity', name: 'dev@example.test', loggedIn: true, updatedAt: Date.now(), windows: [{ label: 'Gemini 주간', usedPct: 7 }, { label: 'Gemini 5시간', usedPct: 5 }] },
      ],
      hotkey: 'Ctrl+Alt+U', theme, lang: 'ko',
      update: { tag: 'v1.6.0', version: '1.6.0', installing: false },
    });
    await win.webContents.executeJavaScript('new Promise(r => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 160))');
    const vis = await win.webContents.executeJavaScript(`(() => {
      const r = document.querySelector('#updateBtn').getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, innerHeight, overflow: document.documentElement.scrollWidth > innerWidth };
    })()`);
    assert.equal(vis.overflow, false);
    assert.ok(vis.top >= 0 && vis.bottom <= vis.innerHeight);
    fs.writeFileSync(path.join(evidence, `panel-update-${theme}.png`), (await win.webContents.capturePage()).toPNG());
  }

  // 5. Installing state disables button and ignores clicks; retry state re-enables
  win.webContents.send('state', {
    list: [], hotkey: 'Ctrl+Alt+U', theme: 'dark', lang: 'en',
    update: { tag: 'v1.6.0', version: '1.6.0', installing: true },
  });
  await win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const installing = await win.webContents.executeJavaScript(`(() => {
    const btn = document.querySelector('#updateBtn');
    btn.click();
    return { disabled: btn.disabled, busy: btn.getAttribute('aria-busy'), text: btn.textContent.trim() };
  })()`);
  assert.equal(installing.disabled, true);
  assert.equal(installing.busy, 'true');
  assert.match(installing.text, /Updating/);
  assert.equal(installClicks, 0, 'disabled installing button must not trigger IPC');

  win.webContents.send('state', {
    list: [], hotkey: 'Ctrl+Alt+U', theme: 'dark', lang: 'en',
    update: { tag: 'v1.6.0', version: '1.6.0', installing: false },
  });
  await win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  await win.webContents.executeJavaScript('document.querySelector("#updateBtn").click()');
  await new Promise(r => setTimeout(r, 50));
  assert.equal(installClicks, 1, 're-enabled retry button triggers install-update IPC');

  console.log(`PASS: Antigravity loading/stale/Gemini-only UI, local marks, update button states & focus across en/ko/zh; screenshots=${evidence}`);
  clearTimeout(timeout);
  app.quit();
}).catch(fail);
