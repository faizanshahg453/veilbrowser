const http = require('http');

function httpRequest(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode >= 400) {
          return reject(new Error(`CDP HTTP ${res.statusCode}: ${data}`));
        }
        try {
          resolve(JSON.parse(data));
        } catch {
          resolve(data);
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => {
      req.destroy(new Error('CDP HTTP request timed out'));
    });
    req.end();
  });
}

async function listTargets(cdpPort) {
  const raw = await httpRequest(`http://127.0.0.1:${cdpPort}/json`);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    .map((t) => ({
      targetId: t.id,
      title: t.title || '',
      url: t.url || '',
      webSocketDebuggerUrl: t.webSocketDebuggerUrl
    }));
}

async function waitForCdpReady(cdpPort, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const targets = await listTargets(cdpPort);
      if (targets.length > 0) return targets;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Browser CDP on port ${cdpPort} did not become ready within ${timeoutMs}ms${lastErr ? `: ${lastErr.message}` : ''}`);
}

async function newTab(cdpPort, url = 'about:blank') {
  const encoded = encodeURIComponent(url || 'about:blank');
  // Chrome 115+ requires PUT for /json/new
  let res;
  try {
    res = await httpRequest(`http://127.0.0.1:${cdpPort}/json/new?${encoded}`, 'PUT');
  } catch {
    res = await httpRequest(`http://127.0.0.1:${cdpPort}/json/new?${encoded}`, 'GET');
  }
  return {
    targetId: res.id,
    title: res.title || '',
    url: res.url || url,
    webSocketDebuggerUrl: res.webSocketDebuggerUrl
  };
}

async function closeTab(cdpPort, targetId) {
  await httpRequest(`http://127.0.0.1:${cdpPort}/json/close/${encodeURIComponent(targetId)}`, 'GET');
  return { closed: true, targetId };
}

async function resolveTarget(cdpPort, targetId) {
  const targets = await listTargets(cdpPort);
  if (!targets.length) throw new Error(`No open browser tabs found on CDP port ${cdpPort}`);
  if (targetId) {
    const match = targets.find((t) => t.targetId === targetId);
    if (!match) throw new Error(`Tab not found: ${targetId}`);
    return match;
  }
  return targets[0];
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();
  }

  async connect(timeoutMs = 5000) {
    if (typeof WebSocket === 'undefined') {
      throw new Error('Global WebSocket is unavailable in this Node.js runtime');
    }
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      let connected = false;
      const timer = setTimeout(() => {
        try { ws.close(); } catch (_) {}
        if (!connected) reject(new Error('CDP WebSocket connection timed out'));
      }, timeoutMs);

      ws.onopen = () => {
        connected = true;
        clearTimeout(timer);
        resolve(this);
      };

      ws.onerror = () => {
        clearTimeout(timer);
        if (!connected) {
          reject(new Error(`CDP WebSocket error connecting to ${this.wsUrl}`));
        } else {
          for (const [, { reject: rej, timer: t }] of this.pending) {
            clearTimeout(t);
            rej(new Error('CDP WebSocket error during session'));
          }
          this.pending.clear();
        }
      };

      ws.onmessage = (ev) => {
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej, timer: t } = this.pending.get(msg.id);
          clearTimeout(t);
          this.pending.delete(msg.id);
          if (msg.error) {
            rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            res(msg.result || {});
          }
        } else if (msg.method && this.eventHandlers.has(msg.method)) {
          for (const fn of this.eventHandlers.get(msg.method)) {
            try { fn(msg.params || {}); } catch (_) {}
          }
        }
      };

      ws.onclose = () => {
        clearTimeout(timer);
        this.ws = null;
        for (const [, { reject: rej, timer: t }] of this.pending) {
          clearTimeout(t);
          rej(new Error('CDP WebSocket closed'));
        }
        this.pending.clear();
      };
    });
  }

  send(method, params = {}, timeoutMs = 15000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP WebSocket is not open'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, handler) {
    if (!this.eventHandlers.has(method)) this.eventHandlers.set(method, new Set());
    this.eventHandlers.get(method).add(handler);
    return () => this.eventHandlers.get(method)?.delete(handler);
  }

  close() {
    for (const [, { reject: rej, timer: t }] of this.pending) {
      clearTimeout(t);
      rej(new Error('CDP session closed'));
    }
    this.pending.clear();
    this.eventHandlers.clear();
    if (this.ws) {
      try { this.ws.close(); } catch (_) {}
      this.ws = null;
    }
  }
}

