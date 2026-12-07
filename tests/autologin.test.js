const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { generateTotp } = require('../src/main/totp');
const { parseAccountBatch } = require('../src/main/accountParser');
const { AutoLoginRunner, PLATFORM_STRATEGIES } = require('../src/main/autoLoginRunner');
const { AutoPublisherRunner, PUBLISH_STRATEGIES, expandSpintax } = require('../src/main/autoPublisher');
const { AutoDmRunner, DM_PLATFORM_STRATEGIES, classifyTriggerFromText } = require('../src/main/autoDmRunner');
const { TOOLS } = require('../src/mcp/server');
const { PLATFORMS } = require('../src/main/fingerprintGenerator');
const { ProfileStore } = require('../src/main/profileStore');

test('generateTotp matches RFC 6238 test vector and handles otpauth URIs', () => {
  // RFC 6238 SHA-1 secret "12345678901234567890" in Base32 is GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
  const code = generateTotp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', { digits: 8, timestamp: 59000 });
  assert.equal(code, '94287082');

  const uriCode = generateTotp('otpauth://totp/Test:user?secret=JBSWY3DPEHPK3PXP&issuer=Test', { timestamp: 59000 });
  assert.equal(uriCode.length, 6);
  assert.match(uriCode, /^\d{6}$/);
});

test('parseAccountBatch parses Facebook Cookie+2FA, Outlook OAuth2, and 100-account batches', () => {
  const fbLine = '100099887766|Pass123!|JBSWY3DPEHPK3PXP|mail@gmail.com|MailPass|[{"name":"c_user","value":"100099887766","domain":".facebook.com","path":"/"}]';
  const outlookLine = 'testuser@outlook.com|OutPass99|M.C501_BAY.0.U.-abcdefghijklmnopqrstuvwxyz1234567890|9e5f94bc-e8a4-4e73-b8be-63364c29d753';

  const parsed = parseAccountBatch(`${fbLine}\n${outlookLine}`, 'auto');
  assert.equal(parsed.length, 2);

  assert.equal(parsed[0].platform, 'facebook');
  assert.equal(parsed[0].username, '100099887766');
  assert.equal(parsed[0].twoFactorSecret, 'JBSWY3DPEHPK3PXP');
  assert.equal(parsed[0].email, 'mail@gmail.com');
  assert.equal(parsed[0].cookies.length, 1);
  assert.equal(parsed[0].cookies[0].name, 'c_user');

  assert.equal(parsed[1].platform, 'outlook');
  assert.equal(parsed[1].username, 'testuser@outlook.com');
  assert.ok(parsed[1].oauthRefreshToken.startsWith('M.C501_BAY'));
  assert.equal(parsed[1].oauthClientId, '9e5f94bc-e8a4-4e73-b8be-63364c29d753');

  // 100-account batch stress check
  const hundred = Array.from({ length: 100 }, (_, i) => `10000000${i}|Pass${i}|JBSWY3DPEHPK3PXP`).join('\n');
  const batch = parseAccountBatch(hundred, 'facebook');
  assert.equal(batch.length, 100);

  // Cookie-domain auto-detection across platforms
  const ig = parseAccountBatch('iguser|pass|[{"name":"sessionid","value":"xyz","domain":".instagram.com"}]', 'auto');
  assert.equal(ig[0].platform, 'instagram');
  const li = parseAccountBatch('liuser|pass|[{"name":"li_at","value":"abc","domain":".linkedin.com"}]', 'auto');
  assert.equal(li[0].platform, 'linkedin');
});

test('PLATFORM_STRATEGIES covers every platform in PLATFORMS plus outlook', () => {
  for (const p of PLATFORMS) {
    assert.ok(PLATFORM_STRATEGIES[p.id], `Missing login strategy for platform: ${p.id}`);
    assert.ok(PLATFORM_STRATEGIES[p.id].loginUrl.startsWith('https://'));
  }
  assert.ok(PLATFORM_STRATEGIES.outlook);
});

