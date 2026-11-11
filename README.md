# Screen Share Redactor

Blur or black out parts of your screen while you share it on Zoom or Google Meet, so you can demo what you built without showing private data.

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
| ⌃⌥⌘N | New box under the mouse |
| ⌃⌥⌘E | Edit or lock boxes (locked boxes let clicks through) |
| ⌃⌥⌘H | Hide or show all boxes |
| ⌃⌥⌘B | Curtain: black out every screen right away |

In edit mode, drag a box to move it, drag its edges to resize it, click the red × to remove it, and right-click it to switch between **Blur** and **Solid black** or to duplicate it. The menu bar menu sets the blur strength and the default style, and saves or loads presets of box layouts.

### Limits

- Share your entire screen. If you share a single window, the boxes are not part of it.
- You see the boxes on your own screen too.
- Boxes stay where you put them on screen. They don't follow content when you scroll.
- Blur can leave large text partly readable. Use solid black for passwords and keys.
- The blur uses a private macOS window API (the same one iTerm2 uses). If it's missing, the app falls back to the standard frosted-glass effect.

## redactor.html (browser version)

An earlier take that works without installing anything. Open it in Chrome, pick a window to capture, draw boxes over it, then share that tab in Meet or that browser window in Zoom. It's useful when you only want to share one window. Includes a demo source for trying it out.
