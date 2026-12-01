// Smart hide: finds names and sensitive words with Chrome's on-device model (Gemini Nano,
// through the Prompt API). Nothing leaves the computer and no API key is needed.
// Runs in extension pages only (the popup for now), never inside websites.

const SR_AI_LANG = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

const SR_AI_SYSTEM = `You find sensitive words in text that is about to be shown on a shared screen.
Return every:
- person's name (full names, first names, last names)
- company, customer or client name
- internal project or product codename
- money amount, price, revenue or other business figure
Copy each one exactly as it appears in the text. Do not return ordinary words, job titles or well-known public products.
If nothing is sensitive, return an empty list.`;

const SR_AI_SCHEMA = {
  type: 'object',
  properties: { hide: { type: 'array', items: { type: 'string' } } },
  required: ['hide'],
};

let srAiBase = null;   // one session holds the instructions; each request uses a fresh copy of it

// 'unsupported' (Chrome too old), 'unavailable' (this computer can't run it),
// 'downloadable', 'downloading' or 'available'.
async function SR_aiStatus() {
  if (typeof LanguageModel === 'undefined') return 'unsupported';
  try { return await LanguageModel.availability(SR_AI_LANG); } catch { return 'unavailable'; }
}

// Must start from a click when the model still has to be downloaded.
async function SR_aiSession(onProgress) {
  if (srAiBase) return srAiBase;
  srAiBase = await LanguageModel.create({
    ...SR_AI_LANG,
    initialPrompts: [{ role: 'system', content: SR_AI_SYSTEM }],
    monitor(m) { m.addEventListener('downloadprogress', e => onProgress?.(e.loaded)); },
  });
  return srAiBase;
}

// Returns the sensitive words found in text, longest first. Only words that really appear
// in the text are kept, since a small model can make things up.
async function SR_aiFind(text, extra = '') {
  const base = await SR_aiSession();
  const session = await base.clone();
  try {
    const prompt = (extra.trim() ? `Also treat these as sensitive: ${extra.trim()}\n\n` : '') + 'Text:\n' + text;
    const raw = await session.prompt(prompt, { responseConstraint: SR_AI_SCHEMA });
    let list = [];
    try { list = JSON.parse(raw).hide || []; } catch {}
    const seen = new Set();
    return list
      .map(w => String(w).trim())
      .filter(w => w.length > 1 && text.includes(w) && !seen.has(w) && seen.add(w))
      .sort((a, b) => b.length - a.length);
  } finally {
    session.destroy();
  }
}
