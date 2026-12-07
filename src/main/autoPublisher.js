const fs = require('fs');
const { EventEmitter } = require('events');
const { sleep, hasSelector, waitForAnySelector, clickIfPresent } = require('./automationUtils');
const cdp = require('../mcp/cdpClient');

function expandSpintax(text) {
  let out = String(text || '');
  const re = /\{([^{}]*\|[^{}]*)\}/g;
  for (let pass = 0; pass < 20 && re.test(out); pass++) {
    re.lastIndex = 0;
    out = out.replace(re, (_m, inner) => {
      const choices = inner.split('|');
      return choices[Math.floor(Math.random() * choices.length)] ?? '';
    });
  }
  return out;
}

const DEFAULT_CAPTION_SEL = '[contenteditable="true"][role="textbox"], div[contenteditable="true"], textarea';
const DEFAULT_FILE_SEL = 'input[type="file"]';

const PUBLISH_STRATEGIES = {
  youtube: {
    composeUrl: 'https://studio.youtube.com/',
    supportedTypes: ['video'],
    openComposerSel: '#create-icon, ytcp-button#create-icon, [aria-label="Create"]',
    openComposerStep2Text: 'Upload videos',
    fileInputSel: 'input[type="file"]',
    titleSel: '#textbox[aria-label*="title" i], ytcp-social-suggestions-textbox #textbox',
    captionSel: '#description-textarea #textbox, [aria-label*="description" i]',
    nextSelectors: ['#next-button', '#next-button', '#next-button'],
    prePublishClickSel: 'tp-yt-paper-radio-button[name="PUBLIC"]',
    submitSel: '#done-button',
    submitText: 'Publish'
  },
  facebook: {
    composeUrl: 'https://www.facebook.com/',
    supportedTypes: ['text', 'image', 'carousel', 'video'],
    openComposerSel: '[role="button"][aria-label*="Create a post" i], [aria-label*="What\'s on your mind" i]',
    openComposerText: "What's on your mind",
    fileInputSel: 'input[type="file"][accept*="image"], input[type="file"]',
    captionSel: '[role="dialog"] [contenteditable="true"][role="textbox"], [contenteditable="true"][role="textbox"]',
    submitSel: '[role="dialog"] [aria-label="Post"], [aria-label="Post"]',
    submitText: 'Post'
  },
  instagram: {
    composeUrl: 'https://www.instagram.com/',
    supportedTypes: ['image', 'carousel', 'video'],
    openComposerSel: 'a[href="#"] svg[aria-label="New post"], [aria-label="New post"], [aria-label="Create"]',
    openComposerText: 'Create',
    fileInputSel: 'form input[type="file"], input[type="file"]',
    captionSel: 'div[aria-label*="Write a caption" i], textarea[aria-label*="caption" i], [role="dialog"] [contenteditable="true"]',
    nextSelectors: ['[role="dialog"] button', '[role="dialog"] button'],
    nextText: 'Next',
    submitSel: '[role="dialog"] button',
    submitText: 'Share'
  },
  tiktok: {
    composeUrl: 'https://www.tiktok.com/tiktokstudio/upload',
    supportedTypes: ['video', 'image', 'carousel'],
    fileInputSel: 'input[type="file"]',
    captionSel: '.public-DraftEditor-content, [contenteditable="true"]',
    submitSel: 'button[data-e2e="post_video_button"], button[type="submit"]',
    submitText: 'Post'
  },
  x: {
    composeUrl: 'https://x.com/compose/post',
    supportedTypes: ['text', 'image', 'carousel', 'video'],
    fileInputSel: 'input[data-testid="fileInput"], input[type="file"]',
    captionSel: '[data-testid="tweetTextarea_0"], [role="textbox"]',
    submitSel: '[data-testid="tweetButton"], [data-testid="tweetButtonInline"]',
    submitText: 'Post'
  },
  linkedin: {
    composeUrl: 'https://www.linkedin.com/feed/',
    supportedTypes: ['text', 'image', 'carousel', 'video'],
    openComposerSel: 'button.share-box-feed-entry__trigger, [aria-label*="Start a post" i]',
    openComposerText: 'Start a post',
    fileInputSel: 'input[type="file"]',
    captionSel: '.ql-editor[contenteditable="true"], [role="textbox"]',
    nextText: 'Done',
    submitSel: 'button.share-actions__primary-action',
    submitText: 'Post'
  },
  pinterest: {
    composeUrl: 'https://www.pinterest.com/pin-creation-tool/',
    supportedTypes: ['image', 'video'],
    fileInputSel: '#storyboard-upload-input, input[type="file"]',
    titleSel: '#storyboard-selector-title, input[placeholder*="Add a title" i]',
    captionSel: '[data-test-id="storyboard-description-input"] [contenteditable="true"], [role="textbox"], textarea',
    submitSel: '[data-test-id="storyboard-creation-nav-done"] button, button',
    submitText: 'Publish'
  },
  threads: {
    composeUrl: 'https://www.threads.net/',
    supportedTypes: ['text', 'image', 'carousel', 'video'],
    openComposerSel: '[aria-label="Create"], [aria-label="New thread"]',
    openComposerText: 'Create',
    fileInputSel: 'input[type="file"]',
    captionSel: '[role="dialog"] [contenteditable="true"], [role="textbox"]',
    submitSel: '[role="dialog"] button',
    submitText: 'Post'
  },
  reddit: {
    composeUrl: 'https://www.reddit.com/submit',
    supportedTypes: ['text', 'image', 'carousel', 'video'],
    titleSel: 'textarea[name="title"], input[name="title"]',
    fileInputSel: 'input[type="file"]',
    captionSel: '[contenteditable="true"][role="textbox"], textarea',
    submitSel: 'button[type="submit"]',
    submitText: 'Post'
  },
  bluesky: {
    composeUrl: 'https://bsky.app/',
    supportedTypes: ['text', 'image', 'carousel', 'video'],
    openComposerSel: '[data-testid="composeBtn"], button[aria-label*="New post" i]',
    fileInputSel: 'input[type="file"]',
    captionSel: '[data-testid="composerTextInput"], [contenteditable="true"]',
    submitSel: '[data-testid="composerPublishBtn"]',
    submitText: 'Post'
  },
  tumblr: {
    composeUrl: 'https://www.tumblr.com/new/text',
    supportedTypes: ['text', 'image', 'carousel', 'video'],
    fileInputSel: 'input[type="file"]',
    captionSel: '[contenteditable="true"], textarea',
    submitSel: 'button[type="submit"]',
    submitText: 'Post'
  },
  quora: {
    composeUrl: 'https://www.quora.com/',
    supportedTypes: ['text', 'image'],
    openComposerText: 'Add question',
    captionSel: '[contenteditable="true"], textarea',
    submitText: 'Post'
  },
  medium: {
    composeUrl: 'https://medium.com/new-story',
    supportedTypes: ['text', 'image'],
    titleSel: 'h3[data-testid="editorTitleParagraph"], [data-contents="true"] h3',
    captionSel: '[role="textbox"], [contenteditable="true"]',
    submitText: 'Publish'
  },
  discord: {
    composeUrl: 'https://discord.com/channels/@me',
    supportedTypes: ['text', 'image', 'carousel', 'video'],
    fileInputSel: 'input[type="file"]',
    captionSel: '[role="textbox"][contenteditable="true"]',
    submitByEnter: true
  },
  telegram: {
    composeUrl: 'https://web.telegram.org/',
    supportedTypes: ['text', 'image', 'carousel', 'video'],
    fileInputSel: 'input[type="file"]',
    captionSel: '[contenteditable="true"]',
    submitByEnter: true
  },
  whatsapp: {
    composeUrl: 'https://web.whatsapp.com/',
    supportedTypes: ['text', 'image', 'carousel', 'video'],
    fileInputSel: 'input[type="file"]',
    captionSel: '[contenteditable="true"][data-tab]',
    submitByEnter: true
  },
  snapchat: {
    composeUrl: 'https://my.snapchat.com/',
    supportedTypes: ['image', 'video'],
    fileInputSel: 'input[type="file"]',
    captionSel: 'textarea, [contenteditable="true"]',
    submitText: 'Post'
  },
  vimeo: {
    composeUrl: 'https://vimeo.com/upload',
    supportedTypes: ['video'],
    fileInputSel: 'input[type="file"]',
    titleSel: 'input[name="name"], input[name="title"]',
    captionSel: 'textarea[name="description"], textarea',
    submitText: 'Save'
  },
  soundcloud: {
    composeUrl: 'https://soundcloud.com/upload',
    supportedTypes: ['video'],
    fileInputSel: 'input[type="file"]',
    titleSel: 'input[name="title"]',
    captionSel: 'textarea',
    submitText: 'Save'
  },
  rumble: {
    composeUrl: 'https://rumble.com/upload.php',
    supportedTypes: ['video'],
    fileInputSel: 'input[type="file"]',
    titleSel: 'input[name="title"]',
    captionSel: 'textarea[name="description"], textarea',
    submitText: 'Upload'
  },
  kick: { composeUrl: 'https://kick.com/', supportedTypes: ['text'], captionSel: '[contenteditable="true"], textarea', submitByEnter: true },
  twitch: { composeUrl: 'https://www.twitch.tv/', supportedTypes: ['text'], captionSel: '[data-a-target="chat-input"], textarea', submitByEnter: true },
  spotify: { composeUrl: 'https://podcasters.spotify.com/', supportedTypes: ['video'], fileInputSel: 'input[type="file"]', submitText: 'Publish' },
  wordpress: {
    composeUrl: 'https://wordpress.com/post',
    supportedTypes: ['text', 'image', 'carousel', 'video'],
    titleSel: '.editor-post-title__input, textarea[placeholder*="Add title" i]',
    captionSel: '[contenteditable="true"]',
    submitText: 'Publish'
  },
  github: {
    composeUrl: 'https://gist.github.com/',
    supportedTypes: ['text'],
    titleSel: 'input[name="gist[description]"]',
    captionSel: '.CodeMirror textarea, textarea',
    submitSel: 'button[type="submit"]'
  },
  gmail: {
    composeUrl: 'https://mail.google.com/mail/u/0/#inbox?compose=new',
    supportedTypes: ['text', 'image'],
    titleSel: 'input[name="subjectbox"]',
    captionSel: 'div[aria-label="Message Body"]',
    submitText: 'Send'
  },
  outlook: {
    composeUrl: 'https://outlook.live.com/mail/0/',
    supportedTypes: ['text', 'image'],
    openComposerText: 'New mail',
    titleSel: 'input[aria-label*="Add a subject" i]',
    captionSel: 'div[aria-label*="Message body" i], [contenteditable="true"]',
    submitText: 'Send'
  },
  google: { composeUrl: 'https://www.google.com/', supportedTypes: ['text'], captionSel: 'textarea[name="q"]' },
  amazon: { composeUrl: 'https://www.amazon.com/', supportedTypes: ['text', 'image'], captionSel: 'textarea' },
  ebay: { composeUrl: 'https://www.ebay.com/sl/sell', supportedTypes: ['image', 'carousel'], fileInputSel: 'input[type="file"]' },
  etsy: { composeUrl: 'https://www.etsy.com/your/shops/me/tools/listings/create', supportedTypes: ['image', 'carousel', 'video'], fileInputSel: 'input[type="file"]' },
  shopify: { composeUrl: 'https://admin.shopify.com/', supportedTypes: ['image', 'carousel', 'video'], fileInputSel: 'input[type="file"]' },
  aliexpress: { composeUrl: 'https://www.aliexpress.com/', supportedTypes: ['text'], captionSel: 'textarea' },
  paypal: { composeUrl: 'https://www.paypal.com/', supportedTypes: ['text'] },
  fiverr: { composeUrl: 'https://www.fiverr.com/', supportedTypes: ['text', 'image'], captionSel: 'textarea' },
  upwork: { composeUrl: 'https://www.upwork.com/', supportedTypes: ['text'], captionSel: 'textarea' },
  yahoo: { composeUrl: 'https://mail.yahoo.com/', supportedTypes: ['text'], openComposerText: 'Compose', captionSel: '[contenteditable="true"]', submitText: 'Send' }
};