async function withSession(cdpPort, targetId, fn) {
  const target = await resolveTarget(cdpPort, targetId);
  const session = new CdpSession(target.webSocketDebuggerUrl);
  await session.connect();
  try {
    return await fn(session, target);
  } finally {
    session.close();
  }
}

async function evalInPage(session, expression) {
  const res = await session.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  });
  if (res.exceptionDetails) {
    const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Script evaluation error';
    throw new Error(desc);
  }
  return res.result ? res.result.value : undefined;
}

async function navigate(cdpPort, targetId, { url, action = 'goto', waitUntil = 'load', timeoutMs = 20000 } = {}) {
  return withSession(cdpPort, targetId, async (session, target) => {
    await session.send('Page.enable');

    let willNavigate = true;
    if (action === 'back') {
      const hist = await session.send('Page.getNavigationHistory');
      if (hist.currentIndex <= 0) willNavigate = false;
    } else if (action === 'forward') {
      const hist = await session.send('Page.getNavigationHistory');
      if (hist.currentIndex >= hist.entries.length - 1) willNavigate = false;
    }

    const waitEvent = waitUntil === 'domcontentloaded' ? 'Page.domContentEventFired' : 'Page.loadEventFired';
    let loadTimer = null;
    let off = null;
    const loadedPromise = (!willNavigate || waitUntil === 'none')
      ? Promise.resolve()
      : new Promise((resolve) => {
          const finish = () => {
            if (loadTimer) { clearTimeout(loadTimer); loadTimer = null; }
            if (off) { off(); off = null; }
            resolve();
          };
          off = session.on(waitEvent, finish);
          loadTimer = setTimeout(finish, timeoutMs);
        });

    try {
      if (action === 'reload') {
        await session.send('Page.reload', {});
      } else if (action === 'back' && willNavigate) {
        const hist = await session.send('Page.getNavigationHistory');
        if (hist.currentIndex > 0) {
          await session.send('Page.navigateToHistoryEntry', { entryId: hist.entries[hist.currentIndex - 1].id });
        }
      } else if (action === 'forward' && willNavigate) {
        const hist = await session.send('Page.getNavigationHistory');
        if (hist.currentIndex < hist.entries.length - 1) {
          await session.send('Page.navigateToHistoryEntry', { entryId: hist.entries[hist.currentIndex + 1].id });
        }
      } else if (action !== 'back' && action !== 'forward') {
        if (!url) throw new Error('url is required for navigate');
        const navRes = await session.send('Page.navigate', { url });
        if (navRes.errorText) {
          throw new Error(`Navigation failed: ${navRes.errorText}`);
        }
      }

      await loadedPromise;
    } finally {
      if (loadTimer) clearTimeout(loadTimer);
      if (off) off();
    }

    const info = await evalInPage(session, `({ url: location.href, title: document.title })`);
    return { targetId: target.targetId, ...info };
  });
}

