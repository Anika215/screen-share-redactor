// Smart hide: Chrome's on-device model (Gemini Nano, through the Prompt API) works in two steps.
//  1. Plan: it reads a summary of the page (address, title, headings, some text), works out what
//     kind of page it is, and writes down what on it is private. Once per section of a site.
//  2. Find: it reads the page text line by line and, following that plan, returns whole lines to
//     hide (a personal message) and words to hide inside other lines (a name in a notification).
// The goal is a product demo: keep the product visible, hide the private data flowing through it.
// Nothing leaves the computer and no API key is needed. Runs in the extension's own pages and
// background, never inside websites.

const SR_AI_LANG = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

// Bump when the instructions change, so answers cached under the old ones aren't reused.
const SR_AI_VERSION = 5;

const SR_AI_GOAL = `Someone is showing a website on a shared screen to demo the product or its features.
The product itself must stay visible: its layout, menus, buttons, tabs, headings, field labels,
feature names, statuses and public content. Private data that happens to be on screen must be
hidden: who the person talks to, what they or others wrote privately, their customers and
contacts, their business figures, and their account details (their own name and username,
email addresses, phone numbers, keys, tokens, key fingerprints, account IDs, and the names they
gave their devices, keys or projects). The name of the site or product itself always stays
visible, even where it is part of a username. What counts as private depends on the page.`;

// ---------- step 1: plan ----------
const SR_PLAN_SYSTEM = `${SR_AI_GOAL}

You get a summary of one page. Work out what kind of page it is (a public feed, a private inbox,
a chat, a notification list, a CRM record, a dashboard, a document, a settings page…), then decide
what on this page is private and must be hidden, and what must stay visible.
- page: what this page is, in a few words.
- hide: one or two short sentences saying exactly what to hide on this page and what to keep.
- hideNothing: true only if nothing on the page is private.`;

// Small models follow examples far better than rules. These show the kind of thinking wanted;
// they are not rules for these sites.
const SR_PLAN_EXAMPLES = [
  { role: 'user', content: 'Address: linkedin.com/feed\nTitle: Feed | LinkedIn\nHeadings: Start a post | Sort by\nControls: Home, My Network, Jobs, Messaging, Notifications, Like, Comment, Repost\nText:\nAlex Kim • 2nd\nExcited to share that our team shipped dark mode today!\n120 reactions · 14 comments' },
  { role: 'assistant', content: '{"page":"LinkedIn home feed of public posts","hide":"Nothing: these are public posts.","hideNothing":true}' },
  { role: 'user', content: 'Address: linkedin.com/messaging/thread\nTitle: Messaging | LinkedIn\nHeadings: Messaging | Focused | Other\nControls: Write a message, Send, Attach\nText:\nSara Ahmed\nSara: Can you send me the contract by Friday?\nYou: Sure, I will share it tomorrow.\nJohn Wu\nThanks for the intro!' },
  { role: 'assistant', content: '{"page":"LinkedIn private messages","hide":"Hide the names of people in conversations and the full text of every message and message preview. Keep the menus and buttons.","hideNothing":false}' },
  { role: 'user', content: 'Address: linkedin.com/notifications\nTitle: Notifications | LinkedIn\nHeadings: Notifications\nControls: All, Jobs, My posts, Mentions\nText:\nPriya Nair\'s connection is hiring for a Product Manager at Stripe. Explore jobs in your network.\nTom Lee viewed your profile.' },
  { role: 'assistant', content: '{"page":"LinkedIn notifications","hide":"Hide the names of people. Keep company names, job titles and the notification text.","hideNothing":false}' },
  { role: 'user', content: 'Address: app.dealdesk.io/accounts/*\nTitle: Accounts - DealDesk\nHeadings: Accounts | Pipeline | Contacts\nControls: New account, Filter, Export, Owner, Stage\nText:\nNorthwind Traders | Stage: Negotiation | $48,000 | Owner: Dana Lee\nContoso Ltd | Stage: Closed won | $120,000 | Owner: Raj Patel' },
  { role: 'assistant', content: '{"page":"CRM list of customer accounts","hide":"Hide customer company names, contact and owner names, and deal amounts. Keep column names, stages and menus.","hideNothing":false}' },
  { role: 'user', content: 'Address: github.com/settings/keys\nTitle: SSH and GPG keys\nHeadings: SSH keys | Authentication keys | GPG keys\nControls: New SSH key, Delete, New GPG key, Public profile, Account, Emails, Sessions\nText:\nJordan Rivera (jrivera-dev)\nYour personal account\nWork laptop\nSHA256:3fQk9LmZpX2vR8sTt1YwQ0aBcD4eF6gH7iJ8kL9mN0o\nAdded on Feb 2, 2026\nCheck out our guide to connecting to GitHub using SSH keys' },
  { role: 'assistant', content: '{"page":"GitHub account settings: SSH keys","hide":"Hide the account owner\'s name and username, the names given to keys, and key fingerprints. Keep the site name GitHub, menus, headings, buttons, dates and help text.","hideNothing":false}' },
];

