const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const http = require('http');
const net = require('net');
const { generateFingerprint, alignFingerprintToGeo, alignFingerprintToBrowser } = require('../src/main/fingerprintGenerator');
const { ProfileStore } = require('../src/main/profileStore');
const { parseProxy, startProxyBridge } = require('../src/main/proxyBridge');
const { writeProfileExtension, buildInjectScript } = require('../src/main/extensionBuilder');
const { LocalApiServer } = require('../src/main/localApiServer');
const { BrowserLauncher } = require('../src/main/browserLauncher');
const { detectInstalledBrowsers } = require('../src/main/browserManager');
const { extractExtId, extractZipFromCrx } = require('../src/main/extensionManager');
const { SyncManager } = require('../src/main/syncManager');
const { parseCookiesInput } = require('../src/main/cookieManager');
const { WarmupRunner, WARMUP_PRESETS } = require('../src/main/warmupRunner');
const { CloudSyncManager, encryptBuffer, decryptBuffer } = require('../src/main/cloudSync');

test('generateFingerprint produces coherent OS/GPU/seed profiles', () => {
  const macFp = generateFingerprint('macos_arm');
  assert.equal(macFp.platform, 'MacIntel');
  assert.match(macFp.webgl.vendor, /Apple/);
  assert.equal(macFp.screen.devicePixelRatio, 2);

  const winFp = generateFingerprint('windows11');
  assert.equal(winFp.platform, 'Win32');
  assert.match(winFp.userAgent, /Windows NT 10\.0/);
  assert.equal(typeof winFp.seed, 'number');
});

test('ProfileStore scales to 1,000 profiles with pagination and search', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-test-'));
  try {
    const store = new ProfileStore(tmpDir);
    const created = store.bulkCreate({
      count: 1000,
      prefix: 'Creator',
      group: 'TikTok',
      proxies: ['http://u:p@1.2.3.4:8080', 'socks5://u:p@5.6.7.8:1080']
    });
    assert.equal(created.length, 1000);

    const page1 = store.list({ page: 1, pageSize: 50 });
    assert.equal(page1.total, 1000);
    assert.equal(page1.totalPages, 20);
    assert.equal(page1.items.length, 50);

    const searchRes = store.list({ search: 'Creator 999' });
    assert.equal(searchRes.total, 1);
    assert.equal(searchRes.items[0].name, 'Creator 999');

    const seeds = new Set(created.map(p => p.fingerprint.seed));
    assert.ok(seeds.size > 990, 'Expected unique seeds across 1,000 profiles');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseProxy handles common HTTP and SOCKS5 formats', () => {
  const p1 = parseProxy('127.0.0.1:8080:alice:secret');
  assert.deepEqual(p1, { protocol: 'http', host: '127.0.0.1', port: 8080, username: 'alice', password: 'secret' });

  const p2 = parseProxy('socks5://bob:pw@10.0.0.1:1080');
  assert.deepEqual(p2, { protocol: 'socks5', host: '10.0.0.1', port: 1080, username: 'bob', password: 'pw' });
});

test('startProxyBridge binds locally and closes cleanly', async () => {
  const bridge = await startProxyBridge('http://user:pass@127.0.0.1:9999');
  assert.ok(bridge.port > 0);
  assert.equal(bridge.url, `http://127.0.0.1:${bridge.port}`);
  await bridge.close();
});

