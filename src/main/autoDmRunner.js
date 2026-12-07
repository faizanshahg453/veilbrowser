const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { expandSpintax } = require('./autoPublisher');
const { sleep, waitForAnySelector, clickIfPresent } = require('./automationUtils');
const { atomicWriteFileSync } = require('./securityUtils');
const cdp = require('../mcp/cdpClient');

function randomBetween(minSec, maxSec) {
  const minVal = minSec === undefined || minSec === null ? 15 : Number(minSec);
  const maxVal = maxSec === undefined || maxSec === null ? minVal : Number(maxSec);
  const lo = Math.max(0, Number.isFinite(minVal) ? minVal : 15);
  const hi = Math.max(lo, Number.isFinite(maxVal) ? maxVal : lo);
  return (lo + Math.random() * (hi - lo)) * 1000;
}

const DM_PLATFORM_STRATEGIES = {
  instagram: {
    supported: true,
    name: 'Instagram',
    triggers: ['follow', 'like', 'comment'],
    notificationsUrl: 'https://www.instagram.com/',
    dmComposeUrl: 'https://www.instagram.com/direct/new/',
    notifTriggerSel: 'a[href*="notifications"], [aria-label="Notifications"]',
    recipientSearchSel: 'input[name="queryBox"], input[placeholder*="Search" i]',
    recipientResultSel: '[role="dialog"] [role="button"], [role="listbox"] [role="option"]',
    nextSel: '[role="dialog"] button',
    nextText: 'Chat',
    messageInputSel: 'div[aria-label="Message"][contenteditable="true"], [role="textbox"][contenteditable="true"]',
    sendByEnter: true
  },
  x: {
    supported: true,
    name: 'X / Twitter',
    triggers: ['follow', 'like', 'comment', 'retweet'],
    notificationsUrl: 'https://x.com/notifications',
    dmComposeUrl: 'https://x.com/messages/compose',
    recipientSearchSel: 'input[data-testid="searchPeople"]',
    recipientResultSel: '[data-testid="TypeaheadUser"]',
    nextSel: '[data-testid="nextButton"]',
    messageInputSel: '[data-testid="dmComposerTextInput"], [role="textbox"]',
    sendSel: '[data-testid="dmComposerSendButton"]',
    sendByEnter: true
  },
  facebook: {
    supported: true,
    name: 'Facebook',
    triggers: ['follow', 'like', 'comment', 'share'],
    notificationsUrl: 'https://www.facebook.com/notifications',
    dmComposeUrl: 'https://www.facebook.com/messages/new',
    recipientSearchSel: 'input[aria-label*="To:" i], input[placeholder*="Type a name" i]',
    recipientResultSel: '[role="listbox"] [role="option"], ul[role="listbox"] li',
    messageInputSel: '[aria-label="Message"][contenteditable="true"], [role="textbox"][contenteditable="true"]',
    sendByEnter: true
  },
  tiktok: {
    supported: true,
    name: 'TikTok',
    triggers: ['follow', 'like', 'comment', 'share'],
    notificationsUrl: 'https://www.tiktok.com/messages',
    dmComposeUrl: 'https://www.tiktok.com/messages',
    recipientSearchSel: 'input[placeholder*="Search" i]',
    recipientResultSel: '[data-e2e="chat-list-item"], [role="listitem"]',
    messageInputSel: '.public-DraftEditor-content, [contenteditable="true"]',
    sendByEnter: true,
    note: 'TikTok only allows DMs when recipient privacy permits (e.g. mutual followers).'
  },
  linkedin: {
    supported: true,
    name: 'LinkedIn',
    triggers: ['follow', 'like', 'comment', 'share'],
    notificationsUrl: 'https://www.linkedin.com/notifications/',
    dmComposeUrl: 'https://www.linkedin.com/messaging/thread/new/',
    recipientSearchSel: 'input.msg-connections-typeahead__search-field, input[placeholder*="Type a name" i]',
    recipientResultSel: '.msg-connections-typeahead__result, [role="option"]',
    messageInputSel: '.msg-form__contenteditable[contenteditable="true"], [role="textbox"]',
    sendSel: 'button.msg-form__send-button',
    sendByEnter: false
  },
  reddit: {
    supported: true,
    name: 'Reddit',
    triggers: ['follow', 'comment'],
    notificationsUrl: 'https://www.reddit.com/notifications',
    dmComposeUrl: 'https://www.reddit.com/message/compose/',
    recipientSearchSel: 'input[name="to"]',
    titleSel: 'input[name="subject"]',
    messageInputSel: 'textarea[name="text"], textarea',
    sendSel: 'button[type="submit"]'
  },
  bluesky: {
    supported: true,
    name: 'Bluesky',
    triggers: ['follow', 'like', 'comment', 'retweet'],
    notificationsUrl: 'https://bsky.app/notifications',
    dmComposeUrl: 'https://bsky.app/messages',
    recipientSearchSel: 'input[placeholder*="Search" i]',
    recipientResultSel: '[role="button"]',
    messageInputSel: 'textarea, [contenteditable="true"]',
    sendByEnter: true
  },
  pinterest: {
    supported: true,
    name: 'Pinterest',
    triggers: ['follow', 'comment'],
    notificationsUrl: 'https://www.pinterest.com/',
    dmComposeUrl: 'https://www.pinterest.com/',
    recipientSearchSel: 'input[placeholder*="Search" i]',
    messageInputSel: 'textarea, [contenteditable="true"]',
    sendByEnter: true
  },
  threads: {
    supported: false,
    name: 'Threads',
    reason: 'Threads uses Instagram Direct for messaging; run Auto-DM on Instagram instead.'
  },
  discord: {
    supported: true,
    name: 'Discord',
    triggers: ['follow', 'comment'],
    notificationsUrl: 'https://discord.com/channels/@me',
    dmComposeUrl: 'https://discord.com/channels/@me',
    messageInputSel: '[role="textbox"][contenteditable="true"]',
    sendByEnter: true
  },
  telegram: {
    supported: true,
    name: 'Telegram',
    triggers: ['comment'],
    notificationsUrl: 'https://web.telegram.org/',
    dmComposeUrl: 'https://web.telegram.org/',
    recipientSearchSel: 'input[type="search"], #telegram-search-input',
    messageInputSel: '[contenteditable="true"]',
    sendByEnter: true
  },
  whatsapp: {
    supported: true,
    name: 'WhatsApp',
    triggers: ['comment'],
    notificationsUrl: 'https://web.whatsapp.com/',
    dmComposeUrl: 'https://web.whatsapp.com/',
    recipientSearchSel: '[contenteditable="true"][data-tab="3"]',
    messageInputSel: '[contenteditable="true"][data-tab="10"]',
    sendByEnter: true
  },
  tumblr: {
    supported: true,
    name: 'Tumblr',
    triggers: ['follow', 'like', 'comment', 'share'],
    notificationsUrl: 'https://www.tumblr.com/activity',
    dmComposeUrl: 'https://www.tumblr.com/messaging',
    messageInputSel: 'textarea, [contenteditable="true"]',
    sendByEnter: true
  },
  twitch: {
    supported: true,
    name: 'Twitch',
    triggers: ['follow', 'comment'],
    notificationsUrl: 'https://www.twitch.tv/activity',
    dmComposeUrl: 'https://www.twitch.tv/',
    messageInputSel: 'textarea',
    sendByEnter: true
  },
  quora: {
    supported: true,
    name: 'Quora',
    triggers: ['follow', 'comment'],
    notificationsUrl: 'https://www.quora.com/notifications',
    dmComposeUrl: 'https://www.quora.com/',
    messageInputSel: '[contenteditable="true"]',
    sendByEnter: false
  },
  snapchat: {
    supported: true,
    name: 'Snapchat',
    triggers: ['follow'],
    notificationsUrl: 'https://web.snapchat.com/',
    dmComposeUrl: 'https://web.snapchat.com/',
    messageInputSel: '[contenteditable="true"]',
    sendByEnter: true
  },

  // Platforms WITHOUT social user-to-user Auto-DM support
  youtube: { supported: false, name: 'YouTube', reason: 'YouTube does not support Direct Messages (DMs).' },
  gmail: { supported: false, name: 'Gmail', reason: 'Gmail is an email client, not a social DM platform.' },
  outlook: { supported: false, name: 'Outlook', reason: 'Outlook is an email client, not a social DM platform.' },
  yahoo: { supported: false, name: 'Yahoo', reason: 'Yahoo is an email client, not a social DM platform.' },
  google: { supported: false, name: 'Google', reason: 'Google Search does not have Direct Messages.' },
  vimeo: { supported: false, name: 'Vimeo', reason: 'Vimeo does not support engagement-triggered social DMs.' },
  soundcloud: { supported: false, name: 'SoundCloud', reason: 'SoundCloud messaging is limited on web.' },
  rumble: { supported: false, name: 'Rumble', reason: 'Rumble does not support user-to-user DMs.' },
  kick: { supported: false, name: 'Kick', reason: 'Kick does not support private DMs.' },
  spotify: { supported: false, name: 'Spotify', reason: 'Spotify does not support Direct Messages.' },
  medium: { supported: false, name: 'Medium', reason: 'Medium does not support Direct Messages.' },
  wordpress: { supported: false, name: 'WordPress', reason: 'WordPress does not support Direct Messages.' },
  github: { supported: false, name: 'GitHub', reason: 'GitHub does not support Direct Messages.' },
  amazon: { supported: false, name: 'Amazon', reason: 'Amazon does not support social Direct Messages.' },
  ebay: { supported: false, name: 'eBay', reason: 'eBay does not support social engagement DMs.' },
  etsy: { supported: false, name: 'Etsy', reason: 'Etsy does not support social engagement DMs.' },
  shopify: { supported: false, name: 'Shopify', reason: 'Shopify does not support social Direct Messages.' },
  aliexpress: { supported: false, name: 'AliExpress', reason: 'AliExpress does not support social engagement DMs.' },
  paypal: { supported: false, name: 'PayPal', reason: 'PayPal does not support social Direct Messages.' },
  fiverr: { supported: false, name: 'Fiverr', reason: 'Fiverr only supports order/inbox chat, not engagement triggers.' },
  upwork: { supported: false, name: 'Upwork', reason: 'Upwork only supports contract chat, not engagement triggers.' }
};

