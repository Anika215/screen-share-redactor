# Share Redactor

A Chrome extension that hides private parts of a web page while you share your screen on Zoom or Google Meet, so you can demo what you built without showing real names, numbers or keys.

The hiding happens inside the page, so it works whether you share a tab, a window or your whole screen. Hidden parts stay hidden when you scroll or the page loads new content.

## Install

1. On this page, click **Code**, then **Download ZIP**, and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension` folder.
4. Pin Share Redactor from the puzzle-piece menu.

## Use

| To do this | Do this |
|---|---|
| Hide something | Press ⌥R (Alt+R on Windows), then click it |
| Hide a whole column or every matching row | Shift-click it |
| Select a bigger or smaller area | Press ↑ or ↓ while picking |
| Show it again | Click it again while picking |
| Finish picking | Press Esc |
| Black out the whole page right away | Press ⌥B (Alt+B on Windows). Press again to lift it |
| Turn it off | Use the switch at the top of the popup for this site, or at the bottom for every site |

Your picks are saved per site. **Clear all** in the popup removes them. You can choose blur or solid black in the popup, and change the shortcuts at `chrome://extensions/shortcuts`.

## Smart hide (optional, uses AI)

Turn on **Smart hide** in the popup. Chrome's built-in AI, Gemini Nano, works out what kind of page you're on, decides what's private there, and blacks it out. In a CRM, that could be customer names and deal amounts. On a public feed, it could be nothing.

- **It runs on your computer.** No API key, and page text isn't sent to a cloud model.
- **You can correct it.** Type what to hide in the popup, or click a hidden word in the popup to always show it.
- **It can be slow.** Turn on **Cover new text until it's checked** if nothing should appear before the AI has looked at it.
- **It needs Chrome 138 or later** on a desktop that can run the model. Check at `chrome://on-device-internals`. Everything else works without it.

## Limits

**Smart hide can miss things. Always check your screen before you share.**

- It works on web pages only, not other apps, `chrome://` pages or the Chrome Web Store.
- Smart hide can't read images, `<canvas>`, closed shadow DOM or embedded frames. Hide those with the picker.
- It can miss a word that's split across styles, such as a name that's half bold.
- Picks are remembered by their position on the page. If a site changes its layout, pick them again.
- You'll see the redaction on your own screen too.

## Development

`extension/dev/harness.html` runs the content script without installing the extension. Serve the `extension` folder over HTTP and open it.