class AutoPublisherRunner extends EventEmitter {
  constructor(store, launcher, selectorRegistry = null) {
    super();
    this.store = store;
    this.launcher = launcher;
    this.selectorRegistry = selectorRegistry;
    this.running = false;
    this.stopRequested = false;
    this.progress = {
      running: false,
      current: 0,
      total: 0,
      published: 0,
      draftReady: 0,
      failed: 0,
      message: 'Idle'
    };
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
    this._emitProgress({ message: 'Stopping auto-publish batch...' });
  }

  async _publishForProfile(profile, job) {
    const platform = (job.platformOverride && job.platformOverride !== 'auto')
      ? job.platformOverride
      : (profile.platform || 'facebook');
    const strategy = this.selectorRegistry
      ? this.selectorRegistry.getStrategy('publish', platform, PUBLISH_STRATEGIES)
      : (PUBLISH_STRATEGIES[platform] || PUBLISH_STRATEGIES.facebook);

    const launchRes = await this.launcher.launch(profile.id, { enableCdp: true });
    const cdpPort = launchRes?.cdpPort;
    if (!cdpPort) {
      await this.launcher.stop(profile.id).catch(() => {});
      throw new Error('Browser launched without CDP port');
    }

    let result = { status: 'draft_ready' };
    try {
      const targets = await cdp.waitForCdpReady(cdpPort, 12000);
      const targetId = targets[0].targetId;

      await cdp.navigate(cdpPort, targetId, { url: strategy.composeUrl, waitUntil: 'domcontentloaded' });
      await sleep(2500);

      // Check if redirected to a login gate
      const urlCheck = await cdp.evaluate(cdpPort, targetId, {
        expression: `location.href.toLowerCase()`
      }).catch(() => ({ value: '' }));
      const hrefLower = String(urlCheck.value || '');
      if (hrefLower.includes('/login') || hrefLower.includes('accounts.google')) {
        this.store.update(profile.id, { statusLabel: 'Needs Login' });
        result = { status: 'failed', reason: 'Profile is not logged in yet' };
        return result;
      }

      // Step 1: Open composer if platform requires clicking Create / New post
      if (strategy.openComposerSel || strategy.openComposerText) {
        await waitForAnySelector(cdpPort, targetId, [strategy.openComposerSel], 5000);
        await clickIfPresent(cdpPort, targetId, strategy.openComposerSel, strategy.openComposerText);
        await sleep(1000);
        if (strategy.openComposerStep2Text) {
          await clickIfPresent(cdpPort, targetId, null, strategy.openComposerStep2Text);
          await sleep(1000);
        }
      }

      // Step 2: Upload media (single image, carousel images[], or video)
      if (job.postType !== 'text' && Array.isArray(job.mediaFiles) && job.mediaFiles.length > 0) {
        const filesToSend = job.postType === 'carousel' ? job.mediaFiles : [job.mediaFiles[0]];
        const fileSel = strategy.fileInputSel || DEFAULT_FILE_SEL;
        const foundFileSel = await waitForAnySelector(cdpPort, targetId, [fileSel], 6000);
        if (!foundFileSel) {
          this.store.update(profile.id, { statusLabel: 'Upload Input Missing' });
          result = { status: 'failed', reason: 'Could not find media upload input' };
          return result;
        }
        await cdp.setInputFiles(cdpPort, targetId, { selector: foundFileSel, files: filesToSend });
        await waitForAnySelector(cdpPort, targetId, [strategy.titleSel, strategy.captionSel || DEFAULT_CAPTION_SEL], job.postType === 'video' ? 10000 : 5000);
      }

      // Step 3: Multi-step wizard Next clicks (e.g. Instagram crop -> filter -> caption)
      if (Array.isArray(strategy.nextSelectors) && !strategy.titleSel) {
        for (const nextSel of strategy.nextSelectors) {
          const clicked = await clickIfPresent(cdpPort, targetId, nextSel, strategy.nextText);
          if (!clicked) break;
          await sleep(1200);
        }
      } else if (strategy.nextText && !strategy.nextSelectors) {
        await clickIfPresent(cdpPort, targetId, null, strategy.nextText);
        await sleep(1000);
      }

      // Step 4: Fill Title (YouTube, Reddit, Pinterest, Medium, etc.)
      const expandedTitle = expandSpintax(job.title || '').trim();
      if (expandedTitle && strategy.titleSel && (await hasSelector(cdpPort, targetId, strategy.titleSel))) {
        await cdp.type(cdpPort, targetId, { selector: strategy.titleSel, text: expandedTitle, clear: true });
        await sleep(400);
      }

      // Step 5: Fill Caption / Body + Hashtags
      const expandedCaption = expandSpintax(job.caption || '').trim();
      const tagsSuffix = job.hashtags && String(job.hashtags).trim() ? `\n${String(job.hashtags).trim()}` : '';
      const fullText = `${expandedCaption}${tagsSuffix}`.trim();
      const captionSel = strategy.captionSel || DEFAULT_CAPTION_SEL;
      if (fullText && (await waitForAnySelector(cdpPort, targetId, [captionSel], 4000))) {
        await cdp.type(cdpPort, targetId, { selector: captionSel, text: fullText, clear: false });
        await sleep(500);
      }

      // YouTube / multi-step wizard Next clicks after filling title/description
      if (Array.isArray(strategy.nextSelectors) && strategy.titleSel) {
        for (const nextSel of strategy.nextSelectors) {
          const clicked = await clickIfPresent(cdpPort, targetId, nextSel, strategy.nextText);
          if (!clicked) break;
          await sleep(1000);
        }
        if (strategy.prePublishClickSel) {
          await clickIfPresent(cdpPort, targetId, strategy.prePublishClickSel);
          await sleep(500);
        }
      }

      if (job.draftOnly) {
        this.store.update(profile.id, { statusLabel: 'Draft Ready' });
        result = { status: 'draft_ready' };
        return result;
      }

      // Step 6: Submit / Publish
      let submitted = false;
      if (strategy.submitByEnter) {
        await cdp.pressKey(cdpPort, targetId, { key: 'Enter' });
        submitted = true;
      } else {
        submitted = await clickIfPresent(cdpPort, targetId, strategy.submitSel, strategy.submitText);
      }
      await sleep(3000);

      if (submitted) {
        this.store.update(profile.id, { statusLabel: 'Published' });
        result = { status: 'published' };
        return result;
      }

      this.store.update(profile.id, { statusLabel: 'Needs Review' });
      result = { status: 'draft_ready' };
      return result;
    } finally {
      const keepDraftOpen = Boolean(job.draftOnly || result.status === 'draft_ready');
      if (job.closeAfterPublish && !keepDraftOpen) {
        await this.launcher.stop(profile.id).catch(() => {});
      }
    }
  }

