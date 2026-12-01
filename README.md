# Screen Share Redactor

Blur or black out parts of your screen while you share it on Zoom or Google Meet, so you can demo what you built without showing private data.

| Tool | Hides | Works when you share | Follows scrolling |
| --- | --- | --- | --- |
| [Chrome extension](#share-redactor-chrome-extension) | Parts of web pages | A tab, a window or the entire screen | Yes |
| [Redactor menu bar app](#redactor-macos-menu-bar-app) | Any part of the screen | The entire screen only | No |

## Share Redactor (Chrome extension)

Hides parts of web pages from inside the page itself, so the redaction is part of whatever you share: a Meet tab, a Zoom window share, or the whole screen. Hidden parts stay hidden as the page scrolls, re-renders or loads new content.

### Install

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and choose the `extension` folder.
3. Pin Share Redactor from the puzzle-piece menu so its icon is easy to reach.

Tabs that were already open start working the first time you use the extension on them.

### Use

- **Hide elements:** click the toolbar icon, then **Pick elements to hide** (or press ⌥R). Click anything on the page to hide it. Shift-click to hide the same spot in every row or card, for example a whole column of emails. Press ↑ or ↓ to select a bigger or smaller element, click a hidden element to show it again, and press Esc when you're done. Rules are saved per site.
- **Hide text automatically:** API keys and tokens, emails and card numbers are blacked out on every site by default. Phone numbers, IP addresses and your own words or `/regexes/` can be turned on in the popup.
- **Blur or solid:** each hidden element can be blurred (light, medium or strong) or solid black. Matching text is always solid black.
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

## Redactor (macOS menu bar app)

Redactor puts floating boxes on your screen that stay above every other window. When you share your **entire screen**, the boxes are part of what viewers see. You keep working in your apps normally, and once the boxes are locked your clicks pass through them.

### Build and run

Needs macOS 12 or later and the Xcode command line tools (`xcode-select --install`).

```bash
cd Redactor
./build.sh
open Redactor.app
```

Redactor has no Dock icon. Look for its icon in the menu bar.

### Shortcuts

| Keys | Action |
| --- | --- |
| ⌃⌥N | New box under the mouse |
| ⌃⌥E | Edit or lock boxes (locked boxes let clicks through) |
| ⌃⌥H | Hide or show all boxes |
| ⌃⌥B | Curtain: black out every screen right away |

In edit mode, drag a box to move it, drag its edges to resize it, click the red × to remove it, and right-click it to switch between **Blur** and **Solid black** or to duplicate it. The menu bar menu sets the blur strength and the default style, and saves or loads presets of box layouts.

### Limits

- Share your entire screen. If you share a single window, the boxes are not part of it.
- You see the boxes on your own screen too.
- Boxes stay where you put them on screen. They don't follow content when you scroll.
- Blur can leave large text partly readable. Use solid black for passwords and keys.
- The blur uses a private macOS window API (the same one iTerm2 uses). If it's missing, the app falls back to the standard frosted-glass effect.

## redactor.html (browser version)

An earlier take that works without installing anything. Open it in Chrome, pick a window to capture, draw boxes over it, then share that tab in Meet or that browser window in Zoom. It's useful when you only want to share one window. Includes a demo source for trying it out.
