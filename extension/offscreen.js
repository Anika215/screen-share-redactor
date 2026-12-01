chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.target !== 'offscreen') return;
  Promise.resolve()
    .then(() => SR_aiRun(msg.type, msg.payload))
    .then(result => reply({ result }), err => reply({ error: String(err?.message || err) }));
  return true;
});
