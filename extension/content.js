// Share Redactor content script. Runs in every page and frame.
//
// Two kinds of redaction, both applied inside the page itself so any kind of share (tab,
// window or screen) carries them, and both follow content as the page scrolls or re-renders:
//  - Element rules: CSS selectors you picked, blurred or blacked out with an injected stylesheet.
//  - Text patterns: emails, API keys and so on, blacked out with the CSS Custom Highlight API,
//    which paints over text ranges without touching the page's DOM (so React and friends don't break).
//  - Smart hide: Chrome's on-device AI first works out what kind of page this is and what on it
//    is private, then reads the text and returns whole lines (a message) and words (a name) to
//    black out like the patterns above, everywhere they appear on the page.

(() => {
  if (window.__shareRedactor) return;
  window.__shareRedactor = true;

  const IS_TOP = window === window.top;
  const HOST = SR_siteKey(location);
  const HL_NAME = 'share-redactor';
  const PENDING_NAME = 'share-redactor-pending';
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
      `::highlight(${PENDING_NAME}){color:transparent !important;background-color:rgba(128,128,128,.35) !important;text-shadow:none !important}\n` +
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
    const allowed = aiAllowed();
    const shown = [...aiWords].filter(w => !allowed.has(w));
    if (shown.length) {
      const words = shown.sort((a, b) => b.length - a.length).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      // Whole words only, so a name like "Ana" doesn't black out part of "Banana".
      matchers.push({ re: new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join('|')})(?![\\p{L}\\p{N}])`, 'gu') });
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
    if (!highlight || !node.isConnected) return;
    const p = node.parentElement;
    if (!p || SKIP_TAGS.has(p.localName) || p.closest('#' + UI_ID)) return;
    const ranges = [];
    if (smartOn()) {
      aiConsider(node);
      if (aiHidesBlockOf(node)) {
        const r = new Range();
        r.selectNodeContents(node);
        ranges.push(r);
      }
    }
    if (!ranges.length && matchers.length && node.data.length >= 2) {
      for (const [start, end] of matchesIn(node.data)) {
        const r = new Range();
        r.setStart(node, start);
        r.setEnd(node, end);
        ranges.push(r);
      }
    }
    ranges.forEach(r => highlight.add(r));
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
    blockTextCache.clear();
    for (const m of muts) {
      if (m.type === 'characterData') scanText(m.target);
      else m.addedNodes.forEach(scanTree);
    }
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  document.addEventListener('input', e => { if (e.target.matches?.(INPUTS)) checkInput(e.target); }, true);
  setInterval(pruneDetached, 5000);

  function rescan() {
    blockTextCache.clear();
    compileMatchers();
    highlight?.clear();
    nodeRanges.clear();
    if (active()) scanTree(document.documentElement);
  }

  function apply() {
    mountStyle();
    style.textContent = buildCss();
    if (!smartOn()) aiReset();
    rescan();
    if (active()) aiPump();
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
    if (changes.settings || changes.sites) apply();
    // Your own instruction for this section changed, or the saved reading was cleared.
    if (changes.settings || changes.aiPlans) aiCheckPlan();
  });

  // ---------- smart hide (AI) ----------
  // Two steps, both run by the extension's background with Chrome's on-device model:
  //  1. Plan: once per section of a site (linkedin.com/messaging, linkedin.com/feed…), the AI reads
  //     a summary of the page and writes down what on it is private. Saved, so later visits skip it.
  //     Your own instruction for the section, set in the popup, replaces the AI's.
  //  2. Find: the page text goes in pieces of about 1,500 characters, on-screen text first, as
  //     numbered lines. Each line is a whole block (a paragraph, a message, a table cell), since
  //     sites split sentences into many nodes and the model needs the sentence around a name.
  //     The AI returns lines to hide whole and words to hide everywhere on the page.
  // Only the top frame does this, so embedded frames don't compete for the slow model.
  const pendingHl = highlight ? new Highlight() : null;
  if (pendingHl) { pendingHl.priority = 999; CSS.highlights.set(PENDING_NAME, pendingHl); }
  const PIECE_CHARS = 1500;
  const aiWords = new Set();
  const hiddenTexts = new Set();     // text of blocks to hide whole
  const aiSent = new Set();          // block text already sent, so it's never sent twice
  const blockOfCache = new WeakMap();
  const blockTextCache = new Map();  // cleared on every scan pass and mutation batch
  let seenData = new WeakMap();      // text node -> its text when last queued, to skip unchanged nodes
  const pendingRanges = new Map();   // text node -> its "not checked yet" cover
  let aiQueue = new Set();           // blocks waiting to be checked
  let aiBusy = false, aiTimer = 0, aiDone = 0, aiError = '';
  let aiPlan = null, aiPlanKey = '', aiPlanning = false;
  const smartOn = () => IS_TOP && active() && settings.smart;
  const aiAllowed = () => new Set(settings.aiAllow || []);

  // The part of the site this page belongs to: the host and the first two path segments, with
  // ids (anything with a digit, or long random-looking strings) replaced by *, so every message
  // thread or profile shares one plan.
  function sectionKey() {
    const segs = location.pathname.split('/').filter(Boolean).slice(0, 2)
      .map(seg => /\d/.test(seg) || seg.length > 24 ? '*' : seg.toLowerCase());
    return [HOST, ...segs].join('/');
  }

  // The nearest ancestor that isn't laid out inline, so a bold name and the sentence around it
  // end up in the same block.
  function blockOf(node) {
    let el = node.parentElement;
    if (blockOfCache.has(el)) return blockOfCache.get(el);
    const start = el;
    while (el.parentElement && el !== document.body) {
      const d = getComputedStyle(el).display;
      if (!d.startsWith('inline') && d !== 'contents') break;
      el = el.parentElement;
    }
    blockOfCache.set(start, el);
    return el;
  }

  // The block's own text nodes, in page order. Text inside a nested block belongs to that block.
  function* ownText(block) {
    const w = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const p = n.parentElement;
      if (p && !SKIP_TAGS.has(p.localName) && blockOf(n) === block) yield n;
    }
  }

  function blockText(block) {
    let t = blockTextCache.get(block);
    if (t === undefined) {
      t = [...ownText(block)].map(n => n.data).join('').replace(/\s+/g, ' ').trim();
      blockTextCache.set(block, t);
    }
    return t;
  }

  const aiHidesBlockOf = node => hiddenTexts.size > 0 && /\S/.test(node.data) && hiddenTexts.has(blockText(blockOf(node)));

  function aiConsider(node) {
    if (seenData.get(node) === node.data || !/[\p{L}\p{N}]/u.test(node.data) || !document.body?.contains(node)) return;
    seenData.set(node, node.data);
    if (aiPlan?.hideNothing && aiPlanKey === sectionKey()) return;
    const block = blockOf(node);
    if (aiSent.has(blockText(block))) return;
    if (settings.smartWait && pendingHl && !pendingRanges.has(node)) {
      const r = new Range();
      r.selectNodeContents(node);
      pendingHl.add(r);
      pendingRanges.set(node, r);
    }
    aiQueue.add(block);
    aiPump();
  }

  function unpendBlock(block) {
    for (const n of ownText(block)) {
      const r = pendingRanges.get(n);
      if (r) { pendingHl.delete(r); pendingRanges.delete(n); }
    }
  }

  // Forgets everything found on this page (but not the saved plan).
  function aiReset() {
    clearTimeout(aiTimer);
    pendingHl?.clear();
    pendingRanges.clear();
    aiQueue.clear();
    aiSent.clear();
    seenData = new WeakMap();
    aiWords.clear();
    hiddenTexts.clear();
    aiDone = 0;
    aiError = '';
  }

  // Starts over on this page: used when the plan changes or the page moves to another section.
  function aiRestart() {
    aiReset();
    rescan();
    aiPump();
  }

  const onScreen = el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
  };

  async function ask(type, payload) {
    try {
      const res = await chrome.runtime.sendMessage({ type, payload });
      if (!res || res.error) return { error: res?.error || 'No answer from the extension' };
      return res;
    } catch (err) {
      return { error: String(err?.message || err) };
    }
  }

  // ----- step 1: plan -----
  // What the AI needs to tell what kind of page this is. Kept short: the model is slow.
  function pageSummary() {
    const clean = t => (t || '').replace(/\s+/g, ' ').trim();
    const uniq = list => [...new Set(list.map(clean).filter(t => t && t.length < 60))];
    return {
      address: sectionKey(),
      title: clean(document.title).slice(0, 120),
      headings: uniq([...document.querySelectorAll('h1, h2, h3, [role=heading]')].map(h => h.textContent)).slice(0, 10),
      controls: uniq([...document.querySelectorAll('nav a, [role=tab], [role=menuitem], button, [role=button]')]
        .map(el => el.getAttribute('aria-label') || el.textContent)).slice(0, 25),
      text: (document.body?.innerText || '').split('\n').map(clean).filter(Boolean).join('\n').slice(0, 1200),
    };
  }

  async function savedPlan(key) {
    const rule = (settings.aiRules || {})[key];
    if (rule?.trim()) return { page: '', hide: rule.trim(), hideNothing: false, mine: true };
    const { aiPlans = {} } = await chrome.storage.local.get('aiPlans');
    return aiPlans[key] || null;
  }

  // Called when settings or saved plans change: if this section's plan changed, start over.
  async function aiCheckPlan() {
    if (!smartOn() || !aiPlanKey) return;
    const next = await savedPlan(aiPlanKey);
    if (JSON.stringify(next) === JSON.stringify(aiPlan)) return;
    aiPlan = next;
    aiRestart();
  }

  async function ensurePlan() {
    const key = sectionKey();
    if (aiPlan && aiPlanKey === key) return true;
    aiPlanKey = key;
    aiPlan = await savedPlan(key);
    if (aiPlan) return true;
    aiPlanning = true;
    const res = await ask('ai-plan', pageSummary());
    aiPlanning = false;
    if (res.error) { aiError = res.error; return false; }
    if (sectionKey() !== key) return false;   // the page moved on while the AI was reading it
    aiPlan = res.result;
    const { aiPlans = {} } = await chrome.storage.local.get('aiPlans');
    aiPlans[key] = aiPlan;
    await chrome.storage.local.set({ aiPlans });
    return true;
  }

  // Single-page sites (LinkedIn, Gmail…) change the address without reloading.
  setInterval(() => {
    if (smartOn() && aiPlanKey && sectionKey() !== aiPlanKey) { aiPlan = null; aiPlanKey = ''; aiRestart(); }
  }, 1000);

  // ----- step 2: find -----
  // Waits a moment so text added in one burst goes out together.
  function aiPump() {
    if (aiBusy || !aiQueue.size || !smartOn()) return;
    clearTimeout(aiTimer);
    aiTimer = setTimeout(aiNext, 300);
  }

  function retryLater(err) {
    aiError = err;
    clearTimeout(aiTimer);
    aiTimer = setTimeout(aiNext, 15000);
  }

  async function aiNext() {
    if (aiBusy || !smartOn() || !aiQueue.size) return;
    aiBusy = true;
    const planned = await ensurePlan();
    aiBusy = false;
    if (!smartOn()) return;
    if (!planned) return aiError ? retryLater(aiError) : aiPump();
    if (aiPlan.hideNothing) {   // nothing private here: uncover and stop
      aiQueue.forEach(unpendBlock);
      aiQueue.clear();
      aiError = '';
      return;
    }
    // Drop blocks that are gone or whose text was already checked.
    blockTextCache.clear();
    const ready = [];
    for (const b of aiQueue) {
      const text = b.isConnected ? blockText(b) : '';
      if (!text || aiSent.has(text)) { aiQueue.delete(b); unpendBlock(b); }
      else ready.push([b, text]);
    }
    if (!ready.length) return;
    const visible = ready.filter(([b]) => onScreen(b));
    const order = visible.concat(ready.filter(x => !visible.includes(x)));
    const piece = [];
    let len = 0;
    for (const x of order) {
      if (piece.length && len + x[1].length > PIECE_CHARS) break;
      piece.push(x);
      len += x[1].length + 1;
    }
    piece.forEach(([b, text]) => { aiQueue.delete(b); aiSent.add(text); });
    const plan = aiPlan;
    aiBusy = true;
    const res = await ask('ai-find', {
      lines: piece.map(x => x[1]),
      plan: { page: plan.page, hide: plan.hide },
      // Plain words from the custom list; /regexes/ mean nothing to the model.
      extra: (settings.keywords || '').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('/')).join(', '),
    });
    aiBusy = false;
    if (!smartOn() || plan !== aiPlan) return aiPump();   // switched off or replanned meanwhile
    if (res.error) {
      // Put the piece back and try again later, so nothing is skipped.
      piece.forEach(([b, text]) => { aiSent.delete(text); aiQueue.add(b); });
      return retryLater(res.error);
    }
    aiError = '';
    aiDone++;
    let changed = false;
    for (const i of res.result.lines || []) if (piece[i] && !hiddenTexts.has(piece[i][1])) { hiddenTexts.add(piece[i][1]); changed = true; }
    for (const w of res.result.words || []) if (!aiWords.has(w)) { aiWords.add(w); changed = true; }
    if (changed) rescan();   // hide what was found everywhere before uncovering
    piece.forEach(([b]) => unpendBlock(b));
    aiPump();
  }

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
        ai: {
          on: smartOn(), done: aiDone, waiting: aiQueue.size, busy: aiBusy, error: aiError,
          section: sectionKey(), planning: aiPlanning, plan: aiPlanKey === sectionKey() ? aiPlan : null,
          words: [...aiWords].filter(w => !aiAllowed().has(w)), lines: hiddenTexts.size,
        },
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
