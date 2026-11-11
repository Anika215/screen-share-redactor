// Redactor: a menu bar widget that blurs or blacks out parts of your screen while you share it.
// The boxes are real windows that float above everything, so Zoom and Meet capture them
// whenever you share your entire screen.

import Cocoa
import Carbon

enum BoxStyle: String { case blur, solid }

// MARK: - Window blur
// CGSSetWindowBackgroundBlurRadius is the system call behind blurred window backgrounds (iTerm2 uses it too).
// It allows a much stronger blur than NSVisualEffectView, which is the fallback if it's ever missing.

enum Blur {
    typealias MainConnection = @convention(c) () -> UInt32
    typealias SetRadius = @convention(c) (UInt32, UInt32, Int32) -> Int32
    static let mainConnection: MainConnection? = load("CGSMainConnectionID")
    static let setRadius: SetRadius? = load("CGSSetWindowBackgroundBlurRadius")

    private static func load<T>(_ name: String) -> T? {
        dlsym(UnsafeMutableRawPointer(bitPattern: -2), name).map { unsafeBitCast($0, to: T.self) }   // -2 is RTLD_DEFAULT
    }

    @discardableResult
    static func set(_ w: NSWindow, radius: Int) -> Bool {
        guard let mainConnection, let setRadius, w.windowNumber > 0 else { return false }
        return setRadius(mainConnection(), UInt32(w.windowNumber), Int32(radius)) == 0
    }
}

// MARK: - Box window

final class BoxPanel: NSPanel {
    let boxView: BoxView
    private(set) var style: BoxStyle = .solid
    private var effectView: NSVisualEffectView?

    init(frame: NSRect, style: BoxStyle) {
        boxView = BoxView(frame: NSRect(origin: .zero, size: frame.size))
        super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isFloatingPanel = true
        hidesOnDeactivate = false
        level = .statusBar                   // above normal and floating windows, including most meeting toolbars
        collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        hasShadow = false
        isReleasedWhenClosed = false
        sharingType = .readOnly              // the default, stated so it's clear: screen sharing must be able to see these

        let container = NSView(frame: boxView.frame)
        boxView.autoresizingMask = [.width, .height]
        container.addSubview(boxView)
        contentView = container
        apply(style)
    }
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    func apply(_ s: BoxStyle) {
        style = s
        boxView.style = s
        effectView?.removeFromSuperview()
        effectView = nil
        switch s {
        case .solid:
            isOpaque = true
            backgroundColor = .black
            Blur.set(self, radius: 0)
        case .blur:
            isOpaque = false
            backgroundColor = .clear
            if !Blur.set(self, radius: Redactor.shared.blurRadius) {
                let v = NSVisualEffectView(frame: boxView.frame)
                v.autoresizingMask = [.width, .height]
                v.material = .fullScreenUI
                v.blendingMode = .behindWindow
                v.state = .active            // stay blurred even when another app is in front
                contentView?.addSubview(v, positioned: .below, relativeTo: boxView)
                effectView = v
            }
        }
    }
}

final class BoxView: NSView {
    var editing = false { didSet { needsDisplay = true } }
    var style: BoxStyle = .solid { didSet { needsDisplay = true } }
    private enum Drag { case move, resize(left: Bool, right: Bool, bottom: Bool, top: Bool) }
    private var drag: Drag?
    private var startMouse = NSPoint.zero
    private var startFrame = NSRect.zero
    private let edge: CGFloat = 8

    override var isFlipped: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    private var closeRect: NSRect { NSRect(x: bounds.maxX - 20, y: bounds.maxY - 20, width: 16, height: 16) }

    override func draw(_ dirtyRect: NSRect) {
        switch style {
        case .solid:
            NSColor.black.setFill()
            bounds.fill()
            if bounds.width > 90 && bounds.height > 22 {
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: NSFont.systemFont(ofSize: min(14, bounds.height * 0.45), weight: .semibold),
                    .foregroundColor: NSColor(white: 0.35, alpha: 1),
                ]
                let s = NSAttributedString(string: "REDACTED", attributes: attrs)
                let sz = s.size()
                s.draw(at: NSPoint(x: bounds.midX - sz.width / 2, y: bounds.midY - sz.height / 2))
            }
        case .blur:
            // A light grey frost on top of the blur flattens what's left of the contrast, so text is harder to read.
            NSColor(white: 0.6, alpha: 0.35).setFill()
            bounds.fill()
        }

