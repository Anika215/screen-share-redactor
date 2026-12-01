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
  renderAi(status);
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
// ---------- Smart hide with AI ----------
let aiAvail = 'unsupported', aiDownload = '', aiSection = '';

function renderAi(status) {
  const st = $('#aiStatus'), ai = status?.ai;
  const can = aiAvail !== 'unsupported' && aiAvail !== 'unavailable';
  $('#smartOn').checked = settings.smart && can;
  $('#smartOn').disabled = !can;
  $('#smartWait').checked = settings.smartWait;
  $('#smartWait').parentElement.hidden = !settings.smart || !can;
  let text = '', warn = false, words = [];
  if (aiAvail === 'unsupported') { text = 'Needs Chrome 138 or later.'; warn = true; }
  else if (aiAvail === 'unavailable') { text = "This computer can't run Chrome's built-in AI. chrome://on-device-internals shows why."; warn = true; }
  else if (aiDownload) text = aiDownload;
  else if (aiAvail === 'downloadable') text = settings.smart
    ? 'The AI model needs downloading. Turn the switch off and on to start it.'
    : "Turning this on downloads Chrome's AI model once (a few GB). It runs on this computer; text never leaves it.";
  else if (aiAvail === 'downloading') text = 'Chrome is downloading the AI model. Pages are checked once it finishes.';
  else if (!settings.smart) text = "Uses Chrome's built-in AI on this computer. Text never leaves it.";
  else if (!ai) text = '';
  else if (!ai.on) text = 'Not running on this page: redaction is off here.';
  else if (ai.error) { text = `Problem: ${ai.error}. Trying again shortly.`; warn = true; }
  else if (ai.planning) text = "Reading the page to work out what's private…";
  else if (ai.plan?.hideNothing) text = 'Nothing private on this page, so nothing is hidden.';
  else if (ai.busy || ai.waiting) text = `Checking this page… ${ai.done} piece${ai.done === 1 ? '' : 's'} done` + (ai.waiting ? `, ${ai.waiting} line${ai.waiting === 1 ? '' : 's'} left.` : '.');
  else if (ai.done) text = `Checked this page: hid ${plural(ai.lines, 'line')} and ${plural(ai.words.length, 'word')}.`;
  else text = 'Waiting for page text.';
  renderPlan(settings.smart && ai?.on ? ai : null);
  if (settings.smart && ai?.on) words = ai.words;
  st.textContent = text;
  st.classList.toggle('warn', warn);
  st.hidden = !text;
  $('#aiWords').hidden = !words.length;
  chips($('#aiHidden'), words, 'Always show this', w => { settings.aiAllow = [...(settings.aiAllow || []), w]; });
  const allow = settings.aiAllow || [];
  $('#aiAllowBox').hidden = !settings.smart || !allow.length;
  chips($('#aiAllow'), allow, 'Let Smart hide hide this again', w => { settings.aiAllow = allow.filter(x => x !== w); });
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function renderPlan(ai) {
  $('#aiPlanBox').hidden = !ai;
  if (!ai) return;
  aiSection = ai.section;
  const plan = ai.plan;
  $('#aiPage').textContent = plan ? (plan.mine ? 'Using your instruction' : plan.page) : (ai.planning ? 'Reading…' : '–');
  $('#aiHide').textContent = plan ? plan.hide : '';
  $('#aiReread').hidden = !plan || plan.mine;
  $('#aiRuleFor').textContent = 'For ' + ai.section;
  if (document.activeElement !== $('#aiRule')) $('#aiRule').value = (settings.aiRules || {})[ai.section] || '';
}

let ruleTimer;
$('#aiRule').oninput = e => {
  clearTimeout(ruleTimer);
  const section = aiSection, value = e.target.value.trim();
  ruleTimer = setTimeout(() => {
    const rules = { ...(settings.aiRules || {}) };
    if (value) rules[section] = value; else delete rules[section];
    settings.aiRules = rules;
    saveSettings().then(refresh);
  }, 600);
};

$('#aiReread').onclick = async () => {
  const { aiPlans = {} } = await chrome.storage.local.get('aiPlans');
  delete aiPlans[aiSection];
  await chrome.storage.local.set({ aiPlans });
  refresh();
};

function chips(box, words, title, onClick) {
  box.replaceChildren(...words.map(w => {
    const b = document.createElement('button');
    b.textContent = w;
    b.title = title;
    b.onclick = () => { onClick(w); saveSettings().then(refresh); };
    return b;
  }));
}

async function aiCheck() {
  aiAvail = await SR_aiStatus();
}

$('#smartOn').onchange = async e => {
  settings.smart = e.target.checked;
  // The download has to start from a click, so it starts here rather than in the background.
  if (settings.smart && aiAvail === 'downloadable') {
    aiDownload = 'Starting the download…';
    renderAi();
    SR_aiSession('find', p => { aiDownload = `Downloading the AI model… ${Math.round(p * 100)}%`; renderAi(); })
      .then(() => { aiDownload = ''; }, err => { aiDownload = 'Download failed: ' + (err?.message || err); })
      .then(aiCheck).then(refresh);
  }
  saveSettings().then(refresh);
};
$('#smartWait').onchange = e => { settings.smartWait = e.target.checked; saveSettings().then(refresh); };

// Keep the progress current while the popup is open.
setInterval(() => { if (settings?.smart) aiCheck().then(refresh); }, 1500);

$('#shortcuts').onclick = e => { e.preventDefault(); chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }); };

(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try { host = SR_siteKey(new URL(tab.url)); } catch { host = ''; }
  $('#host').textContent = host;
  await aiCheck();
  await refresh();
})();
