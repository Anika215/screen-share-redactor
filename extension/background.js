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
