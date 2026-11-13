// Share Redactor content script. Runs in every page and frame.
//
// Two kinds of redaction, both applied inside the page itself so any kind of share (tab,
// window or screen) carries them, and both follow content as the page scrolls or re-renders:
//  - Element rules: CSS selectors you picked, blurred or blacked out with an injected stylesheet.
//  - Text patterns: emails, API keys and so on, blacked out with the CSS Custom Highlight API,
//    which paints over text ranges without touching the page's DOM (so React and friends don't break).

(() => {
  if (window.__shareRedactor) return;
  window.__shareRedactor = true;

  const IS_TOP = window === window.top;
  const HOST = SR_siteKey(location);
  const HL_NAME = 'share-redactor';
  const UI_ID = 'share-redactor-ui';
  const CURTAIN_ID = 'share-redactor-curtain';
  const MATCH_ATTR = 'data-share-redactor-match';
  const BLUR_PX = { light: 6, medium: 12, strong: 20 };
  const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'textarea']);
  const INPUTS = 'input:not([type]),input[type=text],input[type=email],input[type=search],input[type=url],input[type=tel],textarea';

  const luhn = s => {
    const d = s.replace(/\D/g, '');
    if (d.length < 13 || d.length > 19) return false;
    let sum = 0;
    for (let i = d.length - 1, alt = false; i >= 0; i--, alt = !alt) {
      let n = +d[i];
      if (alt) { n *= 2; if (n > 9) n -= 9; }
      sum += n;
    }
    return sum % 10 === 0;
  };

  const PATTERNS = {
    email: [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
    keys: [
      /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/g,                        // OpenAI, Stripe, Anthropic style
      /\bgh[pousr]_[A-Za-z0-9]{30,}/g,                                 // GitHub tokens
      /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
      /\bAKIA[0-9A-Z]{16}\b/g,                                         // AWS access key id
      /\bAIza[0-9A-Za-z_-]{35}/g,                                      // Google API key
      /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,                               // Slack
      /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
      /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@[^\s'"<>]+/gi,      // URLs with a password in them
      /[\w.-]*(?:key|token|secret|password|passwd|pwd)[\w.-]*\s*[:=]\s*["']?[^\s"',;]{6,}/gi,  // KEY=value
      /\b[A-Fa-f0-9]{32,}\b/g,                                         // long hex secrets and hashes
    ],
    cards: [{ re: /\b(?:\d[ -]?){12,18}\d\b/g, check: luhn }],
    ip: [/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g],
    phone: [/(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\b\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/g],
  };

  let settings = SR_mergeSettings(null);
  let site = { disabled: false, rules: [] };
  let matchers = [];
  const active = () => settings.enabled && !site.disabled;

  // ---------- load guard ----------
  // Keep the page invisible until the rules have loaded, so a page that loads during a share never
  // shows a frame of unredacted content. Storage normally answers within a few milliseconds.
  const guard = document.createElement('style');
  guard.textContent = 'html{visibility:hidden !important}';
  document.documentElement.appendChild(guard);
  const reveal = () => guard.remove();
  setTimeout(reveal, 500);

  // ---------- element rules ----------
  const style = document.createElement('style');
  style.id = 'share-redactor-style';
  const mountStyle = () => { if (!style.isConnected) document.documentElement.appendChild(style); };

  const validSelector = s => {
    try { document.createDocumentFragment().querySelector(s); return true; } catch { return false; }
  };

  function buildCss() {
    if (!active()) return '';
    const px = BLUR_PX[settings.strength] || BLUR_PX.medium;
    let css =
      `::highlight(${HL_NAME}){color:#000 !important;background-color:#000 !important;text-shadow:none !important;text-decoration:none !important}\n` +
      `[${MATCH_ATTR}]{color:transparent !important;-webkit-text-fill-color:transparent !important;background:#000 !important;text-shadow:none !important}\n`;
    for (const r of site.rules) {
      if (!validSelector(r.selector)) continue;
      css += r.style === 'solid'
        // brightness(0) turns everything inside black, and the black background fills the rest of the box.
        ? `${r.selector}{background:#000 !important;filter:brightness(0) !important}\n`
        : `${r.selector}{filter:blur(${px}px) !important}\n`;
    }
    return css;
  }

  // ---------- text patterns ----------
  const highlight = typeof Highlight === 'function' && CSS.highlights ? new Highlight() : null;
  if (highlight) { highlight.priority = 1000; CSS.highlights.set(HL_NAME, highlight); }
  const nodeRanges = new Map();   // Text node -> its highlighted Ranges

  function compileMatchers() {
    matchers = [];
    for (const [name, on] of Object.entries(settings.patterns)) {
      if (!on || !PATTERNS[name]) continue;
      for (const p of PATTERNS[name]) matchers.push(p instanceof RegExp ? { re: p } : p);
    }
    for (const line of (settings.keywords || '').split('\n').map(l => l.trim()).filter(Boolean)) {
      const m = line.match(/^\/(.+)\/([a-z]*)$/);
      try {
        matchers.push({ re: m ? new RegExp(m[1], m[2].includes('g') ? m[2] : m[2] + 'g')
                              : new RegExp(line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') });
      } catch { /* a bad regex in the keyword list is skipped */ }
    }
  }

  function* matchesIn(text) {
    for (const { re, check } of matchers) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) {
        if (!m[0]) { re.lastIndex++; continue; }
        if (!check || check(m[0])) yield [m.index, m.index + m[0].length];
      }
    }
  }

  function scanText(node) {
    const old = nodeRanges.get(node);
    if (old) { old.forEach(r => highlight.delete(r)); nodeRanges.delete(node); }
    if (!highlight || !matchers.length || !node.isConnected || node.data.length < 4) return;
    const p = node.parentElement;
    if (!p || SKIP_TAGS.has(p.localName) || p.closest('#' + UI_ID)) return;
    const ranges = [];
    for (const [start, end] of matchesIn(node.data)) {
      const r = new Range();
      r.setStart(node, start);
      r.setEnd(node, end);
      highlight.add(r);
      ranges.push(r);
    }
    if (ranges.length) nodeRanges.set(node, ranges);
  }

  function checkInput(el) {
    let hit = false;
    if (active() && el.value) for (const _ of matchesIn(el.value)) { hit = true; break; }
    el.toggleAttribute(MATCH_ATTR, hit);
  }

  function scanTree(root) {
    if (root.nodeType === Node.TEXT_NODE) return scanText(root);
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) scanText(n);
    if (root.matches?.(INPUTS)) checkInput(root);
    root.querySelectorAll?.(INPUTS).forEach(checkInput);
  }

  function pruneDetached() {
    for (const [node, ranges] of nodeRanges) {
      if (!node.isConnected) { ranges.forEach(r => highlight.delete(r)); nodeRanges.delete(node); }
    }
  }

  // Mutation observer callbacks run before the browser paints, so new text is covered in the same frame it appears.
  new MutationObserver(muts => {
    mountStyle();
    if (!active()) return;
    for (const m of muts) {
      if (m.type === 'characterData') scanText(m.target);
      else m.addedNodes.forEach(scanTree);
    }
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  document.addEventListener('input', e => { if (e.target.matches?.(INPUTS)) checkInput(e.target); }, true);
  setInterval(pruneDetached, 5000);

  function apply() {
    mountStyle();
    style.textContent = buildCss();
    compileMatchers();
    highlight?.clear();
    nodeRanges.clear();
    if (active()) scanTree(document.documentElement);
    else document.querySelectorAll(`[${MATCH_ATTR}]`).forEach(el => el.removeAttribute(MATCH_ATTR));
    reveal();
  }

  chrome.storage.local.get(['settings', 'sites']).then(({ settings: s, sites }) => {
    settings = SR_mergeSettings(s);
    site = sites?.[HOST] || { rules: [] };
    apply();
  }, reveal);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings) settings = SR_mergeSettings(changes.settings.newValue);
    if (changes.sites) site = changes.sites.newValue?.[HOST] || { rules: [] };
    apply();
  });

  async function updateSite(fn) {
    const { sites = {} } = await chrome.storage.local.get('sites');
    const s = sites[HOST] || { rules: [] };
    fn(s);
    sites[HOST] = s;
    await chrome.storage.local.set({ sites });
  }

  // ---------- selectors for picked elements ----------
  const stableClass = c => /^[A-Za-z][A-Za-z_-]*$/.test(c) && c.length < 40 && !/^(css|sc|jsx|emotion|svelte)-/.test(c);
  const stableId = id => /^[A-Za-z][\w-]*$/.test(id) && !/\d{3,}/.test(id) && !/^(radix|headlessui|react|mui|ember)/i.test(id);
  const signature = n => n.localName + '.' + [...n.classList].filter(stableClass).sort().join('.');

  function part(n, withIndex) {
    let s = CSS.escape(n.localName);
    const cls = [...n.classList].filter(stableClass).slice(0, 2);
    if (cls.length) s += '.' + cls.map(c => CSS.escape(c)).join('.');
    if (withIndex && n.parentElement) {
      const same = [...n.parentElement.children].filter(c => c.localName === n.localName);
      if (same.length > 1) s += `:nth-of-type(${same.indexOf(n) + 1})`;
    }
    return s;
  }

  // The nearest element (from el upward) that is one of several look-alike siblings, like a table row or a card.
  function repeatingAncestor(el) {
    for (let n = el; n && n.parentElement && n !== document.body; n = n.parentElement) {
      const sig = signature(n);
      if ([...n.parentElement.children].filter(c => signature(c) === sig).length > 1) return n;
    }
    return null;
  }

  // similar = true drops the position of the repeating ancestor, so the rule hides the same spot in
  // every row or card (for example a whole column of emails).
  function selectorFor(el, similar) {
    const rep = similar ? repeatingAncestor(el) : null;
    const parts = [];
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      if (n.id && stableId(n.id)) { parts.unshift('#' + CSS.escape(n.id)); break; }
      if (n === document.body) { parts.unshift('body'); break; }
      parts.unshift(part(n, n !== rep));
      if (!similar && document.querySelectorAll(parts.join(' > ')).length === 1) break;
    }
    return parts.join(' > ');
  }

  const ruleFor = el => site.rules.find(r => { try { return el.closest(r.selector); } catch { return false; } });

  // ---------- picker ----------
  let picking = false, cur = null, stack = [];
  let ui, box, label;

  function mountUi() {
    ui = document.createElement('div');
    ui.id = UI_ID;
    ui.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
    box = document.createElement('div');
    box.style.cssText = 'position:fixed;border:2px dashed #ff4d4f;background:rgba(255,77,79,.12);border-radius:2px;transition:all 60ms;display:none;';
    label = document.createElement('div');
    label.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);max-width:90vw;background:#111;color:#fff;font:12px/1.4 -apple-system,system-ui,sans-serif;padding:8px 12px;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    ui.append(box, label);
    document.documentElement.appendChild(ui);
  }

  function draw() {
    if (!picking) return;
    if (!cur || !cur.isConnected) { box.style.display = 'none'; label.textContent = hint(); return; }
    const r = cur.getBoundingClientRect();
    const hidden = !!ruleFor(cur);
    Object.assign(box.style, {
      display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px',
      borderColor: hidden ? '#2ecc71' : '#ff4d4f', background: hidden ? 'rgba(46,204,113,.12)' : 'rgba(255,77,79,.12)',
    });
    label.textContent = hint(hidden);
  }

  const hint = hidden => hidden
    ? 'Click to show this again  ·  Esc to finish'
    : 'Click to hide  ·  Shift-click: hide this in every row  ·  ↑ ↓ bigger / smaller  ·  Esc to finish';

  const swallow = e => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
  const ours = t => t instanceof Element && t.closest('#' + UI_ID);

  function onMove(e) {
    const t = e.target;
    if (!(t instanceof Element) || ours(t) || t === cur) return;
    cur = t; stack = [];
    draw();
  }

  function onClick(e) {
    swallow(e);
    // Act on what was clicked, unless it's inside the element the user widened to with ↑.
    const t = e.target;
    if (t instanceof Element && !ours(t) && t !== cur && !(stack.length && cur?.contains(t))) { cur = t; stack = []; }
    if (!cur) return;
    const existing = ruleFor(cur);
    if (existing) {
      updateSite(s => { s.rules = s.rules.filter(r => r.selector !== existing.selector); });
    } else {
      const selector = selectorFor(cur, e.shiftKey);
      updateSite(s => { s.rules = s.rules.filter(r => r.selector !== selector).concat({ selector, style: settings.style }); });
    }
    setTimeout(draw, 50);
  }

  function onKey(e) {
    if (e.key === 'Escape') { swallow(e); stopPick(); }
    else if (e.key === 'ArrowUp' && cur?.parentElement && cur.parentElement !== document.documentElement) {
      swallow(e); stack.push(cur); cur = cur.parentElement; draw();
    } else if (e.key === 'ArrowDown' && stack.length) { swallow(e); cur = stack.pop(); draw(); }
  }

  const blockers = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'contextmenu', 'auxclick'];

  function startPick() {
    if (picking) return;
    picking = true;
    mountUi();
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('click', onClick, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', draw, true);
    blockers.forEach(t => window.addEventListener(t, swallow, true));
    document.documentElement.style.setProperty('cursor', 'crosshair', 'important');
    draw();
  }

  function stopPick() {
    if (!picking) return;
    picking = false;
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', draw, true);
    blockers.forEach(t => window.removeEventListener(t, swallow, true));
    document.documentElement.style.removeProperty('cursor');
    ui?.remove();
    cur = null; stack = [];
  }

  // ---------- curtain ----------
  function toggleCurtain() {
    if (!IS_TOP) return;
    const existing = document.getElementById(CURTAIN_ID);
    if (existing) { existing.remove(); return; }
    const c = document.createElement('div');
    c.id = CURTAIN_ID;
    c.textContent = 'Be right back';
    c.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#000;color:#555;display:flex;align-items:center;justify-content:center;font:500 28px -apple-system,system-ui,sans-serif;';
    document.documentElement.appendChild(c);
  }

  // ---------- messages from the popup and shortcuts ----------
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === 'pick') picking ? stopPick() : startPick();
    else if (msg.type === 'curtain') toggleCurtain();
    else if (msg.type === 'status' && IS_TOP) {
      pruneDetached();
      let textMatches = 0;
      nodeRanges.forEach(r => { textMatches += r.length; });
      textMatches += document.querySelectorAll(`[${MATCH_ATTR}]`).length;
      reply({
        host: HOST,
        textSupported: !!highlight,
        textMatches,
        curtain: !!document.getElementById(CURTAIN_ID),
        rules: site.rules.map(r => {
          let count = 0;
          try { count = document.querySelectorAll(r.selector).length; } catch {}
          return { ...r, count };
        }),
      });
    }
  });
})();
