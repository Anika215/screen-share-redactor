// Keyboard shortcuts. Tabs opened before the extension was installed don't have the content
// script yet, so inject it on first use.

async function send(tabId, msg) {
  try {
    await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['defaults.js', 'content.js'] });
    await chrome.tabs.sendMessage(tabId, msg);
  }
}

chrome.commands.onCommand.addListener(async command => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  const type = command === 'toggle-picker' ? 'pick' : 'curtain';
  send(tab.id, { type }).catch(() => {});   // chrome:// pages and the Web Store can't be scripted
});

// ---------- Smart hide ----------
// Pages send two kinds of request: 'ai-plan' (what is private on this page?) and 'ai-find'
// (which lines and words of this text are private?). They run one at a time, since the model
// is slow and they would only compete, and answers are kept for the rest of the browser session
// so the same request is never asked twice.
importScripts('ai.js');

const AI_HERE = typeof LanguageModel !== 'undefined';   // some Chrome versions only offer it in pages
let aiChain = Promise.resolve();

// A short hash, so cache keys don't hold the page text itself.
function hash(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}

async function viaOffscreen(type, payload) {
  if (!(await chrome.offscreen.hasDocument())) {
    try {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['DOM_PARSER'],
        justification: "Runs Chrome's on-device language model to find private data in page text.",
      });
    } catch (err) {
      if (!/single offscreen/i.test(String(err))) throw err;   // another request just made it
    }
  }
  const res = await chrome.runtime.sendMessage({ target: 'offscreen', type, payload });
  if (!res || res.error) throw new Error(res?.error || 'No answer from the AI page');
  return res.result;
}

async function aiRun(type, payload) {
  const key = `${type}${SR_AI_VERSION}:` + hash(JSON.stringify(payload));
  const cached = (await chrome.storage.session.get(key))[key];
  if (cached) return cached;
  const result = AI_HERE ? await SR_aiRun(type, payload) : await viaOffscreen(type, payload);
  await chrome.storage.session.set({ [key]: result });
  return result;
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.target || (msg.type !== 'ai-plan' && msg.type !== 'ai-find')) return;
  const job = aiChain.then(() => aiRun(msg.type, msg.payload));
  aiChain = job.catch(() => {});
  job.then(result => reply({ result }), err => reply({ error: String(err?.message || err) }));
  return true;
});
