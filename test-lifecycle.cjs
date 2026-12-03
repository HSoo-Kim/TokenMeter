const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenmeter-lifecycle-'));
app.setPath('userData', data);
fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ accounts: [], hotkey: 'Ctrl+Alt+Shift+F11' }));
process.env.TOKENMETER_DEMO = '1';
delete process.env.TOKENMETER_SHOT;
const fail = error => { console.error(error); app.exit(1); };
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
const timeout = setTimeout(() => fail(new Error('App did not quit')), 10000);

require('./main.js');
app.whenReady().then(async () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (win.webContents.isLoading()) await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  win.close();
  assert.equal(win.isDestroyed(), false, 'native Close keeps the panel alive');
  assert.equal(win.isVisible(), false, 'native Close hides the panel');
  app.emit('second-instance');
  assert.equal(win.isVisible(), true, 'the normal reopen handler still works');
  win.hide();
  const events = fs.readFileSync(path.join(data, 'lifecycle.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line).event);
  assert.ok(events.includes('start'));
  assert.ok(events.includes('window-close-hidden'));
  app.on('will-quit', () => {
    assert.equal(win.isDestroyed(), true, 'explicit Quit destroys the panel');
    clearTimeout(timeout);
    console.log('PASS: close, hide, reopen, lifecycle logging, and explicit Quit');
  });
  app.quit();
}).catch(fail);
