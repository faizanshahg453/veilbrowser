#!/usr/bin/env node
const readline = require('readline');
const { BackendClient } = require('./backendClient');
const cdp = require('./cdpClient');

const SERVER_INFO = {
  name: 'anti-detect-browser-mcp',
  version: '1.0.0'
};

const SUPPORTED_PROTOCOL_VERSION = '2024-11-05';

const TOOLS = [
  {
    name: 'list_profiles',
    description: 'List Anti-Detect Browser profiles with optional search, folder filter, and pagination. Shows running state and CDP port.',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'integer', description: 'Page number (default 1)', minimum: 1 },
        pageSize: { type: 'integer', description: 'Items per page (default 50, max 1000)', minimum: 1, maximum: 1000 },
        search: { type: 'string', description: 'Filter by profile name, folder, tags, notes, or proxy' },
        folder: { type: 'string', description: 'Filter by exact folder name' }
      }
    }
  },
  {
    name: 'get_profile',
    description: 'Get full details of a specific profile including fingerprint, proxy, notes, tags, and running CDP status.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Profile ID' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'create_profile',
    description: 'Create a new isolated Anti-Detect Browser profile with an OS/GPU fingerprint and optional proxy.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Profile display name' },
        osPreset: {
          type: 'string',
          enum: ['random', 'windows11', 'windows10', 'macos_arm', 'macos_intel', 'linux', 'android_mobile', 'android'],
          description: 'OS fingerprint preset (default: random)'
        },
        deviceId: {
          type: 'string',
          description: 'Optional hardware device model ID from get_presets (e.g. win10_i7_6th_rtx3060, mac_air_m1, linux_ubuntu_rtx3060, android_pixel9_pro)'
        },
        platform: { type: 'string', description: 'Target platform tag (e.g. tiktok, instagram, youtube, x, general)' },
        proxy: { type: 'string', description: 'Proxy string (e.g. http://user:pass@host:port or socks5://user:pass@host:port)' },
        autoMatchProxy: { type: 'boolean', description: 'Auto-align timezone/locale/geolocation to proxy IP' },
        folder: { type: 'string', description: 'Folder name' },
        tags: { type: 'array', items: { type: 'string' }, description: 'List of tags' },
        notes: { type: 'string', description: 'Profile notes' },
        startUrl: { type: 'string', description: 'Initial URL to open on launch' },
        restoreLastSession: { type: 'boolean', description: 'Automatically restore last open tabs on launch' },
        bookmarks: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, url: { type: 'string' } } }, description: 'Pre-seeded bookmark bar links' },
        badgeText: { type: 'string', description: 'Short 1-2 line Windows taskbar badge text (auto-derived from name if omitted)' },
        badgeColor: { type: 'string', description: 'Hex color for Windows taskbar badge (e.g. #059669; auto if omitted)' },
        browserEngine: { type: 'string', enum: ['chromium', 'firefox', 'camoufox'], description: 'Browser engine (default: chromium; chromium required for CDP automation)' }
      }
    }
  },
  {
    name: 'update_profile',
    description: 'Update an existing profile (name, proxy, notes, tags, folder, startUrl, osPreset, deviceId, platform, browserEngine).',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Profile ID' },
        name: { type: 'string' },
        proxy: { type: 'string' },
        folder: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        notes: { type: 'string' },
        startUrl: { type: 'string' },
        restoreLastSession: { type: 'boolean' },
        bookmarks: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, url: { type: 'string' } } } },
        badgeText: { type: 'string' },
        badgeColor: { type: 'string' },
        platform: { type: 'string' },
        browserEngine: { type: 'string', enum: ['chromium', 'firefox', 'camoufox'] },
        osPreset: { type: 'string', enum: ['random', 'windows11', 'windows10', 'macos_arm', 'macos_intel', 'linux', 'android_mobile', 'android'] },
        deviceId: { type: 'string', description: 'Hardware device model ID from get_presets' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'delete_profile',
    description: 'Stop a profile if running and move it to Trash.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Profile ID' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'launch_profile',
    description: 'Launch an Anti-Detect Browser profile with its isolated fingerprint, proxy bridge, and CDP debugging enabled so browser_* tools can control it.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Profile ID to launch' },
        skipProxyCheck: { type: 'boolean', description: 'Skip pre-launch proxy health check (default: false)' },
        ignoreLimit: { type: 'boolean', description: 'Ignore Low-RAM concurrent profile limit (default: false)' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'stop_profile',
    description: 'Close and stop a running browser profile.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Profile ID to stop' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'list_running_profiles',
    description: 'List all currently running browser profiles with their PIDs, proxy ports, and CDP ports.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'get_cookies',
    description: 'Export all cookies from a running browser profile.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'set_cookies',
    description: 'Inject cookies (JSON array or Netscape cookie text) into a running browser profile.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        cookies: {
          description: 'JSON array of cookie objects or Netscape-format cookie string',
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'object' } }
          ]
        }
      },
      required: ['profileId', 'cookies']
    }
  },
  {
    name: 'list_proxies',
    description: 'List all proxies saved in the Anti-Detect Browser proxy pool.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'check_proxy',
    description: 'Test a proxy connection and retrieve its external IP, country, timezone, and latency.',
    inputSchema: {
      type: 'object',
      properties: {
        proxy: { type: 'string', description: 'Proxy string (e.g. http://user:pass@host:port or socks5://...)' }
      },
      required: ['proxy']
    }
  },
  {
    name: 'browser_list_tabs',
    description: 'List open tabs (targetId, title, url) for a running profile.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'browser_new_tab',
    description: 'Open a new browser tab in a running profile, optionally navigating to a URL.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        url: { type: 'string', description: 'URL to open (default: about:blank)' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'browser_close_tab',
    description: 'Close a browser tab by targetId.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        targetId: { type: 'string', description: 'Tab targetId from browser_list_tabs' }
      },
      required: ['profileId', 'targetId']
    }
  },
  {
    name: 'browser_navigate',
    description: 'Navigate a tab to a URL, or perform back, forward, or reload.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        targetId: { type: 'string', description: 'Optional tab targetId (defaults to first tab)' },
        url: { type: 'string', description: 'Destination URL (required when action is goto)' },
        action: { type: 'string', enum: ['goto', 'back', 'forward', 'reload'], description: 'Navigation action (default: goto)' },
        waitUntil: { type: 'string', enum: ['load', 'domcontentloaded', 'none'], description: 'When to consider navigation complete (default: load)' },
        timeoutMs: { type: 'integer', description: 'Timeout in ms (default: 20000)' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'browser_get_page_info',
    description: 'Inspect the current page: returns URL, title, viewport, readable page text, and visible interactive elements with CSS selectors and coordinates.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        targetId: { type: 'string', description: 'Optional tab targetId' },
        includeText: { type: 'boolean', description: 'Include page innerText (default: true)' },
        includeElements: { type: 'boolean', description: 'Include interactive elements list (default: true)' },
        maxTextLength: { type: 'integer', description: 'Max text length (default: 8000)' },
        maxElements: { type: 'integer', description: 'Max interactive elements (default: 80)' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'browser_click',
    description: 'Click an element by CSS selector, visible text, or (x, y) viewport coordinates.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        targetId: { type: 'string', description: 'Optional tab targetId' },
        selector: { type: 'string', description: 'CSS selector of element to click' },
        text: { type: 'string', description: 'Visible text of clickable element (used if selector omitted)' },
        x: { type: 'number', description: 'Viewport X coordinate (used if selector and text omitted)' },
        y: { type: 'number', description: 'Viewport Y coordinate (used if selector and text omitted)' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button (default: left)' },
        clickCount: { type: 'integer', description: 'Number of clicks (1 for single, 2 for double)' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'browser_type',
    description: 'Type text into an input, textarea, or contenteditable element.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        targetId: { type: 'string', description: 'Optional tab targetId' },
        selector: { type: 'string', description: 'CSS selector of the input element (optional if already focused)' },
        text: { type: 'string', description: 'Text to type' },
        clear: { type: 'boolean', description: 'Clear existing value before typing (default: false)' },
        pressEnter: { type: 'boolean', description: 'Press Enter after typing (default: false)' }
      },
      required: ['profileId', 'text']
    }
  },
  {
    name: 'browser_press_key',
    description: 'Press a keyboard key (e.g. Enter, Tab, Escape, Backspace, ArrowDown) with optional modifiers.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        targetId: { type: 'string', description: 'Optional tab targetId' },
        key: { type: 'string', description: 'Key name (Enter, Tab, Escape, Backspace, ArrowDown, etc.)' },
        modifiers: { type: 'array', items: { type: 'string' }, description: 'Optional modifiers: Control, Shift, Alt, Meta' }
      },
      required: ['profileId', 'key']
    }
  },
  {
    name: 'browser_select_option',
    description: 'Select an option in a <select> dropdown by value or visible label.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        targetId: { type: 'string', description: 'Optional tab targetId' },
        selector: { type: 'string', description: 'CSS selector of <select> element' },
        value: { type: 'string', description: 'Option value attribute' },
        label: { type: 'string', description: 'Option visible text' }
      },
      required: ['profileId', 'selector']
    }
  },
  {
    name: 'browser_scroll',
    description: 'Scroll the page or a scrollable container.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        targetId: { type: 'string', description: 'Optional tab targetId' },
        direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'], description: 'Scroll direction (default: down)' },
        amount: { type: 'number', description: 'Pixels to scroll for up/down (default: 600)' },
        selector: { type: 'string', description: 'Optional CSS selector of scrollable container' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'browser_wait_for',
    description: 'Wait for a CSS selector to appear, text to appear on the page, or a fixed delay in milliseconds.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        targetId: { type: 'string', description: 'Optional tab targetId' },
        selector: { type: 'string', description: 'Wait until this CSS selector exists' },
        text: { type: 'string', description: 'Wait until this text appears in document.body.innerText' },
        delayMs: { type: 'integer', description: 'Fixed delay in ms (max 30000)' },
        timeoutMs: { type: 'integer', description: 'Max wait time in ms (default: 15000)' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'browser_evaluate',
    description: 'Execute JavaScript in the page context and return the JSON-serializable result.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        targetId: { type: 'string', description: 'Optional tab targetId' },
        expression: { type: 'string', description: 'JavaScript expression or IIFE to evaluate' }
      },
      required: ['profileId', 'expression']
    }
  },
  {
    name: 'browser_screenshot',
    description: 'Capture a PNG screenshot of the browser tab so the AI agent can visually inspect the page.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        targetId: { type: 'string', description: 'Optional tab targetId' },
        fullPage: { type: 'boolean', description: 'Capture full scrollable page (default: false)' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'browser_upload_files',
    description: 'Upload one or more local media files (video, image, or multiple images for carousel) into a file input element on the page.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string', description: 'Running profile ID' },
        targetId: { type: 'string', description: 'Optional tab targetId' },
        selector: { type: 'string', description: 'CSS selector of <input type="file"> (default: input[type="file"])' },
        files: { type: 'array', items: { type: 'string' }, description: 'Array of absolute local file paths to upload' }
      },
      required: ['profileId', 'files']
    }
  },
  {
    name: 'list_folders',
    description: 'List all profile folders with profile counts.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'create_folder',
    description: 'Create a new profile folder.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Folder name' } },
      required: ['name']
    }
  },
  {
    name: 'delete_folder',
    description: 'Delete a profile folder (profiles inside are moved to Ungrouped).',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Folder name to delete' } },
      required: ['name']
    }
  },
  {
    name: 'publish_post',
    description: 'Auto-publish a text, image, carousel, or video/Reel/Short post across one or more profiles (all 37 platforms supported, with {spintax|variations} and draftOnly mode).',
    inputSchema: {
      type: 'object',
      properties: {
        profileIds: { type: 'array', items: { type: 'string' }, description: 'Target profile IDs' },
        postType: { type: 'string', enum: ['text', 'image', 'carousel', 'video'], description: 'Post format' },
        title: { type: 'string', description: 'Post/video title (optional)' },
        caption: { type: 'string', description: 'Post caption/body (supports {spintax|variations})' },
        hashtags: { type: 'string', description: 'Hashtags string (optional)' },
        mediaFiles: { type: 'array', items: { type: 'string' }, description: 'Absolute paths to video/image/carousel files' },
        platformOverride: { type: 'string', description: 'Optional platform ID override (default: auto)' },
        delaySeconds: { type: 'number', description: 'Delay between profiles in seconds (default: 3)' },
        draftOnly: { type: 'boolean', description: 'Upload & fill without clicking Publish (default: false)' },
        closeAfterPublish: { type: 'boolean', description: 'Close browser after publish (default: true)' },
        background: { type: 'boolean', description: 'Start asynchronously and return immediately (use get_automation_status to poll)' }
      },
      required: ['profileIds', 'postType']
    }
  },
  {
    name: 'run_auto_dm',
    description: 'Scan engagement notifications (follow, like, comment, share, retweet) on DM-capable profiles and send personalized lead-magnet DMs with deduplication (automatically skips non-DM platforms like YouTube).',
    inputSchema: {
      type: 'object',
      properties: {
        profileIds: { type: 'array', items: { type: 'string' }, description: 'Target profile IDs' },
        triggers: { type: 'array', items: { type: 'string', enum: ['follow', 'like', 'comment', 'share', 'retweet'] } },
        commentKeywords: { type: 'string', description: 'Comma-separated keyword filter for comments (optional)' },
        messageTemplate: { type: 'string', description: 'DM template supporting {{name}} and {spintax|variations}' },
        leadMagnetUrl: { type: 'string', description: 'Lead magnet URL to append' },
        maxDmsPerProfile: { type: 'integer', description: 'Max DMs per profile (default: 15)' },
        dryRun: { type: 'boolean', description: 'Scan and match without sending DMs (default: false)' },
        background: { type: 'boolean', description: 'Start asynchronously (default: false)' }
      },
      required: ['profileIds', 'messageTemplate']
    }
  },
  {
    name: 'get_dm_history',
    description: 'Read deduplicated Auto-DM sent history.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', description: 'Max entries to return (default: 100)' } }
    }
  },
  {
    name: 'run_warmup',
    description: 'Run natural browsing & scroll warm-up across profiles to build realistic cookies.',
    inputSchema: {
      type: 'object',
      properties: {
        profileIds: { type: 'array', items: { type: 'string' }, description: 'Target profile IDs' },
        preset: { type: 'string', enum: ['general', 'tech', 'lifestyle'] },
        customUrls: { type: 'array', items: { type: 'string' } },
        pagesPerProfile: { type: 'integer', description: 'Pages per profile (default: 3)' },
        dwellSeconds: { type: 'integer', description: 'Dwell time per page in seconds (default: 6)' },
        background: { type: 'boolean', description: 'Start asynchronously (default: false)' }
      },
      required: ['profileIds']
    }
  },
  {
    name: 'run_auto_login_file',
    description: 'Import and auto-login a batch of accounts (Facebook Cookie+2FA, Outlook OAuth2, etc.) from a local .txt or .json file path without passing passwords through AI chat.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Absolute path to local .txt or .json accounts file' },
        defaultPlatform: { type: 'string', description: 'Platform ID or auto (default: auto)' },
        folder: { type: 'string', description: 'Target profile folder (default: Auto-Login)' },
        osPreset: { type: 'string', description: 'OS fingerprint preset (default: random)' },
        proxies: { type: 'array', items: { type: 'string' }, description: 'Optional proxies assigned round-robin' },
        keepOpenOnVerify: { type: 'boolean', description: 'Keep browser open if verification needed (default: true)' },
        closeAfterLogin: { type: 'boolean', description: 'Close browser after login (default: true)' },
        background: { type: 'boolean', description: 'Start asynchronously (default: false)' }
      },
      required: ['filePath']
    }
  },
  {
    name: 'get_automation_status',
    description: 'Get live progress status for Warm-Up, Auto-Login, Auto-Publish, and Auto-DM runners.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'get_presets',
    description: 'List all supported OS presets, hardware device models (CPU/GPU/RAM/screen), platforms, and timezones.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'add_proxies',
    description: 'Save one or more proxies to the Anti-Detect Browser proxy pool.',
    inputSchema: {
      type: 'object',
      properties: {
        proxies: { type: 'array', items: { type: 'string' }, description: 'Proxy strings (http://..., socks5://..., or host:port:user:pass)' }
      },
      required: ['proxies']
    }
  },
  {
    name: 'get_system_stats',
    description: 'Get live host RAM, CPU, running browser count, and WAL/index profile storage stats.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'prune_cache',
    description: 'Clean stale Chromium disk cache across inactive profiles older than maxAgeDays (default: 14).',
    inputSchema: {
      type: 'object',
      properties: {
        maxAgeDays: { type: 'number', description: 'Minimum days since last use (default: 14; 0 = all stopped profiles)' }
      }
    }
  },
  {
    name: 'list_team_locks',
    description: 'List active profile session locks and current operator identity.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'unlock_profile',
    description: 'Force-release a profile lock held by an operator or crashed session.',
    inputSchema: {
      type: 'object',
      properties: { profileId: { type: 'string', description: 'Profile ID to unlock' } },
      required: ['profileId']
    }
  },
  {
    name: 'get_team_audit',
    description: 'Read recent team audit log events (launches, stops, locks, queued jobs).',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', description: 'Max entries (default: 100)' } }
    }
  },
  {
    name: 'list_jobs',
    description: 'List queued, running, completed, and failed background automation jobs.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', description: 'Max jobs (default: 100)' } }
    }
  },
  {
    name: 'enqueue_job',
    description: 'Add a persistent background automation job (warmup, autologin, autopublish, autodm) to the job queue.',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['warmup', 'autologin', 'autopublish', 'autodm'] },
        payload: { type: 'object', description: 'Runner options payload' },
        priority: { type: 'integer', description: 'Higher runs first (default: 0)' },
        maxRetries: { type: 'integer', description: 'Retry count on failure (default: 1)' }
      },
      required: ['type']
    }
  },
  {
    name: 'cancel_job',
    description: 'Cancel a queued job by jobId.',
    inputSchema: {
      type: 'object',
      properties: { jobId: { type: 'string' } },
      required: ['jobId']
    }
  },
  {
    name: 'bulk_update_profiles',
    description: 'Bulk update multiple profiles (moveFolder, addTags, removeTags, refreshFingerprint, assignProxies from pool/list, setRestoreTabs, setBookmarks).',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'Target profile IDs' },
        action: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['moveFolder', 'addTags', 'removeTags', 'refreshFingerprint', 'assignProxies', 'setRestoreTabs', 'setBookmarks'] },
            folder: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } },
            osPreset: { type: 'string' },
            deviceId: { type: 'string' },
            mode: { type: 'string', enum: ['unused', 'list'] },
            proxies: { type: 'array', items: { type: 'string' } },
            restoreLastSession: { type: 'boolean' },
            bookmarks: { type: 'array', items: { type: 'object' } }
          },
          required: ['type']
        }
      },
      required: ['ids', 'action']
    }
  },
  {
    name: 'rotate_proxy_ip',
    description: 'Trigger mobile/rotating proxy IP change via a saved proxy pool ID or changeIpUrl.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Proxy Pool item ID' },
        changeIpUrl: { type: 'string', description: 'Optional direct IP rotation webhook URL' }
      }
    }
  },
  {
    name: 'set_profile_account',
    description: 'Store encrypted account credentials and 2FA/TOTP secret inside a profile vault.',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: { type: 'string' },
        email: { type: 'string' },
        username: { type: 'string' },
        password: { type: 'string' },
        totpSecret: { type: 'string' }
      },
      required: ['profileId']
    }
  },
  {
    name: 'get_profile_totp',
    description: 'Generate the live 6-digit 2FA/TOTP code and remaining seconds from a profile encrypted vault.',
    inputSchema: {
      type: 'object',
      properties: { profileId: { type: 'string' } },
      required: ['profileId']
    }
  },
  {
    name: 'install_recommended_browser',
    description: 'Download and install the recommended Stable Google Chrome for Testing build locally.',
    inputSchema: { type: 'object', properties: {} }
  }
];