test('writeProfileExtension creates MV3 manifest and MAIN-world inject script', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-ext-'));
  try {
    const fp = generateFingerprint('windows11');
    writeProfileExtension(tmpDir, fp);
    const manifest = JSON.parse(fs.readFileSync(path.join(tmpDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.content_scripts[0].world, 'MAIN');
    const inject = fs.readFileSync(path.join(tmpDir, 'inject.js'), 'utf8');
    assert.ok(inject.includes(fp.webgl.renderer));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('generateFingerprint defaults to Asia/Karachi and alignFingerprintToGeo matches proxy location', () => {
  const fp = generateFingerprint('windows11');
  assert.equal(fp.timezone, 'Asia/Karachi');
  assert.equal(fp.locale, 'en-PK');
  assert.equal(fp.geolocation, null);

  const aligned = alignFingerprintToGeo(fp, {
    timezone: 'America/New_York',
    countryCode: 'US',
    lat: 40.7128,
    lon: -74.006
  });
  assert.equal(aligned.timezone, 'America/New_York');
  assert.equal(aligned.locale, 'en-US');
  assert.deepEqual(aligned.geolocation, { latitude: 40.7128, longitude: -74.006, accuracy: 25 });
});

test('ProfileStore supports folders, recycle bin restore/empty, and proxy pool', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-feat-'));
  try {
    const store = new ProfileStore(tmpDir);
    store.createFolder('TikTok');
    const prof = store.create({ name: 'TT-1', folder: 'TikTok', tags: ['us', 'warm'] });
    assert.equal(prof.folder, 'TikTok');
    assert.deepEqual(prof.tags, ['us', 'warm']);

    store.delete(prof.id);
    assert.equal(store.list().total, 0);
    assert.equal(store.listTrash().length, 1);

    store.restore(prof.id);
    assert.equal(store.list().total, 1);
    assert.equal(store.listTrash().length, 0);

    const added = store.addProxies(['http://u:p@1.2.3.4:8080']);
    assert.equal(added.length, 1);
    assert.equal(store.listProxies().length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('browserManager, extensionManager, and SyncManager core helpers work', () => {
  const browsers = detectInstalledBrowsers();
  assert.ok(Array.isArray(browsers));

  assert.equal(
    extractExtId('https://chromewebstore.google.com/detail/cookie-editor/hlkenndednhfkekhgcdicdfddnkalmdm'),
    'hlkenndednhfkekhgcdicdfddnkalmdm'
  );

  // Mock CRX3 header: "Cr24" + ver(3) + hdrLen(4) + 4-byte header + "PK" zip payload
  const hdr = Buffer.alloc(16);
  hdr.write('Cr24', 0, 'ascii');
  hdr.writeUInt32LE(3, 4);
  hdr.writeUInt32LE(4, 8);
  const payload = Buffer.from('PK\x03\x04test');
  const unzipped = extractZipFromCrx(Buffer.concat([hdr, payload]));
  assert.equal(unzipped.toString(), payload.toString());

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-sync-'));
  try {
    const sync = new SyncManager(tmpDir, null, null);
    const g = sync.createGroup({ name: 'Batch 1', profileIds: ['p1', 'p2', 'p3'], leaderId: 'p1' });
    assert.equal(sync.listGroups().length, 1);
    assert.equal(g.leaderId, 'p1');
    const tiles = sync._computeTiles(4, { x: 0, y: 0, width: 1920, height: 1080 });
    assert.equal(tiles.length, 4);
    assert.equal(tiles[1].x, 960);
    assert.equal(tiles[2].y, 540);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('cookieManager parses JSON and Netscape cookies and WarmupRunner initializes', () => {
  const jsonCookies = parseCookiesInput('[{"name":"sid","value":"abc","domain":".example.com","path":"/","secure":true}]');
  assert.equal(jsonCookies.length, 1);
  assert.equal(jsonCookies[0].name, 'sid');

  const netscape = '.example.com\tTRUE\t/\tTRUE\t1893456000\ttoken\txyz123';
  const txtCookies = parseCookiesInput(netscape);
  assert.equal(txtCookies.length, 1);
  assert.equal(txtCookies[0].value, 'xyz123');

  const runner = new WarmupRunner(null, null);
  assert.equal(runner.getStatus().running, false);
  assert.ok(WARMUP_PRESETS.general.length >= 5);
});

test('LocalApiServer enforces token auth and supports pagination', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-api-'));
  const store = new ProfileStore(tmpDir);
  assert.ok(store.settings.localApiToken.length >= 32);

  const fakeLauncher = { getRunningIds: () => ['p1'], launch: async () => ({ ok: true }), stop: async () => ({ ok: true }) };
  const api = new LocalApiServer(store, fakeLauncher);
  const info = await api.start(0);
  const port = api.server.address().port;

  const request = (reqPath, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method: 'GET', headers }, (res) => {
      let body = '';
      res.on('data', d => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(body) }));
    });
    req.on('error', reject);
    req.end();
  });

  try {
    const unauth = await request('/api/health');
    assert.equal(unauth.status, 401);

    const auth = await request('/api/health', { 'X-API-Key': info.token });
    assert.equal(auth.status, 200);
    assert.equal(auth.json.ok, true);

    store.bulkCreate({ count: 5 });
    const paged = await request('/api/profiles?page=1&pageSize=2', { Authorization: `Bearer ${info.token}` });
    assert.equal(paged.status, 200);
    assert.equal(paged.json.items.length, 2);
    assert.equal(paged.json.totalPages, 3);
  } finally {
    await api.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('startProxyBridge closes promptly even with open client sockets', async () => {
  const bridge = await startProxyBridge('http://127.0.0.1:9999');
  const sock = net.connect(bridge.port, '127.0.0.1');
  await new Promise(r => sock.on('connect', r));
  await bridge.close();
  sock.destroy();
  assert.ok(true);
});

test('startProxyBridge relays HTTP traffic through SOCKS5 using socksAgent', async () => {
  const http = require('http');
  const targetSrv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ proxied: true }));
  });
  await new Promise(r => targetSrv.listen(0, '127.0.0.1', r));
  const targetPort = targetSrv.address().port;

  // Minimal local SOCKS5 server forwarding to 127.0.0.1:targetPort
  const socksSrv = net.createServer((client) => {
    let stage = 'greeting';
    let buf = Buffer.alloc(0);
    let upstream = null;
    client.on('data', (chunk) => {
      if (stage === 'relay') { upstream?.write(chunk); return; }
      buf = Buffer.concat([buf, chunk]);
      if (stage === 'greeting' && buf.length >= 2) {
        buf = buf.subarray(2 + buf[1]);
        stage = 'connect';
        client.write(Buffer.from([0x05, 0x00]));
      } else if (stage === 'connect' && buf.length >= 7) {
        const port = buf.readUInt16BE(5 + buf[4]);
        stage = 'relay';
        upstream = net.connect(port, '127.0.0.1', () => {
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
        });
        upstream.on('data', d => client.write(d));
        upstream.on('end', () => client.end());
      }
    });
    client.on('close', () => upstream?.destroy());
  });
  await new Promise(r => socksSrv.listen(0, '127.0.0.1', r));
  const socksPort = socksSrv.address().port;

  const bridge = await startProxyBridge(`socks5://127.0.0.1:${socksPort}`);
  try {
    const body = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: bridge.port,
        method: 'GET',
        path: `http://127.0.0.1:${targetPort}/ok`,
        headers: { Host: '127.0.0.1' }
      }, (res) => {
        let data = '';
        res.on('data', d => (data += d));
        res.on('end', () => resolve(JSON.parse(data)));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(body.proxied, true);
  } finally {
    await bridge.close();
    await new Promise(r => socksSrv.close(r));
    await new Promise(r => targetSrv.close(r));
  }
});

test('BrowserLauncher prevents concurrent double-launch of same profile', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-launch-'));
  try {
    const store = new ProfileStore(tmpDir);
    const prof = store.create({ name: 'RaceTest' });
    const launcher = new BrowserLauncher(store);
    let calls = 0;
    launcher._launchInternal = async () => {
      calls++;
      await new Promise(r => setTimeout(r, 40));
      return { ok: true, pid: 1234 };
    };
    const [r1, r2] = await Promise.all([launcher.launch(prof.id), launcher.launch(prof.id)]);
    assert.equal(calls, 1);
    assert.equal(r1.ok, true);
    assert.equal(r2.alreadyRunning, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildInjectScript masks overridden prototypes and clones canvas offscreen', () => {
  const fp = generateFingerprint('windows11');
  const script = buildInjectScript(fp);
  assert.ok(script.includes('cloneWithNoise'));
  assert.ok(script.includes("}, 'getImageData')"));
  assert.ok(script.includes("defineProp(navProto, 'webdriver', () => false)"));
  assert.ok(script.includes("maskNative(getter, 'get ' + prop)"));
  assert.ok(script.includes("}, 'getChannelData')"));
  assert.ok(script.includes("}, 'getBoundingClientRect')"));
  assert.ok(script.includes("}, 'getTimezoneOffset')"));
  assert.ok(script.includes("}, 'toTimeString')"));
  assert.ok(script.includes("}, 'matchMedia')"));
  assert.ok(script.includes("}, 'getVoices')"));
  assert.ok(script.includes("}), 'RTCPeerConnection')"));
  assert.ok(script.includes('OffscreenCanvasRenderingContext2D'));

  const aligned = alignFingerprintToBrowser(fp, '158.0.8127.88');
  assert.ok(aligned.userAgent.includes('Chrome/158.0.0.0'));
  const chromeBrand = aligned.userAgentData.brands.find(b => b.brand === 'Google Chrome');
  assert.equal(chromeBrand.version, '158');
});

test('ProfileStore.clone preserves engine, platform, and fingerprint with fresh seed', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-clone-'));
  try {
    const store = new ProfileStore(tmpDir);
    const src = store.create({
      name: 'TikTok Main',
      platform: 'tiktok',
      browserEngine: 'camoufox',
      windowMode: 'maximized',
      pageZoom: 110,
      extensionIds: ['ext_1'],
      osPreset: 'macos_arm'
    });
    const copy = store.clone(src.id);
    assert.equal(copy.platform, 'tiktok');
    assert.equal(copy.browserEngine, 'camoufox');
    assert.equal(copy.windowMode, 'maximized');
    assert.equal(copy.pageZoom, 110);
    assert.deepEqual(copy.extensionIds, ['ext_1']);
    assert.equal(copy.fingerprint.osPreset, 'macos_arm');
    assert.notEqual(copy.fingerprint.seed, src.fingerprint.seed);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('BrowserLauncher enforces maxConcurrentProfiles for Low-RAM protection', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-max-'));
  try {
    const store = new ProfileStore(tmpDir);
    store.saveSettings({ maxConcurrentProfiles: 1 });
    const p1 = store.create({ name: 'P1' });
    const p2 = store.create({ name: 'P2' });
    const launcher = new BrowserLauncher(store);
    launcher.running.set(p1.id, { process: { kill() {} }, cdpPort: 45001 });
    await assert.rejects(() => launcher.launch(p2.id), /Max concurrent profiles \(1\) reached/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('writeProfileExtension emits DNR Sec-CH-UA rules and custom font enforcement', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-dnr-'));
  try {
    const fp = generateFingerprint('windows11');
    writeProfileExtension(tmpDir, fp);
    const manifest = JSON.parse(fs.readFileSync(path.join(tmpDir, 'manifest.json'), 'utf8'));
    assert.ok(manifest.permissions.includes('declarativeNetRequest'));
    const rules = JSON.parse(fs.readFileSync(path.join(tmpDir, 'rules.json'), 'utf8'));
    const headers = rules[0].action.requestHeaders.map(h => h.header);
    assert.ok(headers.includes('Sec-CH-UA'));
    assert.ok(headers.includes('Sec-CH-UA-Platform'));
    assert.ok(headers.includes('Accept-Language'));
    const script = fs.readFileSync(path.join(tmpDir, 'inject.js'), 'utf8');
    assert.ok(script.includes('FontFaceSet.prototype.check'));
    assert.ok(script.includes('measureText'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProfileStore stores lightweight summaries in index and lazy-loads full fingerprint', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-lazy-'));
  try {
    const store = new ProfileStore(tmpDir);
    const created = store.create({ name: 'LazyTest', osPreset: 'macos_arm' });
    const listed = store.list().items[0];
    assert.equal(listed.fingerprint.osPreset, 'macos_arm');
    assert.equal(listed.fingerprint.webgl, undefined);
    const full = store.getById(created.id);
    assert.ok(full.fingerprint.webgl.renderer);
    assert.ok(fs.existsSync(store.getProfileJsonPath(created.id)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProfileStore.deleteFailedProxies removes only failed proxies and keeps O(1) map in sync', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-pxclean-'));
  try {
    const store = new ProfileStore(tmpDir);
    const added = store.addProxies(['1.1.1.1:80', '2.2.2.2:80', '3.3.3.3:80']);
    store.updateProxy(added[0].id, { status: 'ok' });
    store.updateProxy(added[1].id, { status: 'fail' });
    const removed = store.deleteFailedProxies();
    assert.equal(removed, 1);
    assert.equal(store.listProxies().length, 2);

    const p1 = store.create({ name: 'P1' });
    const p2 = store.create({ name: 'P2' });
    store.permanentDelete(p2.id);
    assert.equal(store.getById(p1.id).name, 'P1');
    assert.equal(store.getById(p2.id), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('BrowserLauncher blocks launch when assigned proxy is not working', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-pxblock-'));
  const fakeExe = path.join(tmpDir, 'chrome.exe');
  fs.writeFileSync(fakeExe, '');
  try {
    const store = new ProfileStore(tmpDir);
    const prof = store.create({
      name: 'DeadProxyProfile',
      proxy: 'http://127.0.0.1:1',
      browserBuildPath: fakeExe
    });
    const launcher = new BrowserLauncher(store);
    await assert.rejects(() => launcher.launch(prof.id), /Proxy is not working.*Profile launch blocked/);
    assert.equal(launcher.isRunning(prof.id), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CloudSyncManager encrypts, pushes, lists, and pulls profile session to/from S3/R2', async () => {
  const secret = Buffer.from('hello-session-data');
  const enc = encryptBuffer(secret, 'my-pass');
  assert.deepEqual(decryptBuffer(enc, 'my-pass'), secret);
  assert.throws(() => decryptBuffer(enc, 'wrong-pass'));

  const objects = new Map();
  const mockS3 = http.createServer((req, res) => {
    const auth = req.headers['authorization'] || '';
    if (!auth.startsWith('AWS4-HMAC-SHA256')) {
      res.statusCode = 403;
      return res.end('Missing SigV4');
    }
    const u = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (req.method === 'PUT') {
        objects.set(u.pathname, body);
        res.statusCode = 200;
        return res.end();
      }
      if (req.method === 'GET' && u.searchParams.get('list-type') === '2') {
        const keysXml = Array.from(objects.keys())
          .map(k => `<Contents><Key>${k.replace(/^\/mybucket\//, '')}</Key></Contents>`)
          .join('');
        res.statusCode = 200;
        return res.end(`<?xml version="1.0"?><ListBucketResult>${keysXml}</ListBucketResult>`);
      }
      if (req.method === 'GET') {
        const found = objects.get(u.pathname);
        if (!found) { res.statusCode = 404; return res.end('NotFound'); }
        res.statusCode = 200;
        return res.end(found);
      }
      res.statusCode = 405;
      res.end();
    });
  });

  await new Promise(r => mockS3.listen(0, '127.0.0.1', r));
  const port = mockS3.address().port;
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cs1-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-cs2-'));

  try {
    const cloudCfg = {
      cloudSyncEnabled: true,
      cloudSyncEndpoint: `http://127.0.0.1:${port}`,
      cloudSyncRegion: 'auto',
      cloudSyncBucket: 'mybucket',
      cloudSyncAccessKey: 'AKIA_TEST',
      cloudSyncSecretKey: 'SECRET_TEST',
      cloudSyncPassword: 'vault-password'
    };

    const store1 = new ProfileStore(dir1);
    store1.saveSettings(cloudCfg);
    const prof = store1.create({ name: 'CloudProfile', osPreset: 'windows11' });
    const defDir = path.join(store1.getUserDataDir(prof.id), 'Default');
    fs.mkdirSync(defDir, { recursive: true });
    fs.writeFileSync(path.join(defDir, 'Cookies'), 'cookie-db-bytes');

    const cs1 = new CloudSyncManager(store1);
    const pushRes = await cs1.pushProfile(prof.id);
    assert.equal(pushRes.ok, true);

    const store2 = new ProfileStore(dir2);
    store2.saveSettings(cloudCfg);
    const cs2 = new CloudSyncManager(store2);
    const pullRes = await cs2.pullAllFromCloud();
    assert.equal(pullRes.count, 1);

    const restored = store2.getById(prof.id);
    assert.equal(restored.name, 'CloudProfile');
    assert.equal(
      fs.readFileSync(path.join(store2.getUserDataDir(prof.id), 'Default', 'Cookies'), 'utf8'),
      'cookie-db-bytes'
    );
  } finally {
    await new Promise(r => mockS3.close(r));
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test('ProfileStore WAL replays uncompacted writes and prunes stale caches', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-wal-'));
  let store1 = null;
  let store2 = null;
  try {
    store1 = new ProfileStore(tmpDir);
    const p = store1.create({ name: 'WalTest' });
    store1.update(p.id, { statusLabel: 'Ready' });
    // Create dummy cache bytes to verify pruneInactiveCaches
    const cacheDir = path.join(store1.getUserDataDir(p.id), 'Default', 'Cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'data_0'), 'x'.repeat(2048));
    // Cancel store1 timer before simulating crash recovery in store2
    if (store1._saveTimer) { clearTimeout(store1._saveTimer); store1._saveTimer = null; }

    store2 = new ProfileStore(tmpDir);
    const recovered = store2.getById(p.id);
    assert.equal(recovered.name, 'WalTest');
    assert.equal(recovered.statusLabel, 'Ready');

    const pruned = store2.pruneInactiveCaches({ maxAgeDays: 0 });
    assert.equal(pruned.cleanedProfiles, 1);
    assert.ok(pruned.freedBytes >= 2048);
    assert.equal(store2.getStorageStats().activeCount, 1);
  } finally {
    if (store1?._saveTimer) clearTimeout(store1._saveTimer);
    if (store2?._saveTimer) clearTimeout(store2._saveTimer);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TeamManager enforces RBAC, profile locks, and audit log', async () => {
  const { TeamManager } = require('../src/main/teamManager');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-team-'));
  try {
    const store = new ProfileStore(tmpDir);
    store.saveSettings({ teamMemberId: 'u_1', teamMemberName: 'Alice', teamRole: 'operator' });
    const tm = new TeamManager(tmpDir, store);
    const lock = await tm.acquireLock('prof_1');
    assert.equal(lock.ownerName, 'Alice');
    assert.equal(tm.listLocks().length, 1);

    // Different member cannot acquire lock held by Alice
    store.saveSettings({ teamMemberId: 'u_2', teamMemberName: 'Bob', teamRole: 'admin' });
    await assert.rejects(() => tm.acquireLock('prof_1'), /locked by Alice/);

    // Force unlock by admin succeeds and records audit
    await tm.releaseLock('prof_1', { force: true });
    assert.equal(tm.listLocks().length, 0);

    // Viewer cannot launch
    store.saveSettings({ teamMemberId: 'u_3', teamMemberName: 'Viewer', teamRole: 'viewer' });
    assert.throws(() => tm.assertPermission('launch'), /Permission denied/);
    assert.ok(tm.readAudit(10).length >= 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('JobQueue executes prioritized jobs, retries failures, and supports cancel', async () => {
  const { JobQueue } = require('../src/main/jobQueue');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-jobs-'));
  try {
    let calls = 0;
    const jq = new JobQueue(tmpDir, {
      warmupRunner: {
        start: async (payload) => {
          calls++;
          if (calls === 1 && payload.flaky) throw new Error('transient');
          return { ok: true, tag: payload.tag };
        }
      }
    });
    const j1 = jq.enqueue({ type: 'warmup', payload: { flaky: true, tag: 'first' }, maxRetries: 1 });
    const j2 = jq.enqueue({ type: 'warmup', payload: { tag: 'cancel-me' } });
    jq.cancel(j2.id);
    assert.equal(j2.status, 'cancelled');

    await new Promise(r => setTimeout(r, 120));
    const finished = jq.listJobs().find(j => j.id === j1.id);
    assert.equal(finished.status, 'completed');
    assert.equal(finished.attempts, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('BrowserLauncher reports system resource stats', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-res-'));
  try {
    const store = new ProfileStore(tmpDir);
    const launcher = new BrowserLauncher(store);
    const stats = launcher.getResourceStats();
    assert.ok(stats.totalMemMb > 0);
    assert.ok(stats.cpus >= 1);
    assert.ok(stats.recommendedMaxConcurrent >= 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('generateFingerprint supports all 6 OS presets and explicit device models', () => {
  const { OS_PRESETS } = require('../src/main/fingerprintGenerator');
  for (const key of ['windows11', 'windows10', 'macos_arm', 'macos_intel', 'linux', 'android_mobile']) {
    assert.ok(OS_PRESETS[key], `Missing OS preset ${key}`);
    assert.ok(Array.isArray(OS_PRESETS[key].devices) && OS_PRESETS[key].devices.length >= 3, `Missing devices for ${key}`);
    const fp = generateFingerprint(key);
    assert.equal(fp.osPreset, key);
    assert.ok(fp.deviceProfileId);
    assert.ok(fp.deviceLabel);
  }

  const win10 = generateFingerprint('windows10', { deviceId: 'win10_i7_6th_rtx3060' });
  assert.equal(win10.hardware.deviceMemory, 16);
  assert.ok(win10.webgl.renderer.includes('RTX 3060'));
  assert.ok(win10.deviceLabel.includes('i7 6th Gen'));

  const macM1 = generateFingerprint('macos_arm', { deviceId: 'mac_air_m1' });
  assert.equal(macM1.platform, 'MacIntel');
  assert.ok(macM1.webgl.renderer.includes('Apple M1'));

  const lin = generateFingerprint('linux', { deviceId: 'linux_ubuntu_rtx3060' });
  assert.equal(lin.platform, 'Linux x86_64');
  assert.ok(lin.userAgent.includes('X11; Linux x86_64'));

  const droid = generateFingerprint('android_mobile', { deviceId: 'android_pixel9_pro' });
  assert.equal(droid.mobile, true);
  assert.ok(droid.userAgent.includes('Pixel 9 Pro'));
  const droidScript = buildInjectScript(droid);
  assert.ok(droidScript.includes('Math.min(8, Number(FP.hardware?.deviceMemory || 8))'));
  assert.ok(droidScript.includes('ScreenOrientation'));
  assert.ok(droidScript.includes("pointer|hover"));
});

test('ProfileStore bulkUpdate, Proxy rotation, Bookmarks, Session restore, and Encrypted 2FA Vault work', async () => {
  const { rotateProxyIp } = require('../src/main/proxyBridge');
  const { ensureProfilePreferences, ensureProfileBookmarks } = require('../src/main/browserLauncher');
  const http = require('http');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-feat-'));

  const rotSrv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('rotated_ok');
  });
  await new Promise(r => rotSrv.listen(0, '127.0.0.1', r));
  const rotUrl = `http://127.0.0.1:${rotSrv.address().port}/rotate`;

  try {
    const store = new ProfileStore(tmpDir);
    store.addProxies([`http://1.1.1.1:8080|${rotUrl}`, 'http://2.2.2.2:8080']);
    const proxies = store.listProxies();
    assert.equal(proxies.length, 2);
    assert.ok(proxies.some(p => p.changeIpUrl === rotUrl));

    const rotRes = await rotateProxyIp(rotUrl);
    assert.equal(rotRes.ok, true);
    assert.equal(rotRes.body, 'rotated_ok');

    const p1 = store.create({ name: 'B1', osPreset: 'windows11' });
    const p2 = store.create({ name: 'B2', osPreset: 'windows11' });
    const oldSeed1 = p1.fingerprint.seed;

    const moveRes = store.bulkUpdate([p1.id, p2.id], { type: 'moveFolder', folder: 'VIP' });
    assert.equal(moveRes.updated, 2);
    store.bulkUpdate([p1.id, p2.id], { type: 'assignProxies', mode: 'unused' });
    store.bulkUpdate([p1.id], { type: 'refreshFingerprint' });
    store.bulkUpdate([p1.id], { type: 'setRestoreTabs', restoreLastSession: true });
    store.bulkUpdate([p1.id], { type: 'setBookmarks', bookmarks: [{ name: 'YT Studio', url: 'https://studio.youtube.com' }] });
    store.flushPendingSaves();

    const p1Updated = store.getById(p1.id);
    const p2Updated = store.getById(p2.id);
    assert.equal(p1Updated.folder, 'VIP');
    assert.ok(p1Updated.proxy && p2Updated.proxy && p1Updated.proxy !== p2Updated.proxy);
    assert.notEqual(p1Updated.fingerprint.seed, oldSeed1);
    assert.equal(p1Updated.restoreLastSession, true);

    const udd = store.getUserDataDir(p1.id);
    ensureProfilePreferences(udd, p1Updated.fingerprint, p1Updated);
    ensureProfileBookmarks(udd, p1Updated);
    const prefs = JSON.parse(fs.readFileSync(path.join(udd, 'Default', 'Preferences'), 'utf8'));
    assert.equal(prefs.session.restore_on_startup, 1);
    const bms = JSON.parse(fs.readFileSync(path.join(udd, 'Default', 'Bookmarks'), 'utf8'));
    assert.equal(bms.roots.bookmark_bar.children[0].url, 'https://studio.youtube.com');

    // Encrypted Vault & Live TOTP
    store.setProfileAccount(p1.id, {
      email: 'yt@example.com',
      username: 'ytcreator',
      password: 'TopSecretPassword!',
      totpSecret: 'JBSWY3DPEHPK3PXP'
    });
    const rawDetail = fs.readFileSync(store.getProfileJsonPath(p1.id), 'utf8');
    assert.ok(!rawDetail.includes('TopSecretPassword!'));
    assert.ok(!rawDetail.includes('JBSWY3DPEHPK3PXP'));
    const acct = store.getProfileAccount(p1.id);
    assert.equal(acct.password, 'TopSecretPassword!');
    const totp = store.getProfileTotp(p1.id);
    assert.match(totp.code, /^\d{6}$/);
    assert.ok(totp.remainingSeconds >= 1 && totp.remainingSeconds <= 30);
  } finally {
    await new Promise(r => rotSrv.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GoLogin-style Taskbar Icon Badge: line wrapping, palette color, persistence & native helper .ico generation', () => {
  const { formatBadgeLines, pickBadgeColor, ensureIconHelperBinarySync, ensureProfileTaskbarIco, BADGE_PALETTE } = require('../src/main/taskbarIcon');

  assert.deepEqual(formatBadgeLines('Katherine', ''), { line1: 'Kat', line2: 'heri' });
  assert.deepEqual(formatBadgeLines('TikTok US', ''), { line1: 'TikT', line2: 'US' });
  assert.deepEqual(formatBadgeLines('Veli', ''), { line1: 'Veli', line2: '' });
  assert.deepEqual(formatBadgeLines('Anything', 'VIP / 01'), { line1: 'VIP', line2: '01' });

  const c1 = pickBadgeColor('prof-123');
  assert.ok(BADGE_PALETTE.includes(c1));
  assert.equal(pickBadgeColor('prof-123'), c1);
  assert.equal(pickBadgeColor('prof-123', '#123456'), '#123456');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veli-badge-test-'));
  try {
    const store = new ProfileStore(tmpDir);
    const p = store.create({ name: 'Katherine', badgeText: 'Kat / heri', badgeColor: '#059669' });
    assert.equal(p.badgeText, 'Kat / heri');
    assert.equal(p.badgeColor, '#059669');
    const cloned = store.clone(p.id, 'Katherine Copy');
    assert.equal(cloned.badgeText, 'Kat / heri');
    assert.equal(cloned.badgeColor, '#059669');

    if (process.platform === 'win32') {
      const helperExe = ensureIconHelperBinarySync(tmpDir);
      assert.ok(helperExe && fs.existsSync(helperExe), 'Native icon helper binary should compile cleanly');
      const res = ensureProfileTaskbarIco({
        profileDir: store.getUserDataDir(p.id),
        profileId: p.id,
        profileName: p.name,
        badgeText: p.badgeText,
        badgeColor: p.badgeColor,
        cacheDir: tmpDir
      });
      assert.ok(res && fs.existsSync(res.iconPath), 'Pre-generated taskbar.ico should exist before Chrome launch');
      const buf = fs.readFileSync(res.iconPath);
      assert.ok(buf.length > 500, 'ICO file should be non-empty');
      assert.equal(buf.slice(0, 6).toString('hex'), '000001000400');
      assert.ok(fs.existsSync(path.join(store.getUserDataDir(p.id), 'taskbar.meta.json')));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ProfileStore.addProxies supports named proxies and preserves distinct labels sharing an endpoint', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veli-named-px-'));
  try {
    const store = new ProfileStore(tmpDir);
    const added1 = store.addProxies([
      { name: 'DPB0009', externalId: 'gl_1', raw: 'socks5://u:p@1.2.3.4:10009' },
      { name: 'PH10009', externalId: 'gl_2', raw: 'socks5://u:p@1.2.3.4:10009' },
      'US-East | http://u:p@5.6.7.8:8080',
      'http://u:p@9.9.9.9:8080',
      'http://u:p@9.9.9.9:8080'
    ]);
    assert.equal(added1.length, 4);
    assert.equal(store.listProxies().length, 4);
    const dupRes = store.addProxies([
      { name: 'DPB0009', externalId: 'gl_1', raw: 'socks5://u:p@1.2.3.4:10009' },
      'http://u:p@9.9.9.9:8080'
    ]);
    assert.equal(dupRes.length, 0);
    assert.equal(store.listProxies().length, 4);
    const names = store.listProxies().map(p => p.name);
    assert.ok(names.includes('DPB0009'));
    assert.ok(names.includes('PH10009'));
    assert.ok(names.includes('US-East'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Low-latency ProxyBridge: SOCKS4a, warm SOCKS5 pre-auth pool, and endpoint cache work cleanly', async () => {
  const { parseProxy, startProxyBridge, resolveBestProxyEndpoint, clearProxyEndpointCache } = require('../src/main/proxyBridge');

  assert.equal(parseProxy('socks4a://127.0.0.1:1080').protocol, 'socks4a');
  assert.equal(parseProxy('socks5h://u:p@127.0.0.1').port, 1080);

  // Mock target HTTP server
  const targetSrv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise(r => targetSrv.listen(0, '127.0.0.1', r));
  const targetPort = targetSrv.address().port;

  // Mock SOCKS4a server
  const s4Srv = net.createServer((client) => {
    client.once('data', (buf) => {
      assert.equal(buf[0], 0x04);
      assert.equal(buf[1], 0x01);
      const upstream = net.connect(targetPort, '127.0.0.1', () => {
        client.write(Buffer.from([0x00, 0x5a, 0x00, 0x00, 0, 0, 0, 0]));
        client.pipe(upstream);
        upstream.pipe(client);
      });
      client.on('error', () => upstream.destroy());
      upstream.on('error', () => client.destroy());
    });
  });
  await new Promise(r => s4Srv.listen(0, '127.0.0.1', r));
  const s4Port = s4Srv.address().port;

  // Mock SOCKS5 server accepting pre-authenticated warm sockets
  let socks5Connections = 0;
  const s5Srv = net.createServer((client) => {
    socks5Connections += 1;
    let stage = 'greeting';
    client.on('data', (chunk) => {
      if (stage === 'greeting' && chunk[0] === 0x05) {
        stage = 'connect';
        client.write(Buffer.from([0x05, 0x00]));
      } else if (stage === 'connect' && chunk[0] === 0x05 && chunk[1] === 0x01) {
        stage = 'relay';
        client.removeAllListeners('data');
        const upstream = net.connect(targetPort, '127.0.0.1', () => {
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, (targetPort >> 8) & 0xff, targetPort & 0xff]));
          client.pipe(upstream);
          upstream.pipe(client);
        });
        client.on('error', () => upstream.destroy());
        upstream.on('error', () => client.destroy());
      }
    });
  });
  await new Promise(r => s5Srv.listen(0, '127.0.0.1', r));
  const s5Port = s5Srv.address().port;

  clearProxyEndpointCache();
  const s4Bridge = await startProxyBridge(`socks4a://127.0.0.1:${s4Port}`, { warmPoolSize: 0 });
  const s5Bridge = await startProxyBridge(`socks5://127.0.0.1:${s5Port}`, { warmPoolSize: 2 });

  try {
    // Allow warm pool pre-auth sockets to connect
    await new Promise(r => setTimeout(r, 80));
    assert.ok(socks5Connections >= 1, 'SOCKS5 warm pool should pre-connect sockets ahead of requests');

    const ep = await resolveBestProxyEndpoint({ host: '127.0.0.1', port: s5Port });
    assert.equal(ep.address, '127.0.0.1');
    assert.ok(ep.gatewayLatencyMs >= 1);

    const fetchViaBridge = (port, urlPath) => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: `http://127.0.0.1:${targetPort}${urlPath}`, headers: { Host: `127.0.0.1:${targetPort}` } }, (res) => {
        let b = '';
        res.on('data', d => { b += d; });
        res.on('end', () => resolve(JSON.parse(b)));
      }).on('error', reject);
    });

    const r4 = await fetchViaBridge(s4Bridge.port, '/socks4-ok');
    assert.equal(r4.ok, true);
    assert.equal(r4.path, '/socks4-ok');

    const r5 = await fetchViaBridge(s5Bridge.port, '/socks5-warm');
    assert.equal(r5.ok, true);
    assert.equal(r5.path, '/socks5-warm');
  } finally {
    await s4Bridge.close();
    await s5Bridge.close();
    await new Promise(r => s4Srv.close(r));
    await new Promise(r => s5Srv.close(r));
    await new Promise(r => targetSrv.close(r));
  }
});

test('buildInjectScript generates syntactically valid MAIN-world script with Worker & Linux TTS parity', () => {
  const { buildInjectScript } = require('../src/main/extensionBuilder');
  const { generateFingerprint } = require('../src/main/fingerprintGenerator');
  const fp = generateFingerprint('linux', { timezone: 'Europe/Berlin' });
  const script = buildInjectScript(fp);
  assert.doesNotThrow(() => new Function(script));
  assert.ok(script.includes('window.Worker'));
  assert.ok(script.includes("osKey.startsWith('linux')"));
});

test('Timezone spoofing matches proxy timezone across Intl, Date.getTimezoneOffset, DST, toString & toLocaleTimeString', () => {
  const vm = require('vm');
  const { buildInjectScript } = require('../src/main/extensionBuilder');
  const { generateFingerprint, alignFingerprintToGeo } = require('../src/main/fingerprintGenerator');

  const fp = alignFingerprintToGeo(generateFingerprint('windows11', { timezone: 'Asia/Karachi' }), {
    timezone: 'America/New_York',
    countryCode: 'US',
    lat: 40.7128,
    lon: -74.006
  });
  assert.equal(fp.timezone, 'America/New_York');
  assert.equal(fp.locale, 'en-US');

  const script = buildInjectScript(fp);
  const noopProto = function () {};
  const ctx = {
    Navigator: { prototype: {} },
    navigator: {},
    Screen: { prototype: {} },
    CanvasRenderingContext2D: { prototype: { getImageData: noopProto, measureText: noopProto } },
    HTMLCanvasElement: { prototype: { toDataURL: noopProto, toBlob: noopProto } },
    Element: { prototype: { getBoundingClientRect: noopProto } },
    DOMRect: class { constructor(x, y, w, h) { this.x = x; this.y = y; this.width = w; this.height = h; } }
  };
  ctx.window = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(script, ctx);

  const winter = vm.runInContext("new Date('2026-01-15T12:00:00Z')", ctx);
  const summer = vm.runInContext("new Date('2026-07-15T12:00:00Z')", ctx);
  assert.equal(vm.runInContext('new Intl.DateTimeFormat().resolvedOptions().timeZone', ctx), 'America/New_York');
  assert.equal(winter.getTimezoneOffset(), 300); // EST UTC-5
  assert.equal(summer.getTimezoneOffset(), 240); // EDT UTC-4
  assert.ok(winter.toString().includes('GMT-0500'), `Expected GMT-0500 in ${winter.toString()}`);
  assert.ok(winter.toLocaleTimeString('en-US').includes('7:00:00 AM'), `Expected 7:00:00 AM in ${winter.toLocaleTimeString('en-US')}`);

  const { isRestrictedConsumerChrome } = require('../src/main/browserManager');
  assert.equal(isRestrictedConsumerChrome('C:\\nonexistent\\Google\\Chrome\\Application\\chrome.exe'), false);
});

test('Settings defaultTimezone defaults to auto and supports manual override on profile creation', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veli-tz-set-'));
  try {
    const store = new ProfileStore(tmpDir);
    assert.equal(store.settings.defaultTimezone, 'auto');
    const pAuto = store.create({ name: 'AutoTzProfile' });
    assert.equal(pAuto.autoMatchProxy, true);

    store.saveSettings({ defaultTimezone: 'Europe/Berlin' });
    const pManual = store.create({ name: 'ManualTzProfile' });
    assert.equal(pManual.fingerprint.timezone, 'Europe/Berlin');
    assert.equal(pManual.autoMatchProxy, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('pruneInactiveCaches cleans Chromium model/component bloat while preserving cookies and logins', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veli-prune-'));
  try {
    const store = new ProfileStore(tmpDir);
    const p = store.create({ name: 'CacheBloatTest' });
    const udd = store.getUserDataDir(p.id);
    const modelDir = path.join(udd, 'optimization_guide_model_store', '1');
    const compDir = path.join(udd, 'component_crx_cache', 'abc');
    const cookiesFile = path.join(udd, 'Default', 'Cookies');
    fs.mkdirSync(modelDir, { recursive: true });
    fs.mkdirSync(compDir, { recursive: true });
    fs.mkdirSync(path.dirname(cookiesFile), { recursive: true });
    fs.writeFileSync(path.join(modelDir, 'model.tflite'), Buffer.alloc(1024 * 64));
    fs.writeFileSync(path.join(compDir, 'blob.crx'), Buffer.alloc(1024 * 32));
    fs.writeFileSync(cookiesFile, 'keep-cookies');

    const res = store.pruneInactiveCaches({ maxAgeDays: 0 });
    assert.equal(res.cleanedProfiles, 1);
    assert.ok(res.freedBytes >= 1024 * 96);
    assert.ok(!fs.existsSync(path.join(udd, 'optimization_guide_model_store')));
    assert.ok(!fs.existsSync(path.join(udd, 'component_crx_cache')));
    assert.equal(fs.readFileSync(cookiesFile, 'utf8'), 'keep-cookies');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('zipUtil round-trips archives without PowerShell and rejects path traversal', () => {
  const { zipDir, unzipFile, unzipBuffer } = require('../src/main/zipUtil');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veli-zip-'));
  try {
    const src = path.join(tmpDir, 'src');
    const outZip = path.join(tmpDir, 'bundle.zip');
    const dest1 = path.join(tmpDir, 'out1');
    const dest2 = path.join(tmpDir, 'out2');

    fs.mkdirSync(path.join(src, 'nested', 'empty-dir'), { recursive: true });
    fs.writeFileSync(path.join(src, 'meta.json'), JSON.stringify({ ok: true }).repeat(20), 'utf8');
    fs.writeFileSync(path.join(src, 'nested', 'café.bin'), Buffer.from([0, 1, 2, 255, 42]));
    fs.writeFileSync(path.join(src, 'empty.txt'), '');

    zipDir(src, outZip);
    unzipFile(outZip, dest1);
    unzipBuffer(fs.readFileSync(outZip), dest2);

    for (const d of [dest1, dest2]) {
      assert.equal(fs.readFileSync(path.join(d, 'meta.json'), 'utf8'), JSON.stringify({ ok: true }).repeat(20));
      assert.deepEqual(fs.readFileSync(path.join(d, 'nested', 'café.bin')), Buffer.from([0, 1, 2, 255, 42]));
      assert.equal(fs.readFileSync(path.join(d, 'empty.txt'), 'utf8'), '');
      assert.ok(fs.existsSync(path.join(d, 'nested', 'empty-dir')));
    }

    // Craft a ZIP buffer containing a path traversal entry name
    const tampered = Buffer.from(fs.readFileSync(outZip));
    const idx = tampered.indexOf(Buffer.from('meta.json', 'utf8'));
    assert.ok(idx > 0);
    // Test traversal via synthetic CD/LFH rename with same length ('../a.json')
    tampered.write('../a.json', idx, 'utf8');
    const idx2 = tampered.lastIndexOf(Buffer.from('meta.json', 'utf8'));
    tampered.write('../a.json', idx2, 'utf8');
    assert.throws(() => unzipBuffer(tampered, path.join(tmpDir, 'bad')), /Unsafe ZIP entry path/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Security hardening: validateSafeId, ZipUtil output bounds, Fail-closed API token & secret encryption', async () => {
  const { validateSafeId, resolveContainedPath, validateNavigationUrl } = require('../src/main/securityUtils');
  const { zipDir, unzipBuffer } = require('../src/main/zipUtil');
  const { buildChromeBrandList } = require('../src/main/fingerprintGenerator');

  assert.equal(validateSafeId('prof_123-abc'), 'prof_123-abc');
  assert.throws(() => validateSafeId('../etc/passwd'), /Invalid/i);
  assert.throws(() => validateSafeId('foo/bar'), /Invalid/i);

  const rootDir = path.join(os.tmpdir(), 'veli-sec-root');
  assert.throws(() => resolveContainedPath(rootDir, '..\\escape.txt'), /escapes|traversal/i);
  assert.throws(() => validateNavigationUrl('file:///C:/Windows/System32/cmd.exe'), /Disallowed|Unsupported|Invalid/i);
  assert.equal(validateNavigationUrl('https://example.com/path'), 'https://example.com/path');

  // Zip bomb / maxOutputLength enforcement
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'veli-hardening-'));
  try {
    const src = path.join(tmpDir, 'src');
    const zipPath = path.join(tmpDir, 'payload.zip');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'big.txt'), 'A'.repeat(4096));
    zipDir(src, zipPath);
    assert.throws(() => unzipBuffer(fs.readFileSync(zipPath), path.join(tmpDir, 'out'), { maxTotalBytes: 512, maxEntryBytes: 512 }), /limit|exceeds|maxOutputLength/i);

    // Secret encryption on disk + fail-closed LocalApiServer when localApiToken is blank + SSRF guard with valid token
    const store = new ProfileStore(tmpDir);
    const validToken = store.settings.localApiToken;
    assert.ok(validToken && validToken.length >= 32);

    store.saveSettings({ cloudSyncSecretKey: 'super-secret-s3-key' });
    const rawSettings = JSON.parse(fs.readFileSync(path.join(tmpDir, 'settings.json'), 'utf8'));
    assert.notEqual(rawSettings.cloudSyncSecretKey, 'super-secret-s3-key');
    assert.equal(new ProfileStore(tmpDir).settings.cloudSyncSecretKey, 'super-secret-s3-key');

    const fakeLauncher = { getRunningIds: () => [], launch: async () => ({ ok: true }), stop: async () => ({ ok: true }) };
    const api = new LocalApiServer(store, fakeLauncher);
    await api.start(0);
    const port = api.server.address().port;
    try {
      // Blank configured token must fail-closed even for empty Authorization headers
      store.settings.localApiToken = '';
      const failClosed = await new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: '/api/health', method: 'GET' }, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        });
        req.on('error', reject);
        req.end();
      });
      assert.equal(failClosed, 401);

      store.settings.localApiToken = validToken;
      const rotRes = await new Promise((resolve, reject) => {
        const payload = JSON.stringify({ changeIpUrl: 'http://169.254.169.254/latest/meta-data' });
        const req = http.request({
          host: '127.0.0.1',
          port,
          path: '/api/proxies/rotate',
          method: 'POST',
          headers: {
            Authorization: `Bearer ${validToken}`,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload)
          }
        }, (res) => {
          let b = '';
          res.on('data', d => (b += d));
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b) }));
        });
        req.on('error', reject);
        req.write(payload);
        req.end();
      });
      assert.ok(rotRes.status >= 400);
      assert.match(rotRes.body.error || '', /private|internal|blocked|ssrf|loopback/i);
    } finally {
      await api.stop();
    }

    // GREASE brands parity
    const brands = buildChromeBrandList('136');
    assert.equal(brands.length, 3);
    assert.ok(brands.some(b => b.brand === 'Google Chrome' && b.version === '136'));
    assert.ok(brands.some(b => b.brand === 'Chromium' && b.version === '136'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildInjectScript enforces WebIDL Illegal invocation and strips private WebRTC candidates', () => {
  const vm = require('vm');
  const fp = generateFingerprint('windows11');
  const script = buildInjectScript(fp);

  function Navigator() {}
  const nav = Object.create(Navigator.prototype);
  function Screen() {}
  const scr = Object.create(Screen.prototype);
  function FakePC() { this.onicecandidate = null; this._listeners = {}; }
  FakePC.prototype.addEventListener = function (t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); };
  FakePC.prototype.removeEventListener = function (t, fn) {
    if (this._listeners[t]) this._listeners[t] = this._listeners[t].filter(f => f !== fn);
  };

  const eventsSeen = [];
  const sandbox = {
    Navigator,
    navigator: nav,
    Screen,
    screen: scr,
    RTCPeerConnection: FakePC,
    webkitRTCPeerConnection: FakePC,
    Date,
    Intl,
    Math,
    Object,
    Array,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Promise,
    Error,
    TypeError,
    Proxy,
    Reflect,
    Symbol,
    URL,
    Blob: function () {},
    chrome: {},
    innerWidth: 1920,
    innerHeight: 1080,
    outerWidth: 1920,
    outerHeight: 1080,
    screenX: 0,
    screenY: 0,
    matchMedia: () => ({ matches: false, media: '', addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }),
    addEventListener: () => {}
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(script, sandbox);

  // Valid receiver works
  assert.equal(nav.webdriver, false);
  // WebIDL brand check: calling getter on Navigator.prototype directly must throw TypeError('Illegal invocation')
  const wdDesc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver');
  assert.throws(() => wdDesc.get.call(Navigator.prototype), TypeError);
  assert.throws(() => wdDesc.get.call({}), TypeError);

  // WebRTC candidate handler scrubs private local IPs in mDNS/SDP while allowing public srflx candidates
  const pc = new sandbox.RTCPeerConnection();
  pc.onicecandidate = (e) => eventsSeen.push(e);
  const listeners = pc._listeners.icecandidate || [];
  assert.equal(listeners.length, 1);
  listeners[0]({ candidate: { candidate: 'candidate:1 1 udp 2122260223 192.168.1.42 54321 typ host' } });
  assert.equal(eventsSeen.length, 0);
  listeners[0]({ candidate: { candidate: 'candidate:2 1 udp 1677729535 203.0.113.5 54321 typ srflx' } });
  assert.equal(eventsSeen.length, 1);
});
