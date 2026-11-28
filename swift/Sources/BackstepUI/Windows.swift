#if os(macOS)
import AppKit
import Backstep
import SwiftUI

/// Screens in windows of their own, each a program's screen drawn natively, kept until it's
/// closed.
@MainActor
public enum Windows {
  private static var open: [NSWindow: Screen] = [:]
  private static var clicks: Any?

  /// A click off a field being typed in ends its typing, as the web's does, so the field runs its
  /// on-submit, or its on-cancel if nothing changed. AppKit leaves a field typed in until another
  /// takes the keys, so a click on a pane's empty space would otherwise leave it as it was.
  private static func clickingOff() {
    guard clicks == nil else { return }
    clicks = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { event in
      guard let window = event.window, let editor = window.firstResponder as? NSTextView,
        // a field's, not a code editor's, which keeps the keys until another takes them
        editor.isFieldEditor, let field = editor.delegate as? NSView
      else { return event }
      let hit = window.contentView?.hitTest(event.locationInWindow)
      if let hit, hit.isDescendant(of: field) { return event }
      // after the click's done, unless it gave the keys to something else, e.g. another field
      DispatchQueue.main.async {
        if window.firstResponder === editor { window.makeFirstResponder(nil) }
      }
      return event
    }
  }

  /// How many are open, e.g. none, when an app opens its home again
  public static var count: Int { open.count }

  /// Opens a program's screen in a window, e.g. the browser, Browser.Browser.view, with params,
  /// e.g. path=Todo.Todo.toggle, and brings it forward.
  public static func open(programs: Programs, program: String, screen path: String, params: [String: Any] = [:]) {
    open(connection: Local(programs: programs, program: program), screen: path, params: params)
  }