test('AutoLoginRunner creates profiles and updates statusLabel from login results', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-autologin-'));
  try {
    const store = new ProfileStore(tmpDir);
    const fakeLauncher = {
      launch: async () => ({ ok: true, cdpPort: 9444 }),
      stop: async () => ({ ok: true })
    };
    const runner = new AutoLoginRunner(store, fakeLauncher);
    runner._processAccount = async (_acc, profileId) => {
      store.update(profileId, { statusLabel: 'Logged In' });
      return { status: 'logged_in', method: 'cookie' };
    };

    const accounts = parseAccountBatch('1000112233|Pass1|JBSWY3DPEHPK3PXP\nuser2@outlook.com|Pass2|M.C501_BAY.0.U.-longtoken12345678901234567890|9e5f94bc-e8a4-4e73-b8be-63364c29d753');
    const summary = await runner.start({ accounts, folder: 'BatchTest' });

    assert.equal(summary.total, 2);
    assert.equal(summary.loggedIn, 2);
    assert.equal(summary.failed, 0);
    const listed = store.list({ folder: 'BatchTest' });
    assert.equal(listed.total, 2);
    assert.equal(listed.items[0].statusLabel, 'Logged In');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PUBLISH_STRATEGIES covers all 37 PLATFORMS and expandSpintax resolves variations', () => {
  for (const p of PLATFORMS) {
    assert.ok(PUBLISH_STRATEGIES[p.id], `Missing publish strategy for platform: ${p.id}`);
    assert.ok(PUBLISH_STRATEGIES[p.id].composeUrl.startsWith('https://'));
  }
  assert.ok(TOOLS.some(t => t.name === 'browser_upload_files'));

  const out = expandSpintax('{Hello|Hi} {world|creators}!');
  assert.match(out, /^(Hello|Hi) (world|creators)!$/);
});

test('AutoPublisherRunner validates media and publishes carousel/video across selected profiles', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-autopub-'));
  const media1 = path.join(tmpDir, 'slide1.png');
  const media2 = path.join(tmpDir, 'slide2.png');
  fs.writeFileSync(media1, 'png1');
  fs.writeFileSync(media2, 'png2');

  try {
    const store = new ProfileStore(tmpDir);
    const p1 = store.create({ name: 'IG-1', platform: 'instagram' });
    const p2 = store.create({ name: 'YT-1', platform: 'youtube' });
    const fakeLauncher = { launch: async () => ({ ok: true, cdpPort: 9555 }), stop: async () => ({ ok: true }) };
    const pub = new AutoPublisherRunner(store, fakeLauncher);

    await assert.rejects(
      () => pub.start({ profileIds: [p1.id], postType: 'carousel', mediaFiles: [] }),
      /media file/i
    );

    pub._publishForProfile = async (profile, job) => {
      assert.equal(job.mediaFiles.length, 2);
      store.update(profile.id, { statusLabel: job.draftOnly ? 'Draft Ready' : 'Published' });
      return { status: job.draftOnly ? 'draft_ready' : 'published' };
    };

    const res = await pub.start({
      profileIds: [p1.id, p2.id],
      postType: 'carousel',
      caption: '{Great|Awesome} carousel',
      mediaFiles: [media1, media2],
      delaySeconds: 0
    });

    assert.equal(res.total, 2);
    assert.equal(res.published, 2);
    assert.equal(store.getById(p1.id).statusLabel, 'Published');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DM_PLATFORM_STRATEGIES excludes YouTube, covers all 37 PLATFORMS, and classifies triggers', () => {
  for (const p of PLATFORMS) {
    assert.ok(DM_PLATFORM_STRATEGIES[p.id], `Missing DM strategy entry for: ${p.id}`);
  }
  assert.equal(DM_PLATFORM_STRATEGIES.youtube.supported, false);
  assert.match(DM_PLATFORM_STRATEGIES.youtube.reason, /youtube/i);
  assert.equal(DM_PLATFORM_STRATEGIES.instagram.supported, true);
  assert.ok(DM_PLATFORM_STRATEGIES.x.triggers.includes('retweet'));
  assert.ok(DM_PLATFORM_STRATEGIES.facebook.triggers.includes('share'));

  assert.equal(classifyTriggerFromText('alex started following you'), 'follow');
  assert.equal(classifyTriggerFromText('sara liked your post'), 'like');
  assert.equal(classifyTriggerFromText('john commented: GUIDE please'), 'comment');
  assert.equal(classifyTriggerFromText('mike shared your post'), 'share');
  assert.equal(classifyTriggerFromText('jane retweeted your post'), 'retweet');
});