const SR_PLAN_SCHEMA = {
  type: 'object',
  properties: { page: { type: 'string' }, hide: { type: 'string' }, hideNothing: { type: 'boolean' } },
  required: ['page', 'hide', 'hideNothing'],
};

// ---------- step 2: find ----------
// The model copies out the text to hide rather than giving line numbers: small models
// miscount lines, but copying text is easy to check against the page.
const SR_FIND_SYSTEM = `${SR_AI_GOAL}

You get what the page is, what to hide on it, and its text, one line per row. Follow the
"Hide" instruction exactly, nothing more.
- hide: the text to hide, copied exactly from the lines. Copy a whole line when all of it is
  private (a message, a key fingerprint, a name on its own). Copy only the private part when
  the rest of the line must stay visible (a name inside a sentence).
Never hide menus, buttons, headings, labels, the site's own name or anything the instruction
says to keep. Text you return is hidden everywhere on the page, so never return text that also
appears in text that must stay visible.`;

const SR_FIND_EXAMPLES = [
  { role: 'user', content: 'Page: private messages\nHide: Hide the names of people in conversations and the full text of every message. Keep the menus and buttons.\n\nLines:\nMessaging\nSara Ahmed\nSara: Can you send me the contract by Friday?\nYou: Sure, I will share it tomorrow.\nWrite a message…\nSend' },
  { role: 'assistant', content: '{"hide":["Sara Ahmed","Sara: Can you send me the contract by Friday?","You: Sure, I will share it tomorrow."]}' },
  { role: 'user', content: 'Page: notifications\nHide: Hide the names of people. Keep company names, job titles and the notification text.\n\nLines:\nNotifications\nPriya Nair\'s connection is hiring for a Product Manager at Stripe. Explore jobs in your network.\nTom Lee viewed your profile.' },
  { role: 'assistant', content: '{"hide":["Priya Nair","Tom Lee"]}' },
  { role: 'user', content: 'Page: CRM list of customer accounts\nHide: Hide customer company names, contact and owner names, and deal amounts. Keep column names, stages and menus.\n\nLines:\nAccounts\nNorthwind Traders | Stage: Negotiation | $48,000 | Owner: Dana Lee\nNew account' },
  { role: 'assistant', content: '{"hide":["Northwind Traders","$48,000","Dana Lee"]}' },
  { role: 'user', content: 'Page: GitHub account settings: SSH keys\nHide: Hide the account owner\'s name and username, the names given to keys, and key fingerprints. Keep the site name GitHub, menus, headings, buttons, dates and help text.\n\nLines:\nSSH keys\nJordan Rivera (jrivera-dev)\nYour personal account\nPublic profile\nWork laptop\nSHA256:3fQk9LmZpX2vR8sTt1YwQ0aBcD4eF6gH7iJ8kL9mN0o\nAdded on Feb 2, 2026\nCheck out our guide to connecting to GitHub using SSH keys\nDelete' },
  { role: 'assistant', content: '{"hide":["Jordan Rivera (jrivera-dev)","Work laptop","SHA256:3fQk9LmZpX2vR8sTt1YwQ0aBcD4eF6gH7iJ8kL9mN0o"]}' },
];