function classifyTriggerFromText(text) {
  const t = String(text || '').toLowerCase();
  if (/\bretweet(?:ed|s)?\b|\brepost(?:ed|s)?\b/.test(t)) return 'retweet';
  if (/\bshar(?:ed|ing|es)\b|\bshared\b/.test(t)) return 'share';
  if (/\bcomment(?:ed|s|ing)?\b|\brepl(?:ied|y|ies)\b|\bmention(?:ed|s)?\b/.test(t)) return 'comment';
  if (/\blike[sd]?\b|\breact(?:ed|s)?\b/.test(t)) return 'like';
  if (/\bfollow(?:ed|ing|s)?\b|\bconnected with you\b/.test(t)) return 'follow';
  return '';
}

class AutoDmRunner extends EventEmitter {
  constructor(dataDir, store, launcher, selectorRegistry = null) {
    super();
    this.dataDir = dataDir;
    this.store = store;
    this.launcher = launcher;
    this.selectorRegistry = selectorRegistry;
    this.historyPath = path.join(dataDir, 'dm_history.json');
    this.history = this._loadHistory();
    this.sentKeys = new Set(this.history.map(h => this._makeKey(h.profileId, h.platform, h.recipient)));
    this.running = false;
    this.stopRequested = false;
    this.progress = {
      running: false,
      current: 0,
      total: 0,
      dmsSent: 0,
      skipped: 0,
      failed: 0,
      message: 'Idle'
    };
  }

