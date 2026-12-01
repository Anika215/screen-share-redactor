const $ = s => document.querySelector(s);
let tab, host, settings, sites;

async function send(msg, opts) {
  try {
    return await chrome.tabs.sendMessage(tab.id, msg, opts);
  } catch {
    // The tab was open before the extension was installed: inject the content script now.
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['defaults.js', 'content.js'] });
    return chrome.tabs.sendMessage(tab.id, msg, opts);
  }
}

const saveSettings = () => chrome.storage.local.set({ settings });
const siteData = () => sites[host] || (sites[host] = { rules: [] });
const saveSites = () => chrome.storage.local.set({ sites });

function render(status) {
  $('#enabled').checked = settings.enabled;
  $('#siteOn').checked = !siteData().disabled;
  document.querySelectorAll('#style button').forEach(b => b.classList.toggle('on', b.dataset.v === settings.style));
  document.querySelectorAll('#strength button').forEach(b => b.classList.toggle('on', b.dataset.v === settings.strength));
  document.querySelectorAll('[data-p]').forEach(c => { c.checked = !!settings.patterns[c.dataset.p]; });
  if (document.activeElement !== $('#keywords')) $('#keywords').value = settings.keywords;

  const counts = new Map((status?.rules || []).map(r => [r.selector, r.count]));
  const list = $('#rules');
  list.replaceChildren();
  const rules = siteData().rules;
  $('#clearAll').hidden = !rules.length;
  $('#clearEverywhere').hidden = !ruleCount();
  if (!rules.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Nothing yet. Click "Pick elements to hide".';
    list.append(li);
  }
  rules.forEach((r, i) => {
    const li = document.createElement('li');
    const code = document.createElement('code');
    code.textContent = r.selector;
    code.title = r.selector;
    const count = document.createElement('span');
    const n = counts.get(r.selector);
    count.className = 'count' + (n === 0 ? ' zero' : '');
    count.textContent = n ?? '';
    count.title = n === 0 ? 'Not found on this page' : `${n} on this page`;
    const styleBtn = document.createElement('button');
    styleBtn.textContent = r.style === 'solid' ? 'Solid' : 'Blur';
    styleBtn.title = 'Switch between blur and solid black';
    styleBtn.onclick = () => { r.style = r.style === 'solid' ? 'blur' : 'solid'; saveSites().then(refresh); };
    const del = document.createElement('button');
    del.textContent = '×';
    del.title = 'Stop hiding this';
    del.onclick = () => { rules.splice(i, 1); saveSites().then(refresh); };
    li.append(code, count, styleBtn, del);
    list.append(li);
  });

  const st = $('#status');
  st.classList.remove('warn');
  if (!status) {
    st.textContent = "This page can't be redacted (Chrome blocks extensions on its own pages).";
    st.classList.add('warn');
    $('#pick').disabled = $('#curtain').disabled = true;
  } else if (!settings.enabled || siteData().disabled) {
    st.textContent = 'Redaction is off for this page.';
    st.classList.add('warn');
  } else {
    const els = status.rules.reduce((a, r) => a + r.count, 0);
    const parts = [`${els} element${els === 1 ? '' : 's'}`];
    if (status.textSupported) parts.push(`${status.textMatches} text match${status.textMatches === 1 ? '' : 'es'}`);
    st.textContent = `Hiding ${parts.join(' and ')} on this page.` + (status.curtain ? ' Curtain is on.' : '');
  }
  $('#curtain').textContent = status?.curtain ? 'Lift curtain' : 'Curtain';
}

async function refresh() {
  ({ settings, sites = {} } = await chrome.storage.local.get(['settings', 'sites']));
  settings = SR_mergeSettings(settings);
  let status = null;
  try { status = await send({ type: 'status' }, { frameId: 0 }); } catch {}
  render(status);
}

