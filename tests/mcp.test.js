const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const { ProfileStore } = require('../src/main/profileStore');
const { LocalApiServer } = require('../src/main/localApiServer');
const { BackendClient } = require('../src/mcp/backendClient');
const { createMcpServer, TOOLS } = require('../src/mcp/server');
const { buildInjectScript } = require('../src/main/extensionBuilder');
const { generateFingerprint } = require('../src/main/fingerprintGenerator');
const cdp = require('../src/mcp/cdpClient');

function httpJson(port, reqPath, method = 'GET', body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test('LocalApiServer supports full CRUD, running info, and launch options', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-mcp-api-'));
  const store = new ProfileStore(tmpDir);
  let lastLaunchOpts = null;
  const fakeLauncher = {
    getRunningIds: () => ['p-run'],
    getRunningInfo: (id) => (id === 'p-run' ? { profileId: 'p-run', pid: 4321, cdpPort: 9222 } : null),
    getAllRunningInfo: () => [{ profileId: 'p-run', pid: 4321, cdpPort: 9222 }],
    launch: async (id, opts) => {
      lastLaunchOpts = opts;
      return { ok: true, pid: 5555, cdpPort: 9333 };
    },
    stop: async () => ({ ok: true })
  };

  const api = new LocalApiServer(store, fakeLauncher);
  const info = await api.start(0);
  const headers = { 'X-API-Key': info.token };

  try {
    const created = await httpJson(info.port, '/api/profiles', 'POST', { name: 'AgentProfile', osPreset: 'windows11' }, headers);
    assert.equal(created.status, 200);
    assert.equal(created.json.ok, true);
    const id = created.json.profile.id;

    const fetched = await httpJson(info.port, `/api/profiles/${id}`, 'GET', null, headers);
    assert.equal(fetched.status, 200);
    assert.equal(fetched.json.profile.name, 'AgentProfile');

    const patched = await httpJson(info.port, `/api/profiles/${id}`, 'PATCH', { notes: 'Updated by MCP' }, headers);
    assert.equal(patched.status, 200);
    assert.equal(patched.json.profile.notes, 'Updated by MCP');

    const started = await httpJson(info.port, `/api/profiles/${id}/start`, 'POST', { enableCdp: true }, headers);
    assert.equal(started.status, 200);
    assert.equal(started.json.cdpPort, 9333);
    assert.equal(lastLaunchOpts.enableCdp, true);

    const running = await httpJson(info.port, '/api/running', 'GET', null, headers);
    assert.equal(running.status, 200);
    assert.equal(running.json.items[0].cdpPort, 9222);

    const del = await httpJson(info.port, `/api/profiles/${id}`, 'DELETE', null, headers);
    assert.equal(del.status, 200);
    assert.equal(del.json.deleted, true);
  } finally {
    await api.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MCP server handles initialize, tools/list, and profile CRUD in standalone mode', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-mcp-srv-'));
  const backend = new BackendClient({
    dataDir: tmpDir,
    apiUrl: 'http://127.0.0.1:1' // force standalone fallback
  });
  const server = createMcpServer(backend);

  try {
    const initRes = await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(initRes.result.serverInfo.name, 'anti-detect-browser-mcp');
    assert.equal(initRes.result.protocolVersion, '2024-11-05');

    const listToolsRes = await server.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.equal(listToolsRes.result.tools.length, TOOLS.length);
    assert.ok(listToolsRes.result.tools.some((t) => t.name === 'launch_profile'));
    assert.ok(listToolsRes.result.tools.some((t) => t.name === 'browser_navigate'));

    const createRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'create_profile', arguments: { name: 'MCP Test', osPreset: 'macos_arm' } }
    });
    const createdData = JSON.parse(createRes.result.content[0].text);
    assert.equal(createdData.ok, true);
    assert.equal(createdData.profile.name, 'MCP Test');
    const profileId = createdData.profile.id;

    const listRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'list_profiles', arguments: { search: 'MCP Test' } }
    });
    const listedData = JSON.parse(listRes.result.content[0].text);
    assert.equal(listedData.total, 1);

    const errRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'browser_navigate', arguments: { profileId, url: 'https://example.com' } }
    });
    assert.equal(errRes.result.isError, true);
    assert.match(errRes.result.content[0].text, /not running/i);

    const delRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'delete_profile', arguments: { profileId } }
    });
    assert.equal(JSON.parse(delRes.result.content[0].text).deleted, true);
  } finally {
    await backend.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MCP server returns image content block for browser_screenshot', async () => {
  const fakeBackend = {
    getCdpPort: async () => 9222,
    shutdown: async () => {}
  };
  const origScreenshot = cdp.screenshot;
  cdp.screenshot = async () => ({ mimeType: 'image/png', data: 'iVBORw0KGgo=' });
  try {
    const server = createMcpServer(fakeBackend);
    const res = await server.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'browser_screenshot', arguments: { profileId: 'p1' } }
    });
    assert.equal(res.result.content[0].type, 'image');
    assert.equal(res.result.content[0].mimeType, 'image/png');
    assert.equal(res.result.content[0].data, 'iVBORw0KGgo=');
  } finally {
    cdp.screenshot = origScreenshot;
  }
});

