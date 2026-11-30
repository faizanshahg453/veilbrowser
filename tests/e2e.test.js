const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { EventEmitter } = require('events');

const { AppLogger } = require('../src/main/logger');
const { AppUpdater } = require('../src/main/updater');
const { SelectorRegistry } = require('../src/main/selectorRegistry');
const { ProfileStore } = require('../src/main/profileStore');
const { BrowserLauncher } = require('../src/main/browserLauncher');
const { detectInstalledBrowsers } = require('../src/main/browserManager');
const { generateTotp } = require('../src/main/totp');
const { exportCookiesViaCdp } = require('../src/main/cookieManager');
const cdp = require('../src/mcp/cdpClient');

test('AppLogger writes, rotates, and reads recent log lines', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-log-'));
  try {
    const logger = new AppLogger(tmpDir, { maxBytes: 250 });
    for (let i = 0; i < 12; i++) {
      logger.info('test', `Log entry number ${i} with padding text`);
    }
    assert.ok(fs.existsSync(logger.logPath));
    assert.ok(fs.existsSync(`${logger.logPath}.1`));
    const recent = logger.readRecent(3);
    assert.match(recent, /Log entry number 11/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AppUpdater handles dev mode and packaged autoUpdater lifecycle events', async () => {
  const devUpdater = new AppUpdater({ isPackaged: false, version: '1.0.0' });
  const devStatus = await devUpdater.checkForUpdates();
  assert.equal(devStatus.state, 'dev');

  const fakeAu = new EventEmitter();
  fakeAu.checkForUpdates = async () => {
    fakeAu.emit('checking-for-update');
    fakeAu.emit('update-available', { version: '1.1.0' });
  };
  fakeAu.downloadUpdate = async () => {
    fakeAu.emit('download-progress', { percent: 50 });
    fakeAu.emit('update-downloaded', { version: '1.1.0' });
  };
  fakeAu.quitAndInstall = () => {};

  const prodUpdater = new AppUpdater({ isPackaged: true, version: '1.0.0', autoUpdater: fakeAu });
  const st1 = await prodUpdater.checkForUpdates();
  assert.equal(st1.state, 'available');
  assert.equal(st1.availableVersion, '1.1.0');

  const st2 = await prodUpdater.downloadUpdate();
  assert.equal(st2.state, 'downloaded');
  assert.equal(prodUpdater.quitAndInstall(), true);
});

test('SelectorRegistry merges local and remote HTTP selector overrides', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-sel-'));
  const srv = http.createServer((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      publish: { instagram: { submitText: 'Share Now' } }
    }));
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;

  try {
    const reg = new SelectorRegistry(tmpDir);
    reg.setOverride('login', 'facebook', { submitSel: '#custom-login-btn' });
    const mergedLogin = reg.getStrategy('login', 'facebook', { facebook: { loginUrl: 'https://fb.com', submitSel: '#old' } });
    assert.equal(mergedLogin.submitSel, '#custom-login-btn');
    assert.equal(mergedLogin.loginUrl, 'https://fb.com');

    await reg.syncFromUrl(`http://127.0.0.1:${port}/selectors.json`);
    const mergedPub = reg.getStrategy('publish', 'instagram', { instagram: { submitText: 'Share' } });
    assert.equal(mergedPub.submitText, 'Share Now');
  } finally {
    await new Promise(r => srv.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Real Chrome CDP end-to-end: anti-detect injection, TOTP login, cookie export, and carousel file upload', async (t) => {
  const chromium = detectInstalledBrowsers().find(b => b.engine === 'chromium');
  if (!chromium) {
    t.skip('No Chromium browser installed on host');
    return;
  }

  const secret = 'JBSWY3DPEHPK3PXP';
  const server = http.createServer((req, res) => {
    if (req.url === '/login') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(`
        <form id="f">
          <input name="email" id="email" />
          <input name="pass" id="pass" type="password" />
          <input name="totpPin" id="totp" />
          <button id="login-btn" type="button" onclick="
            document.cookie = 'session_ok=' + document.getElementById('totp').value + '; path=/';
            document.getElementById('status').textContent = 'LOGGED_IN';
          ">Sign In</button>
          <div id="status">WAIT</div>
        </form>
      `);
    }
    if (req.url === '/compose') {
      res.setHeader('Content-Type', 'text/html');
      return res.end(`
        <div>
          <input id="title" type="text" />
          <textarea id="caption"></textarea>
          <input id="media" type="file" multiple onchange="
            document.getElementById('files-out').textContent = Array.from(this.files).map(f => f.name).join(',');
          " />
          <div id="files-out">NONE</div>
        </div>
      `);
    }
    res.statusCode = 404;
    res.end('Not found');
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-e2e-'));
  const img1 = path.join(tmpDir, 'slide1.png');
  const img2 = path.join(tmpDir, 'slide2.png');
  fs.writeFileSync(img1, 'png1');
  fs.writeFileSync(img2, 'png2');

  const store = new ProfileStore(tmpDir);
  store.saveSettings({ browserPath: chromium.path, lowRamMode: true, autoCleanCache: true });
  const launcher = new BrowserLauncher(store);
  const prof = store.create({ name: 'E2E Chrome', osPreset: 'windows11', startUrl: `http://127.0.0.1:${port}/login` });

  try {
    const launchRes = await launcher.launch(prof.id, { enableCdp: true, skipProxyCheck: true });
    assert.ok(launchRes.cdpPort > 0);
    const targets = await cdp.waitForCdpReady(launchRes.cdpPort, 12000);
    const tid = targets[0].targetId;

    await cdp.navigate(launchRes.cdpPort, tid, { url: `http://127.0.0.1:${port}/login`, waitUntil: 'load' });

    // Verify anti-detect MAIN-world script is active inside real Chrome
    const fpCheck = await cdp.evaluate(launchRes.cdpPort, tid, {
      expression: '({ webdriver: navigator.webdriver, ua: navigator.userAgent })'
    });
    assert.equal(fpCheck.value.webdriver, false);
    assert.ok(fpCheck.value.ua.startsWith('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'));

    // Fill login + TOTP 2FA and click Sign In
    const code = generateTotp(secret);
    await cdp.type(launchRes.cdpPort, tid, { selector: '#email', text: 'creator@example.com' });
    await cdp.type(launchRes.cdpPort, tid, { selector: '#pass', text: 'SuperSecret123' });
    await cdp.type(launchRes.cdpPort, tid, { selector: '#totp', text: code });
    await cdp.click(launchRes.cdpPort, tid, { selector: '#login-btn' });
    await cdp.waitFor(launchRes.cdpPort, tid, { text: 'LOGGED_IN', timeoutMs: 5000 });

    const cookies = await exportCookiesViaCdp(launchRes.cdpPort);
    assert.ok(cookies.some(c => c.name === 'session_ok' && c.value === code));

    // Navigate to compose and test multi-file carousel upload + screenshot
    await cdp.navigate(launchRes.cdpPort, tid, { url: `http://127.0.0.1:${port}/compose`, waitUntil: 'load' });
    await cdp.setInputFiles(launchRes.cdpPort, tid, { selector: '#media', files: [img1, img2] });
    await cdp.waitFor(launchRes.cdpPort, tid, { text: 'slide1.png,slide2.png', timeoutMs: 5000 });

    const pageInfo = await cdp.getPageInfo(launchRes.cdpPort, tid);
    assert.ok(pageInfo.elements.length >= 3);

    const shot = await cdp.screenshot(launchRes.cdpPort, tid);
    assert.equal(shot.mimeType, 'image/png');
    assert.ok(shot.data.length > 100);
  } finally {
    await launcher.stopAll();
    await new Promise(r => setTimeout(r, 1200));
    await new Promise(r => server.close(r));
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (_) {}
  }
});
