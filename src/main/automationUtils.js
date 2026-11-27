const cdp = require('../mcp/cdpClient');

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function hasSelector(cdpPort, targetId, selector) {
  if (!selector) return false;
  const res = await cdp.evaluate(cdpPort, targetId, {
    expression: `Boolean(document.querySelector(${JSON.stringify(selector)}))`
  }).catch(() => ({ value: false }));
  return Boolean(res?.value);
}

async function waitForAnySelector(cdpPort, targetId, selectors = [], timeoutMs = 8000, pollMs = 250) {
  const list = Array.isArray(selectors) ? selectors.filter(Boolean) : [selectors].filter(Boolean);
  if (!list.length) return null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const sel of list) {
      if (await hasSelector(cdpPort, targetId, sel)) return sel;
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

async function clickIfPresent(cdpPort, targetId, selector, textFallback) {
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