function createMcpServer(backend = new BackendClient()) {
  const TOOL_MAP = new Map(TOOLS.map(t => [t.name, t]));
  const ALLOWED_PROFILE_CREATE_FIELDS = new Set([
    'name', 'folder', 'group', 'platform', 'browserEngine', 'osPreset', 'deviceId',
    'timezone', 'proxy', 'autoMatchProxy', 'timezonePinned', 'startUrl', 'startupPages',
    'windowTitle', 'windowMode', 'pageZoom', 'restoreLastSession', 'bookmarks',
    'badgeText', 'badgeColor', 'notes', 'tags', 'extensionIds', 'fingerprint'
  ]);
  const ALLOWED_PROFILE_PATCH_FIELDS = new Set([
    'name', 'folder', 'group', 'platform', 'statusLabel', 'osPreset', 'deviceId',
    'timezone', 'proxy', 'autoMatchProxy', 'timezonePinned', 'startUrl', 'startupPages',
    'windowTitle', 'windowMode', 'pageZoom', 'restoreLastSession', 'bookmarks',
    'badgeText', 'badgeColor', 'notes', 'tags', 'extensionIds', 'fingerprint'
  ]);

  function pickAllowedFields(obj, allowSet) {
    const out = {};
    if (!obj || typeof obj !== 'object') return out;
    for (const [k, v] of Object.entries(obj)) {
      if (allowSet.has(k)) out[k] = v;
    }
    return out;
  }

  function validateToolArgs(name, args) {
    const tool = TOOL_MAP.get(name);
    if (!tool) throw new Error(`Unknown tool: ${name}`);
    const schema = tool.inputSchema || {};
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const reqKey of required) {
      if (args[reqKey] === undefined || args[reqKey] === null || args[reqKey] === '') {
        throw new Error(`Missing required parameter "${reqKey}" for tool "${name}"`);
      }
    }
  }

  async function withCdpPort(profileId, fn) {
    const port = await backend.getCdpPort(profileId);
    try {
      return await fn(port);
    } catch (err) {
      const msg = String(err?.message || '');
      if (/(ECONNREFUSED|CDP WebSocket|CDP command timed out|No open browser tabs)/i.test(msg)) {
        if (typeof backend.invalidateCdpPort === 'function') {
          backend.invalidateCdpPort(profileId);
        }
        const freshPort = await backend.getCdpPort(profileId, true);
        if (freshPort !== port) {
          return await fn(freshPort);
        }
      }
      throw err;
    }
  }

  async function executeTool(name, args = {}) {
    validateToolArgs(name, args || {});
    switch (name) {
      case 'list_profiles':
        return backend.listProfiles(args);
      case 'get_profile':
        return backend.getProfile(args.profileId);
      case 'create_profile':
        return backend.createProfile(pickAllowedFields(args, ALLOWED_PROFILE_CREATE_FIELDS));
      case 'update_profile': {
        const { profileId, ...patch } = args;
        return backend.updateProfile(profileId, pickAllowedFields(patch, ALLOWED_PROFILE_PATCH_FIELDS));
      }
      case 'delete_profile':
        return backend.deleteProfile(args.profileId);
      case 'launch_profile': {
        const { profileId, ...opts } = args;
        return backend.launchProfile(profileId, opts);
      }
      case 'stop_profile':
        return backend.stopProfile(args.profileId);
      case 'list_running_profiles':
        return backend.listRunningProfiles();
      case 'get_cookies':
        return backend.getCookies(args.profileId);
      case 'set_cookies':
        return backend.setCookies(args.profileId, args.cookies);
      case 'list_proxies':
        return backend.listProxies();
      case 'check_proxy':
        return backend.checkProxyConnection(args.proxy);
      case 'list_folders':
        return backend.listFolders();
      case 'create_folder':
        return backend.createFolder(args.name);
      case 'delete_folder':
        return backend.deleteFolder(args.name);
      case 'publish_post':
        return backend.publishPost(args);
      case 'run_auto_dm':
        return backend.runAutoDm(args);
      case 'get_dm_history':
        return backend.getDmHistory(args.limit);
      case 'run_warmup':
        return backend.runWarmup(args);
      case 'run_auto_login_file':
        return backend.runAutoLoginFromFile(args);
      case 'get_automation_status':
        return backend.getAutomationStatus();
      case 'get_presets':
        return backend.getPresets();
      case 'add_proxies':
        return backend.addProxies(args.proxies);
      case 'get_system_stats':
        return backend.getSystemStats();
      case 'prune_cache':
        return backend.pruneCache(args.maxAgeDays);
      case 'list_team_locks':
        return backend.listTeamLocks();
      case 'unlock_profile':
        return backend.unlockProfile(args.profileId);
      case 'get_team_audit':
        return backend.getTeamAudit(args.limit);
      case 'list_jobs':
        return backend.listJobs(args.limit);
      case 'enqueue_job':
        return backend.enqueueJob(args);
      case 'cancel_job':
        return backend.cancelJob(args.jobId);
      case 'bulk_update_profiles':
        return backend.bulkUpdateProfiles(args.ids, args.action);
      case 'rotate_proxy_ip':
        return backend.rotateProxyIp(args);
      case 'set_profile_account': {
        const { profileId, ...acct } = args;
        return backend.setProfileAccount(profileId, acct);
      }
      case 'get_profile_totp':
        return backend.getProfileTotp(args.profileId);
      case 'install_recommended_browser':
        return backend.installRecommendedBrowser();

      case 'browser_list_tabs':
        return withCdpPort(args.profileId, async (port) => ({ tabs: await cdp.listTargets(port) }));
      case 'browser_new_tab':
        return withCdpPort(args.profileId, (port) => cdp.newTab(port, args.url));
      case 'browser_close_tab':
        return withCdpPort(args.profileId, (port) => cdp.closeTab(port, args.targetId));
      case 'browser_navigate':
        return withCdpPort(args.profileId, (port) => cdp.navigate(port, args.targetId, args));
      case 'browser_get_page_info':
        return withCdpPort(args.profileId, (port) => cdp.getPageInfo(port, args.targetId, args));
      case 'browser_click':
        return withCdpPort(args.profileId, (port) => cdp.click(port, args.targetId, args));
      case 'browser_type':
        return withCdpPort(args.profileId, (port) => cdp.type(port, args.targetId, args));
      case 'browser_press_key':
        return withCdpPort(args.profileId, (port) => cdp.pressKey(port, args.targetId, args));
      case 'browser_select_option':
        return withCdpPort(args.profileId, (port) => cdp.selectOption(port, args.targetId, args));
      case 'browser_scroll':
        return withCdpPort(args.profileId, (port) => cdp.scroll(port, args.targetId, args));
      case 'browser_wait_for':
        return withCdpPort(args.profileId, (port) => cdp.waitFor(port, args.targetId, args));
      case 'browser_evaluate':
        return withCdpPort(args.profileId, (port) => cdp.evaluate(port, args.targetId, args));
      case 'browser_screenshot':
        return withCdpPort(args.profileId, (port) => cdp.screenshot(port, args.targetId, args));
      case 'browser_upload_files':
        return withCdpPort(args.profileId, (port) => cdp.setInputFiles(port, args.targetId, args));
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  async function handleMessage(msg) {
    if (Array.isArray(msg)) {
      if (!msg.length) return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
      const results = (await Promise.all(msg.map((item) => handleMessage(item)))).filter(Boolean);
      return results.length ? results : null;
    }
    if (!msg || typeof msg !== 'object') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }

    const { id, method, params } = msg;
    const isNotification = id === undefined;

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return null;
    }

    if (method === 'initialize') {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: SUPPORTED_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO
        }
      };
    }

    if (method === 'ping') {
      if (isNotification) return null;
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS }
      };
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const result = await executeTool(toolName, toolArgs);
        if (isNotification) return null;
        if (toolName === 'browser_screenshot' && result && result.data) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                { type: 'image', data: result.data, mimeType: result.mimeType || 'image/png' }
              ]
            }
          };
        }
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
          }
        };
      } catch (err) {
        if (isNotification) return null;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `Error: ${err.message}` }]
          }
        };
      }
    }

    if (isNotification) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    };
  }

  function startStdio() {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', async (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
        return;
      }
      try {
        const response = await handleMessage(msg);
        if (response) {
          process.stdout.write(JSON.stringify(response) + '\n');
        }
      } catch (err) {
        if (msg && msg.id !== undefined) {
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: err?.message || 'Internal error' } }) + '\n');
        }
      }
    });

    const cleanup = async () => {
      await backend.shutdown();
      process.exit(0);
    };
    process.on('SIGINT', cleanup);
    process.on('SIGTERM', cleanup);
  }

  return { handleMessage, executeTool, startStdio, tools: TOOLS, backend };
}

if (require.main === module) {
  const server = createMcpServer();
  server.startStdio();
}

module.exports = { createMcpServer, TOOLS, SERVER_INFO };
