const cdp = require('../mcp/cdpClient');

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function hasSelector(cdpPort, targetId, selector) {
  if (!selector) return false;
  const res = await cdp.evaluate(cdpPort, targetId, {
    expression: `(() => {
      try {
        return Boolean(document.querySelector(${JSON.stringify(selector)}));
      } catch (_) {
        return false;
      }
    })()`
  }).catch(() => ({ value: false }));
  return Boolean(res?.value);
}

/**
 * Polls all candidate selectors in a single CDP evaluation per tick instead of opening
 * a separate WebSocket per selector, returning the first matching visible (or DOM) selector.
 */
async function waitForAnySelector(cdpPort, targetId, selectors = [], timeoutMs = 8000, pollMs = 250) {
  const list = Array.isArray(selectors) ? selectors.filter(Boolean) : [selectors].filter(Boolean);
  if (!list.length) return null;
  const deadline = Date.now() + timeoutMs;
  const listJson = JSON.stringify(list);
  const expr = `(() => {
    const sels = ${listJson};
    const isVisible = (el) => {
      if (!el) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    let fallbackDomMatch = null;
    for (const sel of sels) {
      try {
        const els = document.querySelectorAll(sel);
        for (const el of els) {
          if (isVisible(el)) return sel;
          if (!fallbackDomMatch) fallbackDomMatch = sel;
        }
      } catch (_) {}
    }
    return fallbackDomMatch;
  })()`;

  while (Date.now() < deadline) {
    try {
      const res = await cdp.evaluate(cdpPort, targetId, { expression: expr });
      if (res?.value) return res.value;
    } catch (err) {
      const msg = String(err?.message || '');
      if (/No open target|WebSocket|ECONNREFUSED|closed/i.test(msg)) {
        throw err;
      }
    }
    await sleep(pollMs);
  }
  return null;
}

async function tryFill(cdpPort, targetId, selector, value, pressEnter = false) {
  if (!value || !(await hasSelector(cdpPort, targetId, selector))) return false;
  await cdp.type(cdpPort, targetId, { selector, text: value, clear: true, pressEnter });
  return true;
}

/**
 * Clicks a target safely: when both selector and textFallback are given, requires BOTH to match
 * first before falling back to text-only and finally selector-only (for non-English UIs).
 */
async function clickIfPresent(cdpPort, targetId, selector, textFallback) {
  if (selector && textFallback) {
    try {
      await cdp.click(cdpPort, targetId, { selector, text: textFallback });
      return true;
    } catch (_) {}
    try {
      await cdp.click(cdpPort, targetId, { text: textFallback });
      return true;
    } catch (_) {}
  }
  if (selector && (await hasSelector(cdpPort, targetId, selector))) {
    try {
      await cdp.click(cdpPort, targetId, { selector });
      return true;
    } catch (_) {}
  }
  if (textFallback) {
    try {
      await cdp.click(cdpPort, targetId, { text: textFallback });
      return true;
    } catch (_) {}
  }
  return false;
}

module.exports = {
  sleep,
  hasSelector,
  waitForAnySelector,
  tryFill,
  clickIfPresent
};
