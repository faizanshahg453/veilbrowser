const { EventEmitter } = require('events');
const https = require('https');
const { generateTotp } = require('./totp');
const { injectCookiesViaCdp, exportCookiesViaCdp } = require('./cookieManager');
const { sleep, waitForAnySelector, tryFill, clickIfPresent } = require('./automationUtils');
const cdp = require('../mcp/cdpClient');

function fetchOutlookOAuthAccessToken(refreshToken, clientId) {
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams({
      client_id: clientId,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      scope: 'https://outlook.office.com/IMAP.AccessAsUser.All offline_access'
    }).toString();

    const req = https.request('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body)
      }
    }, (res) => {
      let raw = '';
      res.on('data', d => (raw += d));
      res.on('end', () => {
        try {
          const data = JSON.parse(raw);
          if (res.statusCode >= 400 || data.error) {
            return reject(new Error(data.error_description || data.error || `HTTP ${res.statusCode}`));
          }
          resolve(data);
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(12000, () => req.destroy(new Error('OAuth2 token request timed out')));
    req.write(body);
    req.end();
  });
}

const DEFAULT_USER_SEL = 'input[type="email"], input[name="username"], input[name="email"], input[name="loginfmt"], input[name="identifier"], input[autocomplete="username"]';
const DEFAULT_PASS_SEL = 'input[type="password"], input[name="password"], input[name="pass"], input[name="passwd"], input[name="Passwd"], input[autocomplete="current-password"]';
const DEFAULT_SUBMIT_SEL = 'button[type="submit"], input[type="submit"]';
const DEFAULT_TOTP_SEL = 'input[name="approvals_code"], #approvals_code, input[name="totpPin"], input[name="otc"], input[autocomplete="one-time-code"]';

const PLATFORM_STRATEGIES = {
  facebook: {
    loginUrl: 'https://www.facebook.com/',
    flow: 'single-page',
    sessionCookies: ['c_user'],
    userSel: 'input[name="email"], #email',
    passSel: 'input[name="pass"], #pass',
    submitSel: 'button[name="login"], button[type="submit"], input[type="submit"]',
    totpSel: 'input[name="approvals_code"], #approvals_code, input[autocomplete="one-time-code"]',
    totpSubmitSel: '#checkpointSubmitButton, button[type="submit"]'
  },
  outlook: {
    loginUrl: 'https://outlook.live.com/owa/?nlp=1',
    flow: 'two-step',
    sessionCookies: ['RPSSecAuth', 'MSPAuth'],
    loggedInUrlPart: 'outlook.live.com/mail',
    userSel: 'input[type="email"], input[name="loginfmt"]',
    nextSel: '#idSIButton9, input[type="submit"], button[type="submit"]',
    passSel: 'input[type="password"], input[name="passwd"]',
    submitSel: '#idSIButton9, input[type="submit"], button[type="submit"]',
    postSubmitClickSel: '#acceptButton, #idSIButton9'
  },
  youtube: {
    loginUrl: 'https://studio.youtube.com/',
    flow: 'two-step',
    sessionCookies: ['SID', 'HSID', 'SSID'],
    loggedInUrlPart: 'youtube.com',
    userSel: 'input[type="email"], input[name="identifier"]',
    nextSel: '#identifierNext button',
    nextText: 'Next',
    passSel: 'input[type="password"], input[name="Passwd"]',
    submitSel: '#passwordNext button, button[type="submit"]',
    totpSel: 'input[name="totpPin"], input[type="tel"], input[autocomplete="one-time-code"]'
  },
  gmail: {
    loginUrl: 'https://mail.google.com/',
    flow: 'two-step',
    sessionCookies: ['SID', 'HSID', 'SSID'],
    loggedInUrlPart: 'mail.google.com/mail',
    userSel: 'input[type="email"], input[name="identifier"]',
    nextSel: '#identifierNext button',
    passSel: 'input[type="password"], input[name="Passwd"]',
    submitSel: '#passwordNext button',
    totpSel: 'input[name="totpPin"], input[type="tel"]'
  },
  google: {
    loginUrl: 'https://accounts.google.com/',
    flow: 'two-step',
    sessionCookies: ['SID', 'HSID', 'SSID'],
    loggedInUrlPart: 'myaccount.google.com',
    userSel: 'input[type="email"], input[name="identifier"]',
    nextSel: '#identifierNext button',
    passSel: 'input[type="password"], input[name="Passwd"]',
    submitSel: '#passwordNext button',
    totpSel: 'input[name="totpPin"], input[type="tel"]'
  },
  instagram: {
    loginUrl: 'https://www.instagram.com/accounts/login/',
    flow: 'single-page',
    sessionCookies: ['sessionid', 'ds_user_id'],
    userSel: 'input[name="username"]',
    passSel: 'input[name="password"]',
    submitSel: 'button[type="submit"]',
    totpSel: 'input[name="verificationCode"], input[autocomplete="one-time-code"]'
  },
  tiktok: {
    loginUrl: 'https://www.tiktok.com/login/phone-or-email/email',
    flow: 'single-page',
    sessionCookies: ['sessionid', 'sid_tt'],
    userSel: 'input[name="username"], input[type="text"]',
    passSel: 'input[type="password"]',
    submitSel: 'button[type="submit"]'
  },
  x: {
    loginUrl: 'https://x.com/i/flow/login',
    flow: 'two-step',
    sessionCookies: ['auth_token', 'ct0'],
    loggedInUrlPart: 'x.com/home',
    userSel: 'input[autocomplete="username"], input[name="text"]',
    nextSel: 'button[role="button"]',
    nextText: 'Next',
    passSel: 'input[name="password"], input[type="password"]',
    submitSel: 'button[data-testid="LoginForm_Login_Button"], button[type="submit"]'
  },
  linkedin: {
    loginUrl: 'https://www.linkedin.com/login',
    flow: 'single-page',
    sessionCookies: ['li_at'],
    loggedInUrlPart: 'linkedin.com/feed',
    userSel: '#username, input[name="session_key"]',
    passSel: '#password, input[name="session_password"]',
    submitSel: 'button[type="submit"]',
    totpSel: '#input__phone_verification_pin, input[name="pin"]'
  },
  reddit: {
    loginUrl: 'https://www.reddit.com/login/',
    flow: 'single-page',
    sessionCookies: ['reddit_session', 'token_v2'],
    userSel: 'input[name="username"], #login-username',
    passSel: 'input[name="password"], #login-password',
    submitSel: 'button[type="submit"]'
  },
  pinterest: {
    loginUrl: 'https://www.pinterest.com/login/',
    flow: 'single-page',
    sessionCookies: ['_pinterest_sess'],
    userSel: '#email, input[name="id"]',
    passSel: '#password, input[name="password"]',
    submitSel: 'button[type="submit"]'
  },
  threads: {
    loginUrl: 'https://www.threads.net/login',
    flow: 'single-page',
    sessionCookies: ['sessionid'],
    userSel: 'input[autocomplete="username"], input[type="text"]',
    passSel: 'input[type="password"]',
    submitSel: 'button[type="submit"]'
  },
  snapchat: {
    loginUrl: 'https://accounts.snapchat.com/',
    flow: 'two-step',
    sessionCookies: ['sc-a-session'],
    userSel: 'input[name="accountIdentifier"], input[type="text"]',
    passSel: 'input[type="password"]',
    submitSel: 'button[type="submit"]'
  },
  discord: {
    loginUrl: 'https://discord.com/login',
    flow: 'single-page',
    loggedInUrlPart: 'discord.com/channels',
    userSel: 'input[name="email"]',
    passSel: 'input[name="password"]',
    submitSel: 'button[type="submit"]'
  },
  twitch: {
    loginUrl: 'https://www.twitch.tv/login',
    flow: 'single-page',
    sessionCookies: ['auth-token'],
    userSel: '#login-username, input[autocomplete="username"]',
    passSel: '#password-input, input[type="password"]',
    submitSel: 'button[data-a-target="passport-login-button"], button[type="submit"]'
  },
  bluesky: {
    loginUrl: 'https://bsky.app/',
    flow: 'single-page',
    userSel: 'input[autocomplete="username"]',
    passSel: 'input[autocomplete="current-password"]',
    submitSel: 'button[type="submit"]'
  },
  quora: { loginUrl: 'https://www.quora.com/', flow: 'single-page', sessionCookies: ['m-b'] },
  tumblr: { loginUrl: 'https://www.tumblr.com/login', flow: 'two-step', sessionCookies: ['pfs'] },
  medium: { loginUrl: 'https://medium.com/m/signin', flow: 'cookie-first', sessionCookies: ['sid', 'uid'] },
  vimeo: { loginUrl: 'https://vimeo.com/log_in', flow: 'single-page', sessionCookies: ['vimeo'] },
  soundcloud: { loginUrl: 'https://soundcloud.com/signin', flow: 'two-step', sessionCookies: ['oauth_token'] },
  rumble: { loginUrl: 'https://rumble.com/login.php', flow: 'single-page', sessionCookies: ['u_s'] },
  kick: { loginUrl: 'https://kick.com/', flow: 'single-page' },
  spotify: { loginUrl: 'https://accounts.spotify.com/en/login', flow: 'single-page', sessionCookies: ['sp_dc'] },
  telegram: { loginUrl: 'https://web.telegram.org/', flow: 'cookie-first' },
  whatsapp: { loginUrl: 'https://web.whatsapp.com/', flow: 'cookie-first' },
  amazon: {
    loginUrl: 'https://www.amazon.com/ap/signin',
    flow: 'two-step',
    sessionCookies: ['session-id', 'at-main'],
    userSel: '#ap_email, input[name="email"]',
    nextSel: '#continue, input[type="submit"]',
    passSel: '#ap_password, input[name="password"]',
    submitSel: '#signInSubmit, input[type="submit"]'
  },
  ebay: {
    loginUrl: 'https://signin.ebay.com/',
    flow: 'two-step',
    sessionCookies: ['ebay'],
    userSel: '#userid, input[name="userid"]',
    nextSel: '#signin-continue-btn',
    passSel: '#pass, input[name="pass"]',
    submitSel: '#sgnBt, button[type="submit"]'
  },
  etsy: { loginUrl: 'https://www.etsy.com/signin', flow: 'single-page', sessionCookies: ['user_prefs'] },
  shopify: { loginUrl: 'https://accounts.shopify.com/login', flow: 'two-step', sessionCookies: ['_shopify_s'] },
  aliexpress: { loginUrl: 'https://login.aliexpress.com/', flow: 'single-page', sessionCookies: ['xman_t'] },
  paypal: {
    loginUrl: 'https://www.paypal.com/signin',
    flow: 'two-step',
    sessionCookies: ['x-pp-s', 'LANG'],
    userSel: '#email, input[name="login_email"]',
    nextSel: '#btnNext',
    passSel: '#password, input[name="login_password"]',
    submitSel: '#btnLogin'
  },
  fiverr: { loginUrl: 'https://www.fiverr.com/login', flow: 'single-page', sessionCookies: ['hodor_creds'] },
  upwork: {
    loginUrl: 'https://www.upwork.com/ab/account-security/login',
    flow: 'two-step',
    sessionCookies: ['oauth2_global_js_token'],
    userSel: '#login_username',
    nextSel: '#login_password_continue',
    passSel: '#login_password',
    submitSel: '#login_control_continue'
  },
  yahoo: {
    loginUrl: 'https://login.yahoo.com/',
    flow: 'two-step',
    sessionCookies: ['Y', 'T'],
    userSel: '#login-username',
    nextSel: '#login-signin',
    passSel: '#login-passwd',
    submitSel: '#login-signin'
  },
  wordpress: { loginUrl: 'https://wordpress.com/log-in', flow: 'two-step', sessionCookies: ['wordpress_logged_in'] },
  github: {
    loginUrl: 'https://github.com/login',
    flow: 'single-page',
    sessionCookies: ['user_session', 'logged_in'],
    userSel: '#login_field',
    passSel: '#password',
    submitSel: 'input[type="submit"], button[type="submit"]',
    totpSel: '#app_totp, input[name="app_otp"]'
  }
};

const PLATFORM_LOGIN_URLS = Object.fromEntries(
  Object.entries(PLATFORM_STRATEGIES).map(([k, v]) => [k, v.loginUrl])
);

class AutoLoginRunner extends EventEmitter {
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
      loggedIn: 0,
      needsVerify: 0,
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
    this._emitProgress({ message: 'Stopping auto-login batch...' });
  }

  async _evaluateSession(cdpPort, targetId, strategy) {
    const cookies = await exportCookiesViaCdp(cdpPort).catch(() => []);
    let targetHost = '';
    try {
      targetHost = new URL(strategy.loginUrl || 'https://example.com').hostname.toLowerCase();
    } catch (_) {}
    const nowSec = Date.now() / 1000;
    const cookieMatchesDomain = (cookieDomain) => {
      if (!targetHost) return true;
      const cHost = String(cookieDomain || '').trim().replace(/^\.+/, '').toLowerCase();
      if (!cHost) return false;
      if (targetHost === cHost || targetHost.endsWith('.' + cHost)) return true;
      // Google Workspace / YouTube / Gmail share auth cookies on .google.com
      if ((targetHost.endsWith('.youtube.com') || targetHost === 'youtube.com') && cHost === 'google.com') {
        return true;
      }
      return false;
    };
    const hasSessionCookie = Array.isArray(strategy.sessionCookies) &&
      strategy.sessionCookies.some(name => cookies.some(c =>
        c.name === name &&
        Boolean(c.value) &&
        (!c.expires || c.expires <= 0 || c.expires > nowSec) &&
        cookieMatchesDomain(c.domain)
      ));

    const pageCheck = await cdp.evaluate(cdpPort, targetId, {
      expression: `(() => {
        const isVisible = (sel) => {
          try {
            const els = document.querySelectorAll(sel);
            for (const el of els) {
              const st = getComputedStyle(el);
              if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
              const r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return true;
            }
          } catch (_) {}
          return false;
        };
        const href = location.href.toLowerCase();
        const text = (document.body?.innerText || '').toLowerCase();
        const hasPass = isVisible(${JSON.stringify(strategy.passSel || DEFAULT_PASS_SEL)});
        const hasUser = isVisible(${JSON.stringify(strategy.userSel || DEFAULT_USER_SEL)});
        const hasTotp = isVisible(${JSON.stringify(strategy.totpSel || DEFAULT_TOTP_SEL)});
        const isVerify =
          href.includes('checkpoint') ||
          href.includes('challenge') ||
          text.includes('confirm your identity') ||
          text.includes('enter the characters') ||
          text.includes('verify it\\'s you') ||
          text.includes('unusual activity');
        return { href, hasPass, hasUser, hasTotp, isVerify };
      })()`
    }).catch(() => ({ value: {} }));

    const info = pageCheck?.value || {};
    if (info.isVerify) return 'needs_verify';
    if (info.hasTotp) return 'needs_2fa';
    if (strategy.loggedInUrlPart && info.href?.includes(strategy.loggedInUrlPart) && !info.hasPass && !info.hasUser) {
      return 'logged_in';
    }
    if (hasSessionCookie && !info.hasPass && !info.hasUser) {
      return 'logged_in';
    }
    if (info.hasUser || info.hasPass) return 'needs_credentials';
    return hasSessionCookie ? 'logged_in' : 'unknown';
  }

  async _loginWithStrategy(cdpPort, targetId, account) {
    const plat = account.platform || 'facebook';
    const strategy = this.selectorRegistry
      ? this.selectorRegistry.getStrategy('login', plat, PLATFORM_STRATEGIES)
      : (PLATFORM_STRATEGIES[plat] || {
          loginUrl: 'https://accounts.google.com/',
          flow: 'single-page'
        });

    await cdp.navigate(cdpPort, targetId, { url: strategy.loginUrl, waitUntil: 'domcontentloaded' });
    await sleep(2000);

    if (account.cookies?.length) {
      // Ensure injected cookies are active on the target domain
      await cdp.navigate(cdpPort, targetId, { action: 'reload', waitUntil: 'domcontentloaded' });
      await sleep(1600);
    }

    let status = await this._evaluateSession(cdpPort, targetId, strategy);
    if (status === 'logged_in') return { status: 'logged_in', method: 'cookie' };
    if (status === 'needs_verify') return { status: 'needs_verify', reason: 'Checkpoint or CAPTCHA detected' };

    if (strategy.flow !== 'cookie-first' && account.username && account.password) {
      const userSel = strategy.userSel || DEFAULT_USER_SEL;
      const passSel = strategy.passSel || DEFAULT_PASS_SEL;
      const submitSel = strategy.submitSel || DEFAULT_SUBMIT_SEL;
      const totpSel = strategy.totpSel || DEFAULT_TOTP_SEL;

      if (strategy.flow === 'two-step') {
        await waitForAnySelector(cdpPort, targetId, [userSel, passSel], 6000);
        const filledUser = await tryFill(cdpPort, targetId, userSel, account.username, !strategy.nextSel);
        if (filledUser && strategy.nextSel) {
          await sleep(250);
          await clickIfPresent(cdpPort, targetId, strategy.nextSel, strategy.nextText || 'Next').catch(() => {});
        }
        if (filledUser) await waitForAnySelector(cdpPort, targetId, [passSel, totpSel], 7000);

        const filledPass = await tryFill(cdpPort, targetId, passSel, account.password, false);
        if (filledPass) {
          await sleep(250);
          const clicked = await clickIfPresent(cdpPort, targetId, submitSel, strategy.submitText).catch(() => false);
          if (!clicked) await cdp.pressKey(cdpPort, targetId, { key: 'Enter' });
          await waitForAnySelector(cdpPort, targetId, [totpSel, strategy.postSubmitClickSel], 5000);
        }
      } else {
        await waitForAnySelector(cdpPort, targetId, [userSel, passSel], 6000);
        await tryFill(cdpPort, targetId, userSel, account.username, false);
        await sleep(250);
        await tryFill(cdpPort, targetId, passSel, account.password, false);
        await sleep(250);
        const clicked = await clickIfPresent(cdpPort, targetId, submitSel, strategy.submitText).catch(() => false);
        if (!clicked) await cdp.pressKey(cdpPort, targetId, { key: 'Enter' });
        await waitForAnySelector(cdpPort, targetId, [totpSel, strategy.postSubmitClickSel], 5000);
      }

      if (strategy.postSubmitClickSel) {
        await clickIfPresent(cdpPort, targetId, strategy.postSubmitClickSel).catch(() => {});
        await sleep(1500);
      }

      status = await this._evaluateSession(cdpPort, targetId, strategy);
    }

    if (status === 'needs_2fa' && account.twoFactorSecret) {
      const totpSel = strategy.totpSel || DEFAULT_TOTP_SEL;
      let code = '';
      try {
        code = generateTotp(account.twoFactorSecret);
      } catch (err) {
        return { status: 'needs_verify', reason: `Invalid 2FA secret: ${err.message}` };
      }
      const filled2fa = await tryFill(cdpPort, targetId, totpSel, code, !strategy.totpSubmitSel);
      if (filled2fa && strategy.totpSubmitSel) {
        await sleep(400);
        await clickIfPresent(cdpPort, targetId, strategy.totpSubmitSel).catch(() => {});
      }
      await sleep(2500);
      status = await this._evaluateSession(cdpPort, targetId, strategy);
    }

    if (status === 'logged_in') return { status: 'logged_in', method: 'credentials_2fa' };
    if (status === 'needs_verify' || status === 'needs_2fa') {
      return { status: 'needs_verify', reason: 'Manual verification / 2FA required' };
    }
    return { status: 'failed', reason: `Could not confirm ${account.platform || 'account'} login` };
  }

  async _processAccount(account, profileId, { keepOpenOnVerify = true, closeAfterLogin = true } = {}) {
    const launchRes = await this.launcher.launch(profileId, { enableCdp: true });
    const cdpPort = launchRes?.cdpPort;
    if (!cdpPort) {
      await this.launcher.stop(profileId).catch(() => {});
      throw new Error('Browser launched without CDP port');
    }

    let result = null;
    try {
      const targets = await cdp.waitForCdpReady(cdpPort, 12000);
      const targetId = targets[0].targetId;

      if (Array.isArray(account.cookies) && account.cookies.length > 0) {
        await injectCookiesViaCdp(cdpPort, account.cookies);
      }

      result = await this._loginWithStrategy(cdpPort, targetId, account);

      const statusLabel =
        result.status === 'logged_in'
          ? 'Logged In'
          : result.status === 'needs_verify'
            ? 'Needs Verification'
            : 'Login Failed';

      this.store.update(profileId, { statusLabel });
      return result;
    } finally {
      const shouldKeep = Boolean(result?.status === 'needs_verify' && keepOpenOnVerify);
      if (closeAfterLogin && !shouldKeep) {
        await this.launcher.stop(profileId).catch(() => {});
      }
    }
  }

  async start({
    accounts = [],
    folder = 'Auto-Login',
    osPreset = 'random',
    proxies = [],
    keepOpenOnVerify = true,
    closeAfterLogin = true
  } = {}) {
    if (this.running) throw new Error('Auto-Login batch is already running');
    if (!Array.isArray(accounts) || !accounts.length) {
      throw new Error('Provide at least 1 valid account to run Auto-Login');
    }

    const safeAccounts = accounts.slice(0, 500);
    this.running = true;
    this.stopRequested = false;

    let loggedIn = 0;
    let needsVerify = 0;
    let failed = 0;

    this._emitProgress({
      running: true,
      current: 0,
      total: safeAccounts.length,
      loggedIn: 0,
      needsVerify: 0,
      failed: 0,
      message: `Creating ${safeAccounts.length} profiles in "${folder}"...`
    });

    try {
      for (let i = 0; i < safeAccounts.length; i++) {
        if (this.stopRequested) break;
        const acc = safeAccounts[i];
        const proxy = acc.proxy || (proxies.length ? proxies[i % proxies.length] : '');
        const label = acc.username || acc.email || `Account ${i + 1}`;
        const notesParts = [];
        if (acc.email && acc.email !== acc.username) notesParts.push(`email: ${acc.email}`);
        if (acc.oauthClientId) notesParts.push(`oauthClientId: ${acc.oauthClientId}`);
        if (acc.twoFactorSecret) notesParts.push('2FA: TOTP');

        const profile = this.store.create({
          name: `${acc.platform || 'social'} - ${label}`,
          folder,
          platform: acc.platform || '',
          osPreset,
          proxy,
          tags: ['auto-login', acc.platform || 'account'].filter(Boolean),
          notes: notesParts.join(' | '),
          startUrl: PLATFORM_LOGIN_URLS[acc.platform] || '',
          pendingCookies: acc.cookies || []
        });

        this._emitProgress({
          current: i + 1,
          message: `[${i + 1}/${safeAccounts.length}] Logging in ${label} (${acc.platform})...`
        });

        try {
          const res = await this._processAccount(acc, profile.id, { keepOpenOnVerify, closeAfterLogin });
          if (res.status === 'logged_in') loggedIn++;
          else if (res.status === 'needs_verify') needsVerify++;
          else failed++;
        } catch (err) {
          failed++;
          this.store.update(profile.id, { statusLabel: `Error: ${err.message.slice(0, 40)}` });
          await this.launcher.stop(profile.id).catch(() => {});
        }

        this._emitProgress({ loggedIn, needsVerify, failed });
        await sleep(500);
      }

      this._emitProgress({
        running: false,
        message: this.stopRequested
          ? `Stopped. Logged in: ${loggedIn}, Verify: ${needsVerify}, Failed: ${failed}`
          : `Batch complete! Logged in: ${loggedIn}, Needs Verify: ${needsVerify}, Failed: ${failed}`
      });
    } finally {
      this.running = false;
      this.stopRequested = false;
    }

    return this.progress;
  }
}

module.exports = { AutoLoginRunner, PLATFORM_STRATEGIES, PLATFORM_LOGIN_URLS, fetchOutlookOAuthAccessToken };