test('AutoDmRunner skips YouTube, enforces keyword filter, and deduplicates DM history', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adb-autodm-'));
  try {
    const store = new ProfileStore(tmpDir);
    const yt = store.create({ name: 'YT-1', platform: 'youtube' });
    const ig = store.create({ name: 'IG-1', platform: 'instagram' });
    const fakeLauncher = { launch: async () => ({ ok: true, cdpPort: 9666 }), stop: async () => ({ ok: true }) };
    const dm = new AutoDmRunner(tmpDir, store, fakeLauncher);

    const sentTargets = [];
    const cdpStubCandidates = [
      { recipient: 'alice', text: 'alice commented: GUIDE please!', trigger: 'comment' },
      { recipient: 'bob', text: 'bob commented: nice photo', trigger: 'comment' },
      { recipient: 'carol', text: 'carol started following you', trigger: 'follow' }
    ];
    dm._scanNotifications = async () => cdpStubCandidates;
    dm._sendDm = async (_port, _tid, _strat, recipient, text) => {
      sentTargets.push({ recipient, text });
    };

    const origWait = require('../src/mcp/cdpClient').waitForCdpReady;
    require('../src/mcp/cdpClient').waitForCdpReady = async () => [{ targetId: 't1' }];
    try {
      const res1 = await dm.start({
        profileIds: [yt.id, ig.id],
        triggers: ['follow', 'comment'],
        commentKeywords: 'GUIDE',
        messageTemplate: 'Hi {{name}}!',
        leadMagnetUrl: 'https://example.com/guide',
        delayMinSec: 0,
        delayMaxSec: 0
      });

      // YouTube skipped (1), bob filtered out by keyword 'GUIDE', alice & carol sent (2)
      assert.equal(res1.skipped, 1);
      assert.equal(res1.dmsSent, 2);
      assert.deepEqual(sentTargets.map(s => s.recipient), ['alice', 'carol']);
      assert.ok(sentTargets[0].text.includes('Hi alice! https://example.com/guide'));
      assert.equal(dm.getHistory().length, 2);

      // Re-run should deduplicate alice & carol -> 0 new DMs sent
      const res2 = await dm.start({
        profileIds: [ig.id],
        triggers: ['follow', 'comment'],
        commentKeywords: 'GUIDE',
        messageTemplate: 'Hi {{name}}!',
        delayMinSec: 0,
        delayMaxSec: 0
      });
      assert.equal(res2.dmsSent, 0);
    } finally {
      require('../src/mcp/cdpClient').waitForCdpReady = origWait;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Regression guards: exact domain matching, safe spintax, and word-boundary trigger parsing', () => {
  // Domains ending in x.com (dropbox.com, netflix.com) must NOT misdetect as x
  const nonX = parseAccountBatch('user1|pass|[{"name":"sid","value":"1","domain":".dropbox.com"}]', 'auto');
  assert.notEqual(nonX[0].platform, 'x');
  const realX = parseAccountBatch('user2|pass|[{"name":"auth_token","value":"1","domain":".x.com"}]', 'auto');
  assert.equal(realX[0].platform, 'x');

  // expandSpintax preserves single-brace placeholders without pipe
  const sp = expandSpintax('{Hello|Hi} {{name}}');
  assert.match(sp, /^(Hello|Hi) \{\{name\}\}$/);

  // classifyTriggerFromText respects word boundaries (no false positives on unlikely/dislike)
  assert.equal(classifyTriggerFromText('user said unlikely story'), '');
  assert.equal(classifyTriggerFromText('user disliked your video'), '');
  assert.equal(classifyTriggerFromText('user liked your video'), 'like');
});
