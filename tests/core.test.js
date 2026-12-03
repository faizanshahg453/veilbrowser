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