async function getPageInfo(cdpPort, targetId, { includeText = true, includeElements = true, maxTextLength = 8000, maxElements = 80 } = {}) {
  return withSession(cdpPort, targetId, async (session, target) => {
    const script = `(() => {
      const includeText = ${Boolean(includeText)};
      const includeElements = ${Boolean(includeElements)};
      const maxTextLength = ${Number(maxTextLength) || 8000};
      const maxElements = ${Number(maxElements) || 80};

      function buildSelector(el) {
        if (el.id) return '#' + CSS.escape(el.id);
        const testId = el.getAttribute('data-testid') || el.getAttribute('data-test-id');
        if (testId) return '[data-testid="' + CSS.escape(testId) + '"]';
        const name = el.getAttribute('name');
        if (name && document.querySelectorAll('[name="' + CSS.escape(name) + '"]').length === 1) {
          return el.tagName.toLowerCase() + '[name="' + CSS.escape(name) + '"]';
        }
        const parts = [];
        let cur = el;
        while (cur && cur.nodeType === 1 && parts.length < 5) {
          let part = cur.tagName.toLowerCase();
          if (cur.id) {
            parts.unshift('#' + CSS.escape(cur.id));
            break;
          }
          const parent = cur.parentElement;
          if (parent) {
            const siblings = Array.from(parent.children).filter(c => c.tagName === cur.tagName);
            if (siblings.length > 1) {
              part += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
            }
          }
          parts.unshift(part);
          cur = parent;
        }
        return parts.join(' > ');
      }

      const out = {
        url: location.href,
        title: document.title,
        viewport: { width: window.innerWidth, height: window.innerHeight, scrollY: window.scrollY, scrollHeight: document.documentElement.scrollHeight }
      };

      if (includeText) {
        const rawText = (document.body && document.body.innerText) ? document.body.innerText.trim() : '';
        out.text = rawText.length > maxTextLength ? rawText.slice(0, maxTextLength) + '\\n...[truncated]' : rawText;
      }

      if (includeElements) {
        const nodes = document.querySelectorAll('a, button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [contenteditable="true"]');
        const elements = [];
        for (const el of nodes) {
          if (elements.length >= maxElements) break;
          const rect = el.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) continue;
          const style = window.getComputedStyle(el);
          if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') continue;
          const item = {
            selector: buildSelector(el),
            tag: el.tagName.toLowerCase(),
            rect: { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), w: Math.round(rect.width), h: Math.round(rect.height) }
          };
          if (el.type) item.type = el.type;
          const role = el.getAttribute('role');
          if (role) item.role = role;
          const aria = el.getAttribute('aria-label');
          if (aria) item.ariaLabel = aria;
          const text = (el.innerText || el.value || '').trim().replace(/\\s+/g, ' ').slice(0, 100);
          if (text) item.text = text;
          if (el.placeholder) item.placeholder = el.placeholder;
          if (el.name) item.name = el.name;
          if (el.href) item.href = el.href;
          if (el.disabled) item.disabled = true;
          elements.push(item);
        }
        out.elements = elements;
      }
      return out;
    })()`;
    const data = await evalInPage(session, script);
    return { targetId: target.targetId, ...data };
  });
}

async function click(cdpPort, targetId, { selector, text, x, y, button = 'left', clickCount = 1 } = {}) {
  return withSession(cdpPort, targetId, async (session) => {
    let clickX = x;
    let clickY = y;

    if (selector || text) {
      const coords = await evalInPage(session, `(() => {
        const selector = ${JSON.stringify(selector || '')};
        const text = ${JSON.stringify(text || '')};
        let el = null;
        if (selector && text) {
          const lower = text.toLowerCase();
          const candidates = Array.from(document.querySelectorAll(selector)).filter((c) => {
            const r = c.getBoundingClientRect();
            return r.width >= 2 && r.height >= 2;
          });
          el = candidates.find(c => (c.innerText || c.value || c.getAttribute('aria-label') || '').trim().toLowerCase() === lower)
            || candidates.find(c => (c.innerText || c.value || c.getAttribute('aria-label') || '').trim().toLowerCase().includes(lower));
        } else if (selector) {
          el = document.querySelector(selector);
        } else if (text) {
          const lower = text.toLowerCase();
          const interactive = Array.from(document.querySelectorAll('a, button, input[type="submit"], input[type="button"], [role="button"], [role="link"]'));
          const fallback = Array.from(document.querySelectorAll('label, span, div'));
          const visible = (arr) => arr.filter((c) => {
            const r = c.getBoundingClientRect();
            return r.width >= 2 && r.height >= 2;
          });
          const getLabel = (c) => (c.innerText || c.value || c.getAttribute('aria-label') || '').trim().toLowerCase();
          const intVis = visible(interactive);
          const fbVis = visible(fallback).sort((a, b) => {
            const ra = a.getBoundingClientRect();
            const rb = b.getBoundingClientRect();
            return (ra.width * ra.height) - (rb.width * rb.height);
          });
          el = intVis.find(c => getLabel(c) === lower)
            || intVis.find(c => getLabel(c).includes(lower))
            || fbVis.find(c => getLabel(c) === lower)
            || fbVis.find(c => getLabel(c).includes(lower));
        }
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        const rect = el.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, tag: el.tagName.toLowerCase() };
      })()`);

      if (!coords) {
        throw new Error(`Element not found for click (${selector ? `selector: ${selector}` : `text: ${text}`})`);
      }
      clickX = coords.x;
      clickY = coords.y;
    }

    if (typeof clickX !== 'number' || typeof clickY !== 'number') {
      throw new Error('Provide selector, text, or numeric x and y coordinates to click');
    }

    await session.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: clickX, y: clickY });
    const totalClicks = Math.max(1, Number(clickCount) || 1);
    for (let n = 1; n <= totalClicks; n++) {
      await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: clickX, y: clickY, button, clickCount: n });
      await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: clickX, y: clickY, button, clickCount: n });
    }
    return { clicked: true, x: Math.round(clickX), y: Math.round(clickY) };
  });
}