  _makeKey(profileId, platform, recipient) {
    return `${profileId}::${platform}::${String(recipient || '').toLowerCase().trim()}`;
  }

  _loadHistory() {
    if (!fs.existsSync(this.historyPath)) return [];
    try {
      const data = JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  }

  _saveHistory() {
    atomicWriteFileSync(this.historyPath, JSON.stringify(this.history, null, 2));
  }

  hasSent(profileId, platform, recipient) {
    return this.sentKeys.has(this._makeKey(profileId, platform, recipient));
  }

  recordSent({ profileId, platform, recipient, trigger, message, dryRun = false }) {
    if (dryRun) return;
    const key = this._makeKey(profileId, platform, recipient);
    if (this.sentKeys.has(key)) return;
    this.sentKeys.add(key);
    this.history.unshift({
      profileId,
      platform,
      recipient: String(recipient || '').trim(),
      trigger,
      messagePreview: String(message || '').slice(0, 120),
      sentAt: new Date().toISOString()
    });
    if (this.history.length > 5000) this.history.length = 5000;
    this._saveHistory();
  }

  getHistory(limit = 100) {
    return this.history.slice(0, limit);
  }

  clearHistory() {
    this.history = [];
    this.sentKeys.clear();
    this._saveHistory();
    return true;
  }

  getPlatformCapabilities() {
    return DM_PLATFORM_STRATEGIES;
  }

  getStatus() {
    return this.progress;
  }

  _emitProgress(patch) {
    this.progress = { ...this.progress, ...patch };
    this.emit('progress', this.progress);
  }

  stop() {
    this.stopRequested = true;
    this._emitProgress({ message: 'Stopping Auto-DM runner...' });
  }

  _renderMessage(template, leadMagnetUrl, recipientName) {
    let msg = String(template || '').replace(/\{\{\s*name\s*\}\}/gi, recipientName || 'there');
    msg = expandSpintax(msg);
    if (leadMagnetUrl && !msg.includes(leadMagnetUrl)) {
      msg = `${msg.trim()} ${leadMagnetUrl.trim()}`.trim();
    }
    return msg;
  }

  _matchesFilters(candidate, enabledTriggers, keywords) {
    if (!candidate || !candidate.recipient || !candidate.trigger) return false;
    if (!enabledTriggers.includes(candidate.trigger)) return false;
    if (candidate.trigger === 'comment' && keywords.length > 0) {
      const lower = String(candidate.text || '').toLowerCase();
      if (!keywords.some(kw => lower.includes(kw))) return false;
    }
    return true;
  }

  async _scanNotifications(cdpPort, targetId, strategy) {
    await cdp.navigate(cdpPort, targetId, { url: strategy.notificationsUrl, waitUntil: 'domcontentloaded' });
    await sleep(2500);

    if (strategy.notifTriggerSel) {
      await cdp.click(cdpPort, targetId, { selector: strategy.notifTriggerSel }).catch(() => {});
      await sleep(1800);
    }

    const res = await cdp.evaluate(cdpPort, targetId, {
      expression: `(() => {
        const items = [];
        const seen = new Set();
        const containers = document.querySelectorAll('[role="listitem"], [data-testid="notification"], article, [role="row"], section > div > div');
        for (const el of containers) {
          if (items.length >= 60) break;
          const text = (el.innerText || '').trim().replace(/\\s+/g, ' ');
          if (!text || text.length < 6 || text.length > 400) continue;
          const link = el.querySelector('a[href^="/"], a[href^="https://"]');
          let handle = '';
          if (link) {
            const href = link.getAttribute('href') || '';
            const m = href.match(/(?:^(?:\\/(?:in|u|user)\\/|\\/@?|https?:\\/\\/[^/]+\\/(?:in\\/|u\\/|user\\/|@)?))([A-Za-z0-9._-]{2,40})(?:\\/|$|\\?)/i);
            if (m && !['notifications', 'messages', 'explore', 'home', 'i', 'p', 'reel', 'status', 'watch', 'in', 'u', 'user'].includes(m[1].toLowerCase())) {
              handle = m[1].replace(/^@/, '');
            }
          }
          if (!handle) {
            const strong = el.querySelector('strong, b, [dir="ltr"] span');
            if (strong) handle = (strong.innerText || '').trim().replace(/^@/, '');
          }
          if (!handle || seen.has(handle + '|' + text.slice(0, 30))) continue;
          seen.add(handle + '|' + text.slice(0, 30));
          items.push({ recipient: handle, text });
        }
        return items;
      })()`
    }).catch(() => ({ value: [] }));

    const raw = Array.isArray(res?.value) ? res.value : [];
    return raw.map(item => ({
      recipient: item.recipient,
      text: item.text,
      trigger: classifyTriggerFromText(item.text)
    }));
  }

  async _sendDm(cdpPort, targetId, strategy, recipient, text) {
    await cdp.navigate(cdpPort, targetId, { url: strategy.dmComposeUrl, waitUntil: 'domcontentloaded' });
    await sleep(2200);

    if (strategy.recipientSearchSel) {
      const searchSel = await waitForAnySelector(cdpPort, targetId, [strategy.recipientSearchSel], 6000);
      if (!searchSel) {
        throw new Error(`DM recipient search box not found on ${strategy.name}`);
      }
      await cdp.type(cdpPort, targetId, { selector: searchSel, text: recipient, clear: true });
      await sleep(1400);
      if (strategy.recipientResultSel) {
        const resSel = await waitForAnySelector(cdpPort, targetId, [strategy.recipientResultSel], 4000);
        if (!resSel) {
          throw new Error(`Recipient "@${recipient}" not found in ${strategy.name} DM search`);
        }
        await cdp.click(cdpPort, targetId, { selector: resSel });
        await sleep(700);
      }
      if (strategy.nextSel || strategy.nextText) {
        await clickIfPresent(cdpPort, targetId, strategy.nextSel, strategy.nextText).catch(() => {});
        await sleep(800);
      }
    }

    const inputSel = await waitForAnySelector(cdpPort, targetId, [strategy.messageInputSel], 6000);
    if (!inputSel) {
      throw new Error(`DM message input not found on ${strategy.name}`);
    }
    await cdp.type(cdpPort, targetId, {
      selector: inputSel,
      text,
      clear: false,
      pressEnter: false
    });
    await sleep(600);

    if (strategy.sendSel) {
      const sent = await clickIfPresent(cdpPort, targetId, strategy.sendSel, strategy.sendText);
      if (!sent && strategy.sendByEnter) {
        await cdp.pressKey(cdpPort, targetId, { key: 'Enter' });
      }
    } else if (strategy.sendByEnter) {
      await cdp.pressKey(cdpPort, targetId, { key: 'Enter' });
    }
    await sleep(1000);
  }

  async _processProfile(profile, job) {
    const platform = profile.platform || 'instagram';
    const strategy = this.selectorRegistry
      ? this.selectorRegistry.getStrategy('dm', platform, DM_PLATFORM_STRATEGIES)
      : DM_PLATFORM_STRATEGIES[platform];

    if (!strategy || !strategy.supported) {
      const reason = strategy?.reason || `Auto-DM is not supported on ${platform}`;
      return { status: 'skipped', reason, sentCount: 0 };
    }

    const activeTriggers = job.triggers.filter(t => strategy.triggers.includes(t));
    if (!activeTriggers.length) {
      return { status: 'skipped', reason: `Selected triggers are not supported on ${strategy.name}`, sentCount: 0 };
    }

    const launchRes = await this.launcher.launch(profile.id, { enableCdp: true });
    const cdpPort = launchRes?.cdpPort;
    if (!cdpPort) {
      await this.launcher.stop(profile.id).catch(() => {});
      throw new Error('Browser launched without CDP port');
    }

    try {
      const targets = await cdp.waitForCdpReady(cdpPort, 12000);
      const targetId = targets[0].targetId;

      const candidates = await this._scanNotifications(cdpPort, targetId, strategy);
      const keywords = job.commentKeywords;
      const eligible = [];

      for (const c of candidates) {
        if (!this._matchesFilters(c, activeTriggers, keywords)) continue;
        if (this.hasSent(profile.id, platform, c.recipient)) continue;
        if (!eligible.some(e => e.recipient.toLowerCase() === c.recipient.toLowerCase())) {
          eligible.push(c);
        }
      }

      const rawMax = Number(job.maxDmsPerProfile);
      const maxDms = Number.isFinite(rawMax) ? Math.max(0, rawMax) : 15;
      const cap = Math.min(eligible.length, maxDms);
      let sentCount = 0;

      for (let i = 0; i < cap; i++) {
        if (this.stopRequested) break;
        const target = eligible[i];
        const msg = this._renderMessage(job.messageTemplate, job.leadMagnetUrl, target.recipient);

        if (!job.dryRun) {
          await this._sendDm(cdpPort, targetId, strategy, target.recipient, msg);
          this.recordSent({
            profileId: profile.id,
            platform,
            recipient: target.recipient,
            trigger: target.trigger,
            message: msg
          });
        }
        sentCount++;
        this._emitProgress({
          message: `${job.dryRun ? '[DRY RUN] Would DM' : 'Sent DM to'} @${target.recipient} on ${strategy.name} (${target.trigger})`
        });

        if (i < cap - 1 && !this.stopRequested && !job.dryRun) {
          await sleep(randomBetween(job.delayMinSec, job.delayMaxSec));
        }
      }

      return { status: 'done', sentCount, matchedCount: eligible.length };
    } finally {
      if (job.closeAfterRun) {
        await this.launcher.stop(profile.id).catch(() => {});
      }
    }
  }

  async start({
    profileIds = [],
    triggers = ['follow', 'comment'],
    commentKeywords = [],
    messageTemplate = '{Hey|Hi} {{name}}! Thanks for connecting — here is your link:',
    leadMagnetUrl = '',
    maxDmsPerProfile = 15,
    delayMinSec = 15,
    delayMaxSec = 35,
    dryRun = false,
    closeAfterRun = true
  } = {}) {
    if (this.running) throw new Error('Auto-DM is already running');
    const ids = Array.from(new Set(profileIds)).filter(Boolean);
    if (!ids.length) throw new Error('Select at least 1 profile for Auto-DM');
    if (!String(messageTemplate || '').trim()) throw new Error('Enter a DM message template');
    if (!Array.isArray(triggers) || !triggers.length) throw new Error('Select at least 1 trigger (Follow, Like, Comment, Share, Retweet)');

    const cleanKeywords = Array.isArray(commentKeywords)
      ? commentKeywords.map(k => k.trim().toLowerCase()).filter(Boolean)
      : String(commentKeywords || '').split(',').map(k => k.trim().toLowerCase()).filter(Boolean);

    this.running = true;
    this.stopRequested = false;

    let dmsSent = 0;
    let skipped = 0;
    let failed = 0;

    this._emitProgress({
      running: true,
      current: 0,
      total: ids.length,
      dmsSent: 0,
      skipped: 0,
      failed: 0,
      message: `Starting Auto-DM scan across ${ids.length} profiles...`
    });

    try {
      for (let i = 0; i < ids.length; i++) {
        if (this.stopRequested) break;
        const pid = ids[i];
        const prof = this.store.getById(pid);
        if (!prof) continue;

        this._emitProgress({
          current: i + 1,
          message: `[${i + 1}/${ids.length}] Checking ${prof.name} (${prof.platform || 'unknown'})...`
        });

        try {
          const res = await this._processProfile(prof, {
            triggers,
            commentKeywords: cleanKeywords,
            messageTemplate,
            leadMagnetUrl,
            maxDmsPerProfile,
            delayMinSec,
            delayMaxSec,
            dryRun,
            closeAfterRun
          });
          if (res.status === 'skipped') {
            skipped++;
            this._emitProgress({ message: `Skipped ${prof.name}: ${res.reason}` });
          } else {
            dmsSent += res.sentCount;
          }
        } catch (err) {
          failed++;
          await this.launcher.stop(pid).catch(() => {});
        }

        this._emitProgress({ dmsSent, skipped, failed });
      }

      this._emitProgress({
        running: false,
        message: this.stopRequested
          ? `Stopped. DMs ${dryRun ? 'matched' : 'sent'}: ${dmsSent}, Skipped: ${skipped}, Failed: ${failed}`
          : `Auto-DM complete! ${dryRun ? 'Matched' : 'Sent'}: ${dmsSent}, Skipped: ${skipped}, Failed: ${failed}`
      });
    } finally {
      this.running = false;
      this.stopRequested = false;
    }

    return this.progress;
  }
}

module.exports = { AutoDmRunner, DM_PLATFORM_STRATEGIES, classifyTriggerFromText };
