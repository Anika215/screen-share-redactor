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
$('#shortcuts').onclick = e => { e.preventDefault(); chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }); };

(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try { host = SR_siteKey(new URL(tab.url)); } catch { host = ''; }
  $('#host').textContent = host;
  await refresh();
})();