const KEY_DEFINITIONS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }
};

async function dispatchKey(session, keyName, modifiers = []) {
  const modMask = modifiers.reduce((acc, m) => {
    const k = String(m).toLowerCase();
    if (k === 'alt') return acc | 1;
    if (k === 'control' || k === 'ctrl') return acc | 2;
    if (k === 'meta' || k === 'cmd' || k === 'command') return acc | 4;
    if (k === 'shift') return acc | 8;
    return acc;
  }, 0);

  const codeForChar = (ch) => (/^[0-9]$/.test(ch) ? `Digit${ch}` : `Key${ch.toUpperCase()}`);
  const def = KEY_DEFINITIONS[keyName] || {
    key: keyName,
    code: keyName.length === 1 ? codeForChar(keyName) : keyName,
    windowsVirtualKeyCode: keyName.length === 1 ? keyName.toUpperCase().charCodeAt(0) : 0
  };

  await session.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.windowsVirtualKeyCode,
    modifiers: modMask
  });
  await session.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.windowsVirtualKeyCode,
    modifiers: modMask
  });
}

async function type(cdpPort, targetId, { selector, text, clear = false, pressEnter = false } = {}) {
  if (typeof text !== 'string') throw new Error('text must be a string');
  return withSession(cdpPort, targetId, async (session) => {
    if (selector) {
      const ok = await evalInPage(session, `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        el.focus();
        if (${Boolean(clear)}) {
          if ('value' in el) {
            const proto = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
            if (proto && proto.set) proto.set.call(el, '');
            else el.value = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
          } else if (el.isContentEditable) {
            el.textContent = '';
          }
        }
        return true;
      })()`);
      if (!ok) throw new Error(`Element not found for type: ${selector}`);
    }

    if (text.length > 0) {
      await session.send('Input.insertText', { text });
    }
    if (pressEnter) {
      await dispatchKey(session, 'Enter');
    }
    return { typed: true, length: text.length, selector: selector || null };
  });
}

async function pressKey(cdpPort, targetId, { key, modifiers = [] } = {}) {
  if (!key) throw new Error('key is required');
  return withSession(cdpPort, targetId, async (session) => {
    await dispatchKey(session, key, modifiers);
    return { pressed: true, key, modifiers };
  });
}

async function selectOption(cdpPort, targetId, { selector, value, label } = {}) {
  if (!selector) throw new Error('selector is required');
  return withSession(cdpPort, targetId, async (session) => {
    const res = await evalInPage(session, `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.tagName.toLowerCase() !== 'select') return { ok: false, error: 'Select element not found' };
      const targetVal = ${JSON.stringify(value ?? null)};
      const targetLabel = ${JSON.stringify(label ?? null)};
      let matched = null;
      for (const opt of el.options) {
        if ((targetVal !== null && opt.value === String(targetVal)) ||
            (targetLabel !== null && opt.text.trim() === String(targetLabel))) {
          matched = opt;
          break;
        }
      }
      if (!matched) return { ok: false, error: 'Matching option not found' };
      el.value = matched.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, value: matched.value, label: matched.text.trim() };
    })()`);
    if (!res?.ok) throw new Error(res?.error || 'Failed to select option');
    return res;
  });
}

async function scroll(cdpPort, targetId, { direction = 'down', amount = 600, selector } = {}) {
  const scrollAmount = Number.isFinite(Number(amount)) ? Number(amount) : 600;
  return withSession(cdpPort, targetId, async (session) => {
    const pos = await evalInPage(session, `(() => {
      const hasSel = ${Boolean(selector)};
      const el = hasSel ? document.querySelector(${JSON.stringify(selector || '')}) : null;
      if (hasSel && !el) return { missing: true };
      const dy = ${scrollAmount};
      const dir = ${JSON.stringify(direction)};
      if (el) {
        if (dir === 'top') el.scrollTop = 0;
        else if (dir === 'bottom') el.scrollTop = el.scrollHeight;
        else if (dir === 'up') el.scrollTop -= dy;
        else el.scrollTop += dy;
        return { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight };
      }
      if (dir === 'top') window.scrollTo(0, 0);
      else if (dir === 'bottom') window.scrollTo(0, document.documentElement.scrollHeight);
      else if (dir === 'up') window.scrollBy(0, -dy);
      else window.scrollBy(0, dy);
      return { scrollY: window.scrollY, scrollHeight: document.documentElement.scrollHeight };
    })()`);
    if (pos?.missing) throw new Error(`Element not found for scroll: ${selector}`);
    return pos;
  });
}

