# Screen Share Redactor

Blur or black out parts of web pages while you share it on Zoom or Google Meet, so you can demo what you built without showing private data.

## Share Redactor (Chrome extension)

Hides parts of web pages from inside the page itself, so the redaction is part of whatever you share: a Meet tab, a Zoom window share, or the whole screen. Hidden parts stay hidden as the page scrolls, re-renders or loads new content.

### Install

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and choose the `extension` folder.
3. Pin Share Redactor from the puzzle-piece menu so its icon is easy to reach.

Tabs that were already open start working the first time you use the extension on them.

### Use

- **Hide elements:** click the toolbar icon, then **Pick elements to hide** (or press ⌥R). Click anything on the page to hide it. Shift-click to hide the same spot in every row or card, for example a whole column of emails. Press ↑ or ↓ to select a bigger or smaller element, click a hidden element to show it again, and press Esc when you're done. Rules are saved per site. To show everything on a site again, click **Clear all** in the popup, then click it again to confirm. **Clear all sites** at the bottom of the popup does the same for every site.
- **Hide text automatically:** API keys and tokens, emails and card numbers are blacked out on every site by default. Phone numbers, IP addresses and your own words or `/regexes/` can be turned on in the popup.
- **Blur or solid:** each hidden element can be blurred (light, medium or strong) or solid black. Matching text is always solid black.
- **Smart hide with AI:** for demoing a product without showing private data. Turn on **Smart hide** in the popup and Chrome's built-in AI (Gemini Nano) first reads each part of a site to work out what kind of page it is and what on it is private (a public feed: nothing; private messages: names and message text; a CRM: customer names and deal amounts), then hides exactly that, as whole lines or single words. The popup shows what it decided for the page you're on; type your own instruction there to correct it, or click **Read page again**. Click a hidden word in the popup to always show it. It runs on your computer, needs no API key, and needs Chrome 138 or later on a desktop that can run the model (check `chrome://on-device-internals`). It's slow on some computers (several seconds per piece of text), so text on screen is checked first; turn on **Cover new text until it's checked** if nothing may show before it's checked. Only the main page is checked, not embedded frames.
- **Curtain:** ⌥B blacks out the whole page right away. Press it again to lift it.
- **Turn off:** per site with the switch at the top of the popup, or everywhere with the switch at the bottom.

You can change the shortcuts at `chrome://extensions/shortcuts`. If you installed an earlier version, Chrome keeps the old shortcuts: remove the extension and load it again, or set them on that page.

### Limits

- Web pages only. Chrome's own pages (`chrome://`, the Web Store) can't be changed by extensions.
- You see the redaction on your own screen too.
- Text is only matched when it sits in one piece. A key split across styled pieces of text (for example by syntax highlighting) can be missed, so hide that element instead.
- Text inside `<canvas>`, images, or closed shadow DOM isn't detected. Hide those elements with the picker.
- A picked element is remembered by its position in the page. If the site's layout changes a lot, re-pick it.

`extension/dev/harness.html` is a test page that runs the content script without installing the extension (serve the `extension` folder over http and open it).