  /// Opens a screen of the program a connection reaches, e.g. one the launcher's service serves.
  /// It opens at a size until its user resizes it, e.g. smaller for a home than a browser. A
  /// welcome window is plain: its screen goes up to its top edge, and it can be closed only, not
  /// resized. A window given a size opens at it until its user resizes it, then where they left it,
  /// until it asks for another. One that fits what it shows opens once it's drawn, at its ideal
  /// size, e.g. a preview of a fragment, centered each time.
  public static func open(
    connection: Connection, screen path: String, params: [String: Any] = [:],
    size: NSSize? = nil, plain: Bool = false, fits: Bool = false
  ) {
    clickingOff()
    let program = connection.program
    // remembered under the size it asks for, so a new size, e.g. a screen's own changed in its
    // code, starts fresh, and a resize by its user is kept until then
    let remembered = size.map { "\(program) \(path) \(Int($0.width))x\(Int($0.height))" } ?? "\(program) \(path)"
    let asked = size
    let size = size ?? NSSize(width: 1100, height: 700)
    let screen = Screen(connection: connection, path: path, params: params)
    let window = NSWindow(
      contentRect: NSRect(origin: .zero, size: size),
      styleMask: plain ? [.titled, .closable, .fullSizeContentView] : [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered, defer: false)
    window.title = program
    window.subtitle = path
    window.isReleasedWhenClosed = false
    // sized by its user, not by what it shows, e.g. a long text
    let hosting = NSHostingView(rootView: ScreenView(screen: screen, plain: plain))
    hosting.sizingOptions = []
    // its toolbar part as the window's own, in its title bar
    hosting.sceneBridgingOptions = [.toolbars, .title]
    // compact, unless its toolbar part is large, e.g. the browser's, which its title bar sets
    window.toolbarStyle = .unifiedCompact
    window.titleVisibility = .hidden
    window.contentView = hosting
    if plain {
      window.titlebarAppearsTransparent = true
      window.isMovableByWindowBackground = true
      window.standardWindowButton(.miniaturizeButton)?.isHidden = true
      window.standardWindowButton(.zoomButton)?.isHidden = true
    }
    window.contentMinSize = NSSize(width: min(480, size.width), height: min(320, size.height))
    // where its user left it, at the size it asks for until they resize it, unless it's plain,
    // which opens centered at its size each time
    // where its user left it, if they've resized one asking for this size before
    let restored = !plain && !fits && window.setFrameUsingName(remembered)
    if !plain && !fits { window.setFrameAutosaveName(remembered) }
    if window.frame.origin == .zero { window.center() }
    open[window] = screen
    // after the effects before it, e.g. the window it asked for
    screen.close = { [weak window] in DispatchQueue.main.async { window?.performClose(nil) } }
    // its theme's appearance, e.g. dark for Browser.Theme with the viewer's appearance=dark, or
    // the system's
    screen.appear = { [weak window] appearance in
      let wanted = appearance == "light" ? NSAppearance(named: .aqua) : appearance == "dark" ? NSAppearance(named: .darkAqua) : nil
      if window?.appearance != wanted { window?.appearance = wanted }
    }
    // its content at a size, its top-left kept where it is, and kept on its display, e.g. an
    // iPad's taller than a laptop's, which its screen then fits to
    // with no size, it fits what it shows: its ideal size, e.g. a fragment's in a preview, at
    // least a small window's and no bigger than its display
    // its room below its toolbar at a size, or with none, what it shows, e.g. a preview's;
    // asked for by its screen, or once it's first drawn, at the size it opened at
    let place = { [weak window, weak hosting] (asked: CGSize?, opening: Bool) in
      guard let window, let hosting else { return }
      // sized by its screen now, not its user, so its frame isn't remembered as theirs: the next
      // window asking for the size it opened at starts at it again, e.g. a preview at a phone's
      if !opening, !window.frameAutosaveName.isEmpty {
        NSWindow.removeFrame(usingName: remembered)
        window.setFrameAutosaveName("")
      }
      let room = (window.screen ?? NSScreen.main)?.visibleFrame.size ?? CGSize(width: 1440, height: 900)
      // its title bar and its toolbar, which a unified toolbar takes from its content, so the room
      // left below them is the size asked for, e.g. a phone's, with nothing around what's drawn
      let chrome = chromeOf(window)
      var size: CGSize
      if let asked {
        // too big for its display, e.g. an iPad's on a laptop, scaled down whole, so what's drawn
        // at that size fills it
        let scale = min(1, room.width / asked.width, (room.height - chrome.height) / asked.height)
        size = CGSize(width: asked.width * scale, height: asked.height * scale)
      } else {
        size = idealSize(of: hosting)
        size = CGSize(
          width: min(max(size.width, 420), room.width), height: min(max(size.height, 160), room.height - chrome.height))
      }
      window.contentMinSize = NSSize(
        width: min(window.contentMinSize.width, size.width), height: min(window.contentMinSize.height, size.height))
      var frame = NSRect(origin: .zero, size: CGSize(width: size.width + chrome.width, height: size.height + chrome.height))
      // one not yet shown, fitting what it first drew, opens centered at it
      if !window.isVisible {
        window.setFrame(frame, display: false)
        window.center()
        window.makeKeyAndOrderFront(nil)
        return
      }
      frame.origin = NSPoint(x: window.frame.minX, y: window.frame.maxY - frame.height)
      if let display = window.screen { frame = window.constrainFrameRect(frame, to: display) }
      window.setFrame(frame, display: true, animate: !opening)
    }
    screen.resize = { place($0, false) }
    screen.fitsWhenDrawn = fits
    // given a size, the room below its toolbar made that size once it's drawn, when its toolbar's
    // there, unless its user's resized it before
    if let size = asked, !restored {
      screen.drawn = { place(size, true) }
    }

    NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) {
      note in
      MainActor.assumeIsolated {
        guard let closing = note.object as? NSWindow else { return }
        open.removeValue(forKey: closing)?.stop()
      }
    }

    screen.start()
    NSApp.activate(ignoringOtherApps: true)
    if fits {
      // shown once it's fit what it draws, or after a moment if it never does, e.g. it failed
      DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak window] in
        if let window, !window.isVisible { window.makeKeyAndOrderFront(nil) }
      }
    } else {
      window.makeKeyAndOrderFront(nil)
    }
  }

  /// A window's frame beyond the room its screen has: its title bar and toolbar
  private static func chromeOf(_ window: NSWindow) -> CGSize {
    let layout = window.contentLayoutRect.size
    return CGSize(width: window.frame.width - layout.width, height: window.frame.height - layout.height)
  }

  /// What a window's screen asks for, laid out at no size given: its parts' ideal size, e.g. a
  /// text's on one line. It's sized by its user otherwise, so it's asked for only this once.
  private static func idealSize(of hosting: NSHostingView<ScreenView>) -> CGSize {
    hosting.sizingOptions = [.intrinsicContentSize]
    hosting.invalidateIntrinsicContentSize()
    hosting.layoutSubtreeIfNeeded()
    let size = hosting.intrinsicContentSize
    hosting.sizingOptions = []
    return size
  }

  /// Each open window, drawn to a PNG in a folder, e.g. 1.png, by the app itself, so seeing
  /// how it looks needs no screen recording, e.g. when working on its themes
  public static func snapshot(to folder: URL) {
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    for (place, window) in open.keys.sorted(by: { $0.windowNumber < $1.windowNumber }).enumerated() {
      guard let view = window.contentView?.superview ?? window.contentView,
        let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)
      else { continue }
      view.cacheDisplay(in: view.bounds, to: bitmap)
      try? bitmap.representation(using: .png, properties: [:])?
        .write(to: folder.appendingPathComponent("\(place + 1).png"))

      // and each scroll view's layout, e.g. its ruler beside its text
      var lines: [String] = []
      func walk(_ view: NSView) {
        if let scroll = view as? NSScrollView {
          lines.append("scroll \(scroll.frame) clip \(scroll.contentView.frame) bounds \(scroll.contentView.bounds)")
          lines.append("  ruler \(scroll.verticalRulerView.map { "\($0.frame) visible \(scroll.rulersVisible)" } ?? "none")")
          lines.append("  document \(scroll.documentView?.frame ?? .zero)")
        }
        view.subviews.forEach(walk)
      }
      walk(view)
      try? lines.joined(separator: "\n").write(
        to: folder.appendingPathComponent("\(place + 1).txt"), atomically: true, encoding: .utf8)
    }
  }
}
#endif