async function waitFor(cdpPort, targetId, { selector, text, delayMs, timeoutMs = 15000 } = {}) {
  if (typeof delayMs === 'number' && delayMs > 0 && !selector && !text) {
    const actual = Math.min(delayMs, 30000);
    await new Promise((r) => setTimeout(r, actual));
    return { waitedMs: actual };
  }
  const deadline = Date.now() + timeoutMs;
  return withSession(cdpPort, targetId, async (session) => {
    while (Date.now() < deadline) {
      try {
        const found = await evalInPage(session, `(() => {
          const sel = ${JSON.stringify(selector || '')};
          const txt = ${JSON.stringify(text || '')};
          if (sel && !document.querySelector(sel)) return false;
          if (txt && !(document.body?.innerText || '').includes(txt)) return false;
          return true;
        })()`);
        if (found) return { found: true, selector: selector || null, text: text || null };
      } catch (err) {
        const msg = String(err?.message || '');
        if (!/Execution context|Cannot find context|Inspected target/i.test(msg)) {
          throw err;
        }
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`Timed out waiting for ${selector || text || 'condition'} after ${timeoutMs}ms`);
  });
}

async function evaluate(cdpPort, targetId, { expression } = {}) {
  if (!expression) throw new Error('expression is required');
  return withSession(cdpPort, targetId, async (session) => {
    const value = await evalInPage(session, expression);
    return { value };
  });
}

async function screenshot(cdpPort, targetId, { fullPage = false } = {}) {
  return withSession(cdpPort, targetId, async (session) => {
    await session.send('Page.enable');
    const params = { format: 'png' };
    if (fullPage) {
      const metrics = await session.send('Page.getLayoutMetrics');
      const contentSize = metrics.cssContentSize || metrics.contentSize;
      if (contentSize) {
        params.clip = {
          x: 0,
          y: 0,
          width: contentSize.width,
          height: contentSize.height,
          scale: 1
        };
        params.captureBeyondViewport = true;
      }
    }
    const res = await session.send('Page.captureScreenshot', params, 20000);
    return { mimeType: 'image/png', data: res.data };
  });
}

async function setInputFiles(cdpPort, targetId, { selector = 'input[type="file"]', files = [] } = {}) {
  if (!Array.isArray(files) || !files.length) {
    throw new Error('files must be a non-empty array of file paths');
  }
  return withSession(cdpPort, targetId, async (session) => {
    await session.send('DOM.enable');
    const doc = await session.send('DOM.getDocument', { depth: -1, pierce: true });
    const rootId = doc.root?.nodeId;
    if (!rootId) throw new Error('Could not acquire DOM root node');

    const selectors = String(selector)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    let targetNodeId = 0;
    for (const sel of selectors) {
      const q = await session.send('DOM.querySelector', { nodeId: rootId, selector: sel }).catch(() => ({}));
      if (q && q.nodeId) {
        targetNodeId = q.nodeId;
        break;
      }
    }
    if (!targetNodeId) {
      throw new Error(`File input not found for selector: ${selector}`);
    }

    await session.send('DOM.setFileInputFiles', {
      nodeId: targetNodeId,
      files: files.map(String)
    });

    // Trigger change/input events directly on the exact matched targetNodeId
    try {
      const resolved = await session.send('DOM.resolveNode', { nodeId: targetNodeId });
      if (resolved?.object?.objectId) {
        await session.send('Runtime.callFunctionOn', {
          objectId: resolved.object.objectId,
          functionDeclaration: `function() {
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.dispatchEvent(new Event('change', { bubbles: true }));
          }`
        });
      }
    } catch (_) {}

    return { uploaded: true, count: files.length, files };
  });
}

module.exports = {
  listTargets,
  waitForCdpReady,
  newTab,
  closeTab,
  navigate,
  getPageInfo,
  click,
  type,
  pressKey,
  selectOption,
  scroll,
  waitFor,
  evaluate,
  screenshot,
  setInputFiles
};