test('cdpClient listTargets and newTab work against CDP HTTP endpoint', async () => {
  const mockServer = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/json') {
      return res.end(JSON.stringify([
        { id: 't1', type: 'page', title: 'Example', url: 'https://example.com', webSocketDebuggerUrl: 'ws://127.0.0.1:9999/devtools/page/t1' },
        { id: 'bg1', type: 'background_page', title: 'Ext', url: 'chrome-extension://abc' }
      ]));
    }
    if (req.url.startsWith('/json/new')) {
      return res.end(JSON.stringify({ id: 't2', title: 'New Tab', url: 'https://google.com', webSocketDebuggerUrl: 'ws://127.0.0.1:9999/devtools/page/t2' }));
    }
    res.statusCode = 404;
    res.end('{}');
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const port = mockServer.address().port;
  try {
    const targets = await cdp.listTargets(port);
    assert.equal(targets.length, 1);
    assert.equal(targets[0].targetId, 't1');

    const tab = await cdp.newTab(port, 'https://google.com');
    assert.equal(tab.targetId, 't2');
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
  }
});

test('LocalApiServer notifies onStoreChange and buildInjectScript includes hardened spoofing', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-sync-evt-'));
  const store = new ProfileStore(tmpDir);
  const events = [];
  const fakeLauncher = { getRunningIds: () => [], stop: async () => ({ ok: true }) };
  const api = new LocalApiServer(store, fakeLauncher, (evt) => events.push(evt));
  const info = await api.start(0);
  const headers = { 'X-API-Key': info.token };

  try {
    const created = await httpJson(info.port, '/api/profiles', 'POST', { name: 'SyncTest' }, headers);
    const id = created.json.profile.id;
    await httpJson(info.port, `/api/profiles/${id}`, 'PATCH', { notes: 'hi' }, headers);
    await httpJson(info.port, `/api/profiles/${id}`, 'DELETE', null, headers);

    assert.deepEqual(events.map(e => e.action), ['create', 'update', 'delete']);

    const fp = generateFingerprint('windows11');
    const inject = buildInjectScript(fp);
    assert.ok(inject.includes('Intl.NumberFormat'));
    assert.ok(inject.includes('navigator.gpu'));
  } finally {
    await api.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MCP exposes folder + automation tools and BackendClient caches cdpPort cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-mcp-cache-'));
  const store = new ProfileStore(tmpDir);
  let getProfileCalls = 0;

  const fakeLauncher = {
    getRunningIds: () => ['p1'],
    getRunningInfo: (id) => (id === 'p1' ? { profileId: 'p1', pid: 100, cdpPort: 9444 } : null),
    getAllRunningInfo: () => [{ profileId: 'p1', pid: 100, cdpPort: 9444 }],
    launch: async () => ({ ok: true, pid: 100, cdpPort: 9444 }),
    stop: async () => ({ ok: true })
  };

  const api = new LocalApiServer(store, fakeLauncher);
  const info = await api.start(0);
  const backend = new BackendClient({
    dataDir: tmpDir,
    apiUrl: info.baseUrl,
    apiToken: info.token
  });

  const origGetProfile = backend.getProfile.bind(backend);
  backend.getProfile = async (id) => {
    getProfileCalls++;
    return origGetProfile(id);
  };

  const server = createMcpServer(backend);

  try {
    // 1. Folder CRUD via MCP
    const cf = await server.handleMessage({
      jsonrpc: '2.0', id: 20, method: 'tools/call',
      params: { name: 'create_folder', arguments: { name: 'CampaignA' } }
    });
    assert.ok(JSON.parse(cf.result.content[0].text).items.some(f => f.name === 'CampaignA'));

    const lf = await server.handleMessage({
      jsonrpc: '2.0', id: 21, method: 'tools/call',
      params: { name: 'list_folders', arguments: {} }
    });
    assert.ok(JSON.parse(lf.result.content[0].text).items.some(f => f.name === 'CampaignA'));

    const df = await server.handleMessage({
      jsonrpc: '2.0', id: 22, method: 'tools/call',
      params: { name: 'delete_folder', arguments: { name: 'CampaignA' } }
    });
    assert.ok(!JSON.parse(df.result.content[0].text).items.some(f => f.name === 'CampaignA'));

    // 2. Automation status & DM history via MCP
    const st = await server.handleMessage({
      jsonrpc: '2.0', id: 23, method: 'tools/call',
      params: { name: 'get_automation_status', arguments: {} }
    });
    const stJson = JSON.parse(st.result.content[0].text);
    assert.equal(stJson.ok, true);
    assert.equal(stJson.autoPublish.running, false);

    const dmHist = await server.handleMessage({
      jsonrpc: '2.0', id: 24, method: 'tools/call',
      params: { name: 'get_dm_history', arguments: { limit: 10 } }
    });
    assert.equal(JSON.parse(dmHist.result.content[0].text).ok, true);

    // 3. cdpPort caching: 3 lookups should hit getProfile only once, until stopProfile invalidates
    const p1 = store.create({ id: 'p1', name: 'CachedProfile' });
    assert.equal(await backend.getCdpPort(p1.id), 9444);
    assert.equal(await backend.getCdpPort(p1.id), 9444);
    assert.equal(await backend.getCdpPort(p1.id), 9444);
    assert.equal(getProfileCalls, 1);

    await backend.stopProfile(p1.id);
    assert.equal(await backend.getCdpPort(p1.id), 9444);
    assert.equal(getProfileCalls, 2);

    // 4. New presets, proxies, system stats, team & job queue MCP tools
    const presetsRes = await server.handleMessage({
      jsonrpc: '2.0', id: 25, method: 'tools/call',
      params: { name: 'get_presets', arguments: {} }
    });
    const presetsJson = JSON.parse(presetsRes.result.content[0].text);
    assert.ok(presetsJson.osPresets.some(o => o.key === 'linux' && o.devices.length >= 3));

    const addPxRes = await server.handleMessage({
      jsonrpc: '2.0', id: 26, method: 'tools/call',
      params: { name: 'add_proxies', arguments: { proxies: ['http://1.2.3.4:8080'] } }
    });
    assert.equal(JSON.parse(addPxRes.result.content[0].text).total, 1);

    const sysRes = await server.handleMessage({
      jsonrpc: '2.0', id: 27, method: 'tools/call',
      params: { name: 'get_system_stats', arguments: {} }
    });
    const sysJson = JSON.parse(sysRes.result.content[0].text);
    assert.equal(sysJson.ok, true);
    assert.ok(sysJson.resources.totalMemMb > 0);

    const devProfRes = await server.handleMessage({
      jsonrpc: '2.0', id: 28, method: 'tools/call',
      params: { name: 'create_profile', arguments: { name: 'DevMac', osPreset: 'macos_arm', deviceId: 'mac_air_m1' } }
    });
    const devProfJson = JSON.parse(devProfRes.result.content[0].text);
    assert.equal(devProfJson.profile.fingerprint.deviceProfileId, 'mac_air_m1');

    // 5. Bulk update & encrypted 2FA vault MCP tools
    const devId = devProfJson.profile.id;
    const bulkRes = await server.handleMessage({
      jsonrpc: '2.0', id: 29, method: 'tools/call',
      params: { name: 'bulk_update_profiles', arguments: { ids: [devId], action: { type: 'moveFolder', folder: 'VIP' } } }
    });
    assert.equal(JSON.parse(bulkRes.result.content[0].text).updated, 1);

    const setAcctRes = await server.handleMessage({
      jsonrpc: '2.0', id: 30, method: 'tools/call',
      params: { name: 'set_profile_account', arguments: { profileId: devId, email: 'a@b.com', password: 'pw', totpSecret: 'JBSWY3DPEHPK3PXP' } }
    });
    assert.equal(JSON.parse(setAcctRes.result.content[0].text).ok, true);

    const totpRes = await server.handleMessage({
      jsonrpc: '2.0', id: 31, method: 'tools/call',
      params: { name: 'get_profile_totp', arguments: { profileId: devId } }
    });
    assert.match(JSON.parse(totpRes.result.content[0].text).code, /^\d{6}$/);
  } finally {
    await backend.shutdown();
    await api.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