  async start({
    profileIds = [],
    postType = 'text',
    title = '',
    caption = '',
    hashtags = '',
    mediaFiles = [],
    platformOverride = 'auto',
    delaySeconds = 3,
    draftOnly = false,
    closeAfterPublish = true
  } = {}) {
    if (this.running) throw new Error('Auto-Publish is already running');
    const ids = Array.from(new Set(profileIds)).filter(Boolean);
    if (!ids.length) throw new Error('Select at least 1 profile to publish to');

    if (postType === 'text' && !String(caption || title).trim()) {
      throw new Error('Enter a caption or title for text posts');
    }
    if (postType !== 'text') {
      if (!Array.isArray(mediaFiles) || !mediaFiles.length) {
        throw new Error(`Select at least 1 media file for ${postType} posts`);
      }
      for (const f of mediaFiles) {
        if (!fs.existsSync(f)) throw new Error(`Media file not found: ${f}`);
      }
    }

    this.running = true;
    this.stopRequested = false;

    let published = 0;
    let draftReady = 0;
    let failed = 0;

    this._emitProgress({
      running: true,
      current: 0,
      total: ids.length,
      published: 0,
      draftReady: 0,
      failed: 0,
      message: `Starting Auto-Publish (${postType}) across ${ids.length} profiles...`
    });

    try {
      for (let i = 0; i < ids.length; i++) {
        if (this.stopRequested) break;
        const pid = ids[i];
        const prof = this.store.getById(pid);
        if (!prof) continue;

        this._emitProgress({
          current: i + 1,
          message: `[${i + 1}/${ids.length}] Publishing on ${prof.name} (${platformOverride === 'auto' ? (prof.platform || 'facebook') : platformOverride})...`
        });

        try {
          const res = await this._publishForProfile(prof, {
            postType,
            title,
            caption,
            hashtags,
            mediaFiles,
            platformOverride,
            draftOnly,
            closeAfterPublish
          });
          if (res.status === 'published') published++;
          else if (res.status === 'draft_ready') draftReady++;
          else failed++;
        } catch (err) {
          failed++;
          this.store.update(pid, { statusLabel: `Publish Err: ${err.message.slice(0, 35)}` });
          await this.launcher.stop(pid).catch(() => {});
        }

        this._emitProgress({ published, draftReady, failed });

        if (i < ids.length - 1 && !this.stopRequested && Number(delaySeconds) > 0) {
          await sleep(Math.min(Number(delaySeconds), 120) * 1000);
        }
      }

      this._emitProgress({
        running: false,
        message: this.stopRequested
          ? `Stopped. Published: ${published}, Drafts: ${draftReady}, Failed: ${failed}`
          : `Publish complete! Published: ${published}, Draft Ready: ${draftReady}, Failed: ${failed}`
      });
    } finally {
      this.running = false;
      this.stopRequested = false;
    }

    return this.progress;
  }
}

module.exports = { AutoPublisherRunner, PUBLISH_STRATEGIES, expandSpintax };