        guard editing else { return }
        let border = NSBezierPath(rect: bounds.insetBy(dx: 1, dy: 1))
        border.lineWidth = 2
        border.setLineDash([6, 4], count: 2, phase: 0)
        NSColor.systemRed.setStroke()
        border.stroke()

        // Close button
        NSColor.systemRed.setFill()
        NSBezierPath(ovalIn: closeRect).fill()
        let x = NSBezierPath()
        let c = closeRect.insetBy(dx: 5, dy: 5)
        x.move(to: NSPoint(x: c.minX, y: c.minY)); x.line(to: NSPoint(x: c.maxX, y: c.maxY))
        x.move(to: NSPoint(x: c.minX, y: c.maxY)); x.line(to: NSPoint(x: c.maxX, y: c.minY))
        x.lineWidth = 1.5
        NSColor.white.setStroke()
        x.stroke()

        // Resize grip, bottom right
        let g = NSBezierPath()
        for i in 1...3 {
            let o = CGFloat(i) * 4
            g.move(to: NSPoint(x: bounds.maxX - o - 2, y: 2)); g.line(to: NSPoint(x: bounds.maxX - 2, y: o + 2))
        }
        NSColor.systemRed.setStroke()
        g.stroke()
    }

    override func updateTrackingAreas() {
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.mouseMoved, .activeAlways, .inVisibleRect], owner: self))
    }

    private func zone(_ p: NSPoint) -> Drag {
        let l = p.x < edge, r = p.x > bounds.maxX - edge, b = p.y < edge, t = p.y > bounds.maxY - edge
        return (l || r || b || t) ? .resize(left: l, right: r, bottom: b, top: t) : .move
    }

    override func mouseMoved(with event: NSEvent) {
        guard editing else { return }
        let p = convert(event.locationInWindow, from: nil)
        if closeRect.contains(p) { NSCursor.pointingHand.set(); return }
        switch zone(p) {
        case .move: NSCursor.openHand.set()
        case let .resize(l, r, b, t):
            if (l || r) && !(b || t) { NSCursor.resizeLeftRight.set() }
            else if (b || t) && !(l || r) { NSCursor.resizeUpDown.set() }
            else { NSCursor.crosshair.set() }
        }
    }

    override func mouseDown(with event: NSEvent) {
        guard editing, let win = window as? BoxPanel else { return }
        let p = convert(event.locationInWindow, from: nil)
        if closeRect.contains(p) { Redactor.shared.remove(win); return }
        drag = zone(p)
        startMouse = NSEvent.mouseLocation
        startFrame = win.frame
        if case .move = drag! { NSCursor.closedHand.set() }
    }

    override func mouseDragged(with event: NSEvent) {
        guard let drag, let win = window else { return }
        let m = NSEvent.mouseLocation
        let dx = m.x - startMouse.x, dy = m.y - startMouse.y
        var f = startFrame
        let minW: CGFloat = 24, minH: CGFloat = 16
        switch drag {
        case .move:
            f.origin.x += dx; f.origin.y += dy
        case let .resize(l, r, b, t):
            if r { f.size.width = max(minW, startFrame.width + dx) }
            if l { let w = max(minW, startFrame.width - dx); f.origin.x = startFrame.maxX - w; f.size.width = w }
            if t { f.size.height = max(minH, startFrame.height + dy) }
            if b { let h = max(minH, startFrame.height - dy); f.origin.y = startFrame.maxY - h; f.size.height = h }
        }
        win.setFrame(f, display: true)
    }

    override func mouseUp(with event: NSEvent) {
        drag = nil
        Redactor.shared.save()
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        guard editing else { return nil }
        let m = NSMenu()
        let blur = m.addItem(withTitle: "Blur", action: #selector(makeBlur), keyEquivalent: "")
        blur.target = self; blur.state = style == .blur ? .on : .off
        let solid = m.addItem(withTitle: "Solid black", action: #selector(makeSolid), keyEquivalent: "")
        solid.target = self; solid.state = style == .solid ? .on : .off
        m.addItem(.separator())
        m.addItem(withTitle: "Duplicate", action: #selector(duplicate), keyEquivalent: "").target = self
        m.addItem(withTitle: "Delete", action: #selector(deleteBox), keyEquivalent: "").target = self
        return m
    }
    @objc private func makeBlur() { (window as? BoxPanel)?.apply(.blur); Redactor.shared.save() }
    @objc private func makeSolid() { (window as? BoxPanel)?.apply(.solid); Redactor.shared.save() }
    @objc private func duplicate() {
        if let w = window as? BoxPanel { Redactor.shared.addBox(frame: w.frame.offsetBy(dx: 20, dy: -20), style: w.style) }
    }
    @objc private func deleteBox() { if let w = window as? BoxPanel { Redactor.shared.remove(w) } }
}

// MARK: - Curtain (blacks out every screen)

final class CurtainPanel: NSPanel {
    init(screen: NSScreen) {
        super.init(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        level = .screenSaver
        collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        backgroundColor = .black
        isReleasedWhenClosed = false
        hidesOnDeactivate = false
        let label = NSTextField(labelWithString: "Be right back  ·  ⌃⌥⌘B to return")
        label.font = .systemFont(ofSize: 28, weight: .medium)
        label.textColor = NSColor(white: 0.4, alpha: 1)
        label.translatesAutoresizingMaskIntoConstraints = false
        let v = NSView()
        v.addSubview(label)
        NSLayoutConstraint.activate([label.centerXAnchor.constraint(equalTo: v.centerXAnchor),
                                     label.centerYAnchor.constraint(equalTo: v.centerYAnchor)])
        contentView = v
    }
}

// MARK: - Controller

final class Redactor: NSObject, NSApplicationDelegate, NSMenuDelegate {
    static let shared = Redactor()
    private var boxes: [BoxPanel] = []
    private var curtains: [CurtainPanel] = []
    private var statusItem: NSStatusItem!
    private(set) var editing = false
    private(set) var hidden = false
    private let defaults = UserDefaults.standard
    private let boxesKey = "boxes", presetsKey = "presets", styleKey = "style", radiusKey = "blurRadius"

    static let strengths: [(String, Int)] = [("Light", 20), ("Medium", 45), ("Strong", 90)]

    var newBoxStyle: BoxStyle {
        get { BoxStyle(rawValue: defaults.string(forKey: styleKey) ?? "") ?? .blur }
        set { defaults.set(newValue.rawValue, forKey: styleKey) }
    }
    var blurRadius: Int {
        get { defaults.object(forKey: radiusKey) as? Int ?? 45 }
        set {
            defaults.set(newValue, forKey: radiusKey)
            boxes.filter { $0.style == .blur }.forEach { $0.apply(.blur) }
        }
    }

    func applicationDidFinishLaunching(_ n: Notification) {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        let menu = NSMenu()
        menu.delegate = self
        statusItem.menu = menu
        updateIcon()

        for (frame, style) in decode(defaults.array(forKey: boxesKey)) { addBox(frame: frame, style: style, save: false) }
        setEditing(boxes.isEmpty)

        HotKeys.register(id: 1, key: kVK_ANSI_N) { [unowned self] in newBoxAtMouse() }
        HotKeys.register(id: 2, key: kVK_ANSI_E) { [unowned self] in setEditing(!editing) }
        HotKeys.register(id: 3, key: kVK_ANSI_H) { [unowned self] in setHidden(!hidden) }
        HotKeys.register(id: 4, key: kVK_ANSI_B) { [unowned self] in toggleCurtain() }
    }

    // Menu is rebuilt each time it opens so checkmarks and presets are current.
    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        @discardableResult
        func item(_ title: String, _ sel: Selector?, _ hint: String = "", on: Bool = false, in m: NSMenu? = nil) -> NSMenuItem {
            let i = NSMenuItem(title: hint.isEmpty ? title : "\(title)\t\(hint)", action: sel, keyEquivalent: "")
            i.target = self
            i.state = on ? .on : .off
            (m ?? menu).addItem(i)
            return i
        }
        func submenu(_ title: String, _ build: (NSMenu) -> Void) {
            let i = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            let sub = NSMenu()
            build(sub)
            i.submenu = sub
            menu.addItem(i)
        }

        item("\(boxes.count) box\(boxes.count == 1 ? "" : "es")" + (hidden ? " (hidden)" : ""), nil).isEnabled = false
        menu.addItem(.separator())
        item("New box", #selector(menuNewBox), "⌃⌥⌘N")
        item("Edit boxes", #selector(menuToggleEdit), "⌃⌥⌘E", on: editing)
        item("Hide all boxes", #selector(menuToggleHidden), "⌃⌥⌘H", on: hidden)
        item("Curtain (black out everything)", #selector(menuCurtain), "⌃⌥⌘B", on: !curtains.isEmpty)
        menu.addItem(.separator())

        submenu("New boxes are") { m in
            item("Blurred", #selector(menuNewBlur), on: newBoxStyle == .blur, in: m)
            item("Solid black", #selector(menuNewSolid), on: newBoxStyle == .solid, in: m)
        }
        submenu("Blur strength") { m in
            for (name, r) in Self.strengths {
                item(name, #selector(menuStrength(_:)), on: blurRadius == r, in: m).representedObject = r
            }
        }
        menu.addItem(.separator())

        let presets = defaults.dictionary(forKey: presetsKey) ?? [:]
        submenu("Load preset") { m in
            if presets.isEmpty { item("No presets yet", nil, in: m).isEnabled = false }
            for name in presets.keys.sorted() { item(name, #selector(menuLoadPreset(_:)), in: m).representedObject = name }
        }
        item("Save boxes as preset…", #selector(menuSavePreset))
        if !presets.isEmpty {
            submenu("Delete preset") { m in
                for name in presets.keys.sorted() { item(name, #selector(menuDeletePreset(_:)), in: m).representedObject = name }
            }
        }
        menu.addItem(.separator())
        item("Remove all boxes", #selector(menuClear))
        item("How to use", #selector(menuHelp))
        item("Quit Redactor", #selector(menuQuit))
    }

    // MARK: Boxes

    @discardableResult
    func addBox(frame: NSRect, style: BoxStyle, save: Bool = true) -> BoxPanel {
        let b = BoxPanel(frame: frame, style: style)
        b.boxView.editing = editing
        b.ignoresMouseEvents = !editing
        boxes.append(b)
        if !hidden { b.orderFrontRegardless() }
        if save { self.save() }
        updateIcon()
        return b
    }

    func newBoxAtMouse() {
        let m = NSEvent.mouseLocation
        if !editing { setEditing(true) }
        if hidden { setHidden(false) }
        addBox(frame: NSRect(x: m.x - 150, y: m.y - 30, width: 300, height: 60), style: newBoxStyle)
    }

    func remove(_ b: BoxPanel) {
        b.orderOut(nil)
        boxes.removeAll { $0 === b }
        save(); updateIcon()
    }

    func save() { defaults.set(encode(), forKey: boxesKey) }

    private func encode() -> [[String: String]] {
        boxes.map { ["frame": NSStringFromRect($0.frame), "style": $0.style.rawValue] }
    }

    // Accepts the current format and the earlier one, which stored bare frame strings for solid boxes.
    private func decode(_ any: Any?) -> [(NSRect, BoxStyle)] {
        (any as? [Any] ?? []).compactMap { e in
            if let s = e as? String { return (NSRectFromString(s), .solid) }
            if let d = e as? [String: String], let f = d["frame"] {
                return (NSRectFromString(f), BoxStyle(rawValue: d["style"] ?? "") ?? .solid)
            }
            return nil
        }
    }

    // Editing on: boxes show handles and take clicks. Editing off (locked): clicks pass through to the apps underneath.
    func setEditing(_ on: Bool) {
        editing = on
        for b in boxes { b.boxView.editing = on; b.ignoresMouseEvents = !on }
        updateIcon()
    }

    func setHidden(_ on: Bool) {
        hidden = on
        for b in boxes { on ? b.orderOut(nil) : b.orderFrontRegardless() }
        updateIcon()
    }

    func toggleCurtain() {
        if curtains.isEmpty {
            curtains = NSScreen.screens.map { CurtainPanel(screen: $0) }
            curtains.forEach { $0.orderFrontRegardless() }
        } else {
            curtains.forEach { $0.orderOut(nil) }
            curtains = []
        }
        updateIcon()
    }

    private func updateIcon() {
        guard let button = statusItem?.button else { return }
        let name = !curtains.isEmpty ? "rectangle.fill" : hidden ? "eye.slash" : editing ? "pencil.and.outline" : "eye.trianglebadge.exclamationmark"
        button.image = NSImage(systemSymbolName: name, accessibilityDescription: "Redactor")
            ?? NSImage(systemSymbolName: "rectangle.fill", accessibilityDescription: "Redactor")
        button.toolTip = editing ? "Redactor: editing boxes" : hidden ? "Redactor: boxes hidden" : "Redactor: boxes locked"
    }

    // MARK: Menu actions

    @objc private func menuNewBox() { newBoxAtMouse() }
    @objc private func menuToggleEdit() { setEditing(!editing) }
    @objc private func menuToggleHidden() { setHidden(!hidden) }
    @objc private func menuCurtain() { toggleCurtain() }
    @objc private func menuNewBlur() { newBoxStyle = .blur }
    @objc private func menuNewSolid() { newBoxStyle = .solid }
    @objc private func menuStrength(_ sender: NSMenuItem) { if let r = sender.representedObject as? Int { blurRadius = r } }
    @objc private func menuQuit() { NSApp.terminate(nil) }

    @objc private func menuClear() {
        guard !boxes.isEmpty, confirm("Remove all \(boxes.count) boxes?") else { return }
        boxes.forEach { $0.orderOut(nil) }
        boxes = []
        save(); updateIcon()
    }

    @objc private func menuSavePreset() {
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert()
        a.messageText = "Save these boxes as a preset"
        a.informativeText = "Name it after the app or screen it covers, so you can load it before a demo."
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 240, height: 24))
        a.accessoryView = field
        a.addButton(withTitle: "Save"); a.addButton(withTitle: "Cancel")
        a.window.initialFirstResponder = field
        guard a.runModal() == .alertFirstButtonReturn else { return }
        let name = field.stringValue.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty else { return }
        var presets = defaults.dictionary(forKey: presetsKey) ?? [:]
        presets[name] = encode()
        defaults.set(presets, forKey: presetsKey)
    }

    @objc private func menuLoadPreset(_ sender: NSMenuItem) {
        guard let name = sender.representedObject as? String,
              let saved = defaults.dictionary(forKey: presetsKey)?[name] else { return }
        boxes.forEach { $0.orderOut(nil) }
        boxes = []
        if hidden { setHidden(false) }
        for (frame, style) in decode(saved) { addBox(frame: frame, style: style, save: false) }
        save()
    }

    @objc private func menuDeletePreset(_ sender: NSMenuItem) {
        guard let name = sender.representedObject as? String, confirm("Delete preset \"\(name)\"?") else { return }
        var presets = defaults.dictionary(forKey: presetsKey) ?? [:]
        presets[name] = nil
        defaults.set(presets, forKey: presetsKey)
    }

    @objc private func menuHelp() {
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert()
        a.messageText = "How to use Redactor"
        a.informativeText = """
        1. Press ⌃⌥⌘N to drop a box under your mouse. Drag it over anything sensitive, drag its edges to resize it, and click the red × to remove it. Right-click a box to switch it between blur and solid black.
        2. Press ⌃⌥⌘E to lock the boxes. Locked boxes let clicks pass through, so you can use your app normally.
        3. In Zoom or Meet, share your ENTIRE SCREEN. If you share just one window, the boxes are not part of what gets sent.

        ⌃⌥⌘H hides or shows all boxes. ⌃⌥⌘B blacks out everything right away.
        Blur can leave large text partly readable. Use solid black for passwords and keys.
        Boxes stay where you put them on the screen: if the content under one scrolls or moves, the box does not follow it.
        """
        a.runModal()
    }

    private func confirm(_ text: String) -> Bool {
        NSApp.activate(ignoringOtherApps: true)
        let a = NSAlert()
        a.messageText = text
        a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        return a.runModal() == .alertFirstButtonReturn
    }
}

// MARK: - Global hotkeys (⌃⌥⌘ + key). Carbon hotkeys need no Accessibility permission.

enum HotKeys {
    nonisolated(unsafe) static var handlers: [UInt32: () -> Void] = [:]
    nonisolated(unsafe) static var installed = false

    static func register(id: UInt32, key: Int, _ handler: @escaping () -> Void) {
        if !installed {
            installed = true
            var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
                var hk = EventHotKeyID()
                GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                                  nil, MemoryLayout<EventHotKeyID>.size, nil, &hk)
                HotKeys.handlers[hk.id]?()
                return noErr
            }, 1, &spec, nil, nil)
        }
        handlers[id] = handler
        var ref: EventHotKeyRef?
        let hkID = EventHotKeyID(signature: OSType(0x5244_4354), id: id)   // 'RDCT'
        RegisterEventHotKey(UInt32(key), UInt32(controlKey | optionKey | cmdKey), hkID, GetApplicationEventTarget(), 0, &ref)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)   // menu bar only, no Dock icon
app.delegate = Redactor.shared
app.run()
