// Shared by the content script and the popup.
globalThis.SR_DEFAULTS = {
  enabled: true,
  style: 'blur',            // style for newly picked elements: 'blur' or 'solid'
  strength: 'medium',       // blur strength: 'light', 'medium' or 'strong'
  patterns: { email: true, keys: true, cards: true, ip: false, phone: false },
  keywords: '',             // one per line; /like this/ for a regex
};

globalThis.SR_mergeSettings = s => ({
  ...SR_DEFAULTS,
  ...s,
  patterns: { ...SR_DEFAULTS.patterns, ...(s && s.patterns) },
});

// Pages without a hostname (file:, about:blank) share one bucket of rules.
globalThis.SR_siteKey = loc => loc.hostname || loc.protocol.replace(':', '');
