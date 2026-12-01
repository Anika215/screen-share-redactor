chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.target !== 'offscreen' || msg.type !== 'ai-find') return;
  SR_aiFindReady(msg.text, msg.extra).then(words => reply({ words }), err => reply({ error: String(err?.message || err) }));
  return true;
});