$('#pick').onclick = async () => { await send({ type: 'pick' }); window.close(); };
$('#curtain').onclick = async () => { await send({ type: 'curtain' }); setTimeout(refresh, 50); };
$('#enabled').onchange = e => { settings.enabled = e.target.checked; saveSettings().then(refresh); };
$('#siteOn').onchange = e => { siteData().disabled = !e.target.checked; saveSites().then(refresh); };
document.querySelectorAll('#style button').forEach(b => b.onclick = () => { settings.style = b.dataset.v; saveSettings().then(refresh); });
document.querySelectorAll('#strength button').forEach(b => b.onclick = () => { settings.strength = b.dataset.v; saveSettings().then(refresh); });
document.querySelectorAll('[data-p]').forEach(c => c.onchange = () => { settings.patterns[c.dataset.p] = c.checked; saveSettings().then(refresh); });
let kwTimer;
$('#keywords').oninput = e => {
  clearTimeout(kwTimer);
  kwTimer = setTimeout(() => { settings.keywords = e.target.value; saveSettings().then(refresh); }, 300);
};
// Clear buttons take two clicks so one stray click can't wipe the list.
function twoClick(btn, label, armedLabel, action) {
  let timer;
  const reset = () => { clearTimeout(timer); btn.classList.remove('danger'); btn.textContent = label; };
  btn.onclick = () => {
    if (!btn.classList.contains('danger')) {
      btn.classList.add('danger');
      btn.textContent = armedLabel();
      timer = setTimeout(reset, 3000);
      return;
    }
    reset();
    action();
  };
}
const ruleCount = () => Object.values(sites).reduce((n, s) => n + (s.rules?.length || 0), 0);
twoClick($('#clearAll'), 'Clear all', () => `Clear ${siteData().rules.length}?`, () => {
  siteData().rules = [];
  saveSites().then(refresh);
});
twoClick($('#clearEverywhere'), 'Clear all sites', () => `Clear ${ruleCount()} everywhere?`, () => {
  Object.values(sites).forEach(s => { s.rules = []; });
  saveSites().then(refresh);
});
// ---------- Smart hide with AI (test) ----------
const AI_TEXT = {
  unsupported: ["Needs Chrome 138 or later. Update Chrome to try it.", null],
  unavailable: ["This computer can't run Chrome's built-in AI. Open chrome://on-device-internals to see why.", null],
  downloadable: ['The AI model runs on this computer. Chrome downloads it once (a few GB, Wi-Fi needed).', 'Download AI model'],
  downloading: ['Chrome is downloading the AI model. You can close this popup; it keeps going.', null],
  available: ['Ready. Text never leaves this computer.', 'Find sensitive words'],
};
let aiPoll, aiWarm = null, aiWarmMs = null;

// Loading the model into memory is the slow part of the first request, so start it as soon
// as the popup opens instead of waiting for a click.
function aiWarmUp() {
  if (aiWarm) return aiWarm;
  const t0 = performance.now();
  $('#aiStatus').textContent = 'Loading the AI model…';
  aiWarm = SR_aiSession().then(() => {
    aiWarmMs = performance.now() - t0;
    $('#aiStatus').textContent = AI_TEXT.available[0];
  }, err => { aiWarm = null; throw err; });
  return aiWarm;
}

async function aiRefresh() {
  const status = await SR_aiStatus();
  const [text, label] = AI_TEXT[status] || AI_TEXT.unavailable;
  $('#aiStatus').textContent = text;
  $('#aiBtn').hidden = !label;
  if (label) { $('#aiBtn').textContent = label; $('#aiBtn').disabled = false; }
  $('#aiSample').hidden = status !== 'available';
  clearTimeout(aiPoll);
  if (status === 'downloading') aiPoll = setTimeout(aiRefresh, 2000);
  if (status === 'available') aiWarmUp().catch(() => {});
  return status;
}

function showFound(text, words, ms, startMs) {
  const box = $('#aiResult');
  box.replaceChildren();
  const esc = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = words.length ? text.split(new RegExp(`(${words.map(esc).join('|')})`, 'g')) : [text];
  parts.forEach((part, i) => {
    if (i % 2) { const m = document.createElement('mark'); m.textContent = part; m.title = part; box.append(m); }
    else box.append(part);
  });
  const meta = document.createElement('div');
  meta.className = 'meta';
  const sec = n => (n / 1000).toFixed(1) + ' s';
  meta.textContent = (words.length ? `Hid ${words.length}: ${words.join(', ')}` : 'Found nothing to hide') +
    ` · found in ${sec(ms)}` + (startMs ? ` (plus ${sec(startMs)} loading the model)` : '');
  box.append(meta);
  box.hidden = false;
}

$('#aiBtn').onclick = async () => {
  const btn = $('#aiBtn');
  const status = await SR_aiStatus();
  btn.disabled = true;
  try {
    if (status === 'downloadable') {
      btn.textContent = 'Starting download…';
      await SR_aiSession(p => { btn.textContent = `Downloading… ${Math.round(p * 100)}%`; });
      await aiRefresh();
    } else if (status === 'available') {
      btn.textContent = 'Looking…';
      const text = $('#aiSample').value;
      // Count model loading separately, once: it only happens the first time.
      const waited = aiWarmMs === null;
      await aiWarmUp();
      const startMs = waited ? aiWarmMs : 0;
      aiWarmMs = 0;
      const t0 = performance.now();
      const words = await SR_aiFind(text, settings.keywords.replace(/\n+/g, ', '));
      showFound(text, words, performance.now() - t0, startMs);
      btn.textContent = 'Find sensitive words';
    }
  } catch (err) {
    $('#aiStatus').textContent = 'The AI model failed: ' + (err?.message || err);
    btn.textContent = 'Try again';
  } finally {
    btn.disabled = false;
  }
};

$('#shortcuts').onclick = e => { e.preventDefault(); chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }); };

(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try { host = SR_siteKey(new URL(tab.url)); } catch { host = ''; }
  $('#host').textContent = host;
  await refresh();
  aiRefresh();
})();