const SR_FIND_SCHEMA = {
  type: 'object',
  properties: { hide: { type: 'array', items: { type: 'string' } } },
  required: ['hide'],
};

// ---------- model ----------
const srAiBases = {};   // promise per step of the session that holds its instructions

// 'unsupported' (Chrome too old), 'unavailable' (this computer can't run it),
// 'downloadable', 'downloading' or 'available'.
async function SR_aiStatus() {
  if (typeof LanguageModel === 'undefined') return 'unsupported';
  try { return await LanguageModel.availability(SR_AI_LANG); } catch { return 'unavailable'; }
}

// Must start from a click when the model still has to be downloaded.
// Callers share one start per step, so the model is never set up twice.
function SR_aiSession(step = 'find', onProgress) {
  const prompts = step === 'plan'
    ? [{ role: 'system', content: SR_PLAN_SYSTEM }, ...SR_PLAN_EXAMPLES]
    : [{ role: 'system', content: SR_FIND_SYSTEM }, ...SR_FIND_EXAMPLES];
  srAiBases[step] ??= LanguageModel.create({
    ...SR_AI_LANG,
    initialPrompts: prompts,
    monitor(m) { m.addEventListener('downloadprogress', e => onProgress?.(e.loaded)); },
  }).catch(err => { delete srAiBases[step]; throw err; });
  return srAiBases[step];
}

// Each request uses a fresh copy of the step's session, so requests don't pile up in its memory.
async function SR_aiAsk(step, prompt, schema) {
  const status = await SR_aiStatus();
  if (status !== 'available') throw new Error(`AI model not ready (${status})`);
  const session = await (await SR_aiSession(step)).clone();
  try {
    return JSON.parse(await session.prompt(prompt, { responseConstraint: schema }));
  } finally {
    session.destroy();
  }
}

// summary: { address, title, headings: [], controls: [], text }
async function SR_aiPlan(summary) {
  const prompt = `Address: ${summary.address}\nTitle: ${summary.title}\n` +
    `Headings: ${summary.headings.join(' | ')}\nControls: ${summary.controls.join(', ')}\nText:\n${summary.text}`;
  const r = await SR_aiAsk('plan', prompt, SR_PLAN_SCHEMA);
  return {
    page: String(r.page || '').trim().slice(0, 120),
    hide: String(r.hide || '').trim().slice(0, 400),
    hideNothing: r.hideNothing === true,
  };
}

// The model often drops the currency sign ("1.2M" for "$1.2M"). Hide the sign too, so the
// viewer doesn't see "$███" and know it's money.
function SR_aiWiden(text, w) {
  const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = text.match(new RegExp(`[$€£¥₹]\\s?${esc}`));
  return m ? m[0] : w;
}

// Returns { lines: indexes into `lines` to hide whole, words: [...] }. Text the model returns
// that is a whole line hides that line; short text (a name, a key's label) is also hidden
// wherever else it appears. Only text that really appears is kept, since a small model can
// make things up (or copy names from its examples).
async function SR_aiFind({ lines, plan }) {
  const prompt = `Page: ${plan.page || 'web page'}\nHide: ${plan.hide}` +
    '\n\nLines:\n' + lines.join('\n');
  const r = await SR_aiAsk('find', prompt, SR_FIND_SCHEMA);
  const text = lines.join('\n');
  const lineIndex = new Map(lines.map((l, i) => [l.trim(), i]));
  const found = (r.hide || []).map(w => String(w).trim()).filter(w => w.length > 1);
  const idx = [...new Set(found.filter(w => lineIndex.has(w)).map(w => lineIndex.get(w)))];
  const seen = new Set();
  const words = found
    .filter(w => w.length <= 40 && text.includes(w))
    .map(w => SR_aiWiden(text, w))
    .filter(w => !seen.has(w) && seen.add(w))
    .sort((a, b) => b.length - a.length);
  return { lines: idx, words };
}

// One entry point for the background and the offscreen page.
function SR_aiRun(type, payload) {
  if (type === 'ai-plan') return SR_aiPlan(payload);
  if (type === 'ai-find') return SR_aiFind(payload);
  throw new Error('Unknown request ' + type);
}
