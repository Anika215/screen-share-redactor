// Shared by the content script and the popup.
globalThis.SR_DEFAULTS = {
  enabled: true,
  style: 'blur',            // style for newly picked elements: 'blur' or 'solid'
  smart: false,             // Smart hide: find names and sensitive words with Chrome's on-device AI
  smartWait: false,         // cover new text until the AI has checked it
  aiAllow: [],              // words Smart hide found that you chose to always show
  aiRules: {},              // your own instruction per site section, e.g. { 'crm.acme.com/accounts': 'Hide company names' }
};

globalThis.SR_mergeSettings = s => ({ ...SR_DEFAULTS, ...s });

// Pages without a hostname (file:, about:blank) share one bucket of rules.
globalThis.SR_siteKey = loc => loc.hostname || loc.protocol.replace(':', '');
