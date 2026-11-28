import AppKit
import Backstep
import BackstepUI

// Backstep.app: the browser, a Dock app of its own. It opens to the launcher's home,
// Launcher.Home.view, to choose a project. It draws each program's screens natively, in
// windows of their own, and talks to Backstep Service over HTTP, as the web renderer does. The
// service keeps the programs running. This app starts it if it isn't running, from inside this
// app, where it's a login item. A backstep: URL opens a screen, e.g. from the service's menu:
//
//   backstep://open?program=todo&screen=Browser.Browser.view&path=Todo.Todo.toggle
//
//   swift run BackstepBrowser [--port 8787]

@MainActor
final class Browser: NSObject, NSApplicationDelegate {
  // the service, at its port, e.g. 127.0.0.1:8787
  let base: URL = {
    let arguments = CommandLine.arguments
    if let flag = arguments.firstIndex(of: "--port"), flag + 1 < arguments.count, let port = Int(arguments[flag + 1]) {
      UserDefaults.standard.set(port, forKey: "port")
    }
    let port = UserDefaults.standard.integer(forKey: "port")
    return URL(string: "http://127.0.0.1:\(port == 0 ? 8787 : port)/")!
  }()

  var started = false
  // backstep: URLs that came before the service answered
  var waiting: [URL] = []

  func applicationWillFinishLaunching(_ notification: Notification) {
    NSApp.mainMenu = mainMenu()
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    Fonts.register(folder: Self.fonts)
    listenForSnapshots()
    Task {
      guard await serviceStarted() else {
        let alert = NSAlert()
        alert.messageText = "Backstep Service isn't running"
        alert.informativeText = "Nothing answered at \(base.absoluteString). Start it from the menu bar, then open Backstep again."
        alert.runModal()
        NSApp.terminate(nil)
        return
      }
      started = true
      if waiting.isEmpty { home() }
      for url in waiting { open(url) }
      waiting = []
    }
  }

  // reopened from the Dock with no windows: home again
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    if started, Windows.count == 0 { home() }
    return true
  }

  func application(_ application: NSApplication, open urls: [URL]) {
    guard started else { return waiting.append(contentsOf: urls) }
    for url in urls { open(url) }
  }

  func connection(_ program: String) -> Remote { Remote(base: base, program: program) }

  func home() {
    Windows.open(connection: connection("launcher"), screen: "Launcher.Home.view", size: NSSize(width: 780, height: 460), plain: true)
  }

  // e.g. backstep://open?program=todo&screen=Browser.Browser.view&path=Todo.Todo, its other
  // query items the screen's params
  func open(_ url: URL) {
    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    var params: [String: Any] = [:]
    for item in items { params[item.name] = item.value ?? "" }
    let program = params.removeValue(forKey: "program") as? String ?? "launcher"
    let screen = params.removeValue(forKey: "screen") as? String ?? "Browser.Browser.view"
    Windows.open(connection: connection(program), screen: screen, params: params)
  }

  // the service answering, started from inside this app if it isn't, waited for up to 20 seconds
  func serviceStarted() async -> Bool {
    let launcher = connection("launcher")
    if await launcher.reachable() { return true }
    let service = Bundle.main.bundleURL.appendingPathComponent("Contents/Library/LoginItems/Backstep Service.app")
    if FileManager.default.fileExists(atPath: service.path) {
      let configuration = NSWorkspace.OpenConfiguration()
      configuration.activates = false
      _ = try? await NSWorkspace.shared.openApplication(at: service, configuration: configuration)
    }
    for _ in 0..<40 {
      try? await Task.sleep(for: .milliseconds(500))
      if await launcher.reachable() { return true }
    }
    return false
  }

  // the fonts a theme can name, e.g. the browser's Lexend: bundled in the app, or this repo's
  static var fonts: URL {
    if let bundled = Bundle.main.resourceURL?.appendingPathComponent("fonts"),
      FileManager.default.fileExists(atPath: bundled.path)
    {
      return bundled
    }
    return URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("web/fonts")
  }

  // for working on how it looks: SIGUSR1 writes each window to /tmp/backstep-snapshots, and
  // SIGUSR2 opens the launcher's browser at the path in /tmp/backstep-snapshots/open, in the
  // appearance in /tmp/backstep-snapshots/appearance, light or dark
  var signals: [DispatchSourceSignal] = []

  func listenForSnapshots() {
    let folder = URL(fileURLWithPath: "/tmp/backstep-snapshots")
    for (number, handle) in [
      (SIGUSR1, { Windows.snapshot(to: folder) }),
      (SIGUSR2, { [unowned self] in
        let path = (try? String(contentsOf: folder.appendingPathComponent("open"), encoding: .utf8))?
          .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        // and in light or dark, as /tmp/backstep-snapshots/appearance says, else as the system is
        let appearance = (try? String(contentsOf: folder.appendingPathComponent("appearance"), encoding: .utf8))?
          .trimmingCharacters(in: .whitespacesAndNewlines)
        NSApp.appearance = appearance == "light" ? NSAppearance(named: .aqua) : appearance == "dark" ? NSAppearance(named: .darkAqua) : nil
        Windows.open(connection: connection("launcher"), screen: "Browser.Browser.view", params: ["path": path])
      }),
    ] as [(Int32, @MainActor () -> Void)] {
      signal(number, SIG_IGN)
      let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
      source.setEventHandler { MainActor.assumeIsolated { handle() } }
      source.resume()
      signals.append(source)
    }
  }

  // the app's menus: quitting, closing a window, editing text, and its windows
  func mainMenu() -> NSMenu {
    let main = NSMenu()
    func submenu(_ title: String, _ items: [NSMenuItem]) -> NSMenuItem {
      let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
      let menu = NSMenu(title: title)
      items.forEach(menu.addItem)
      item.submenu = menu
      return item
    }
    func item(_ title: String, _ action: Selector?, _ key: String, _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
      let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
      item.keyEquivalentModifierMask = modifiers
      return item
    }
    let home = item("Home", #selector(openHome), "0", [.command, .shift])
    home.target = self
    main.addItem(
      submenu(
        "Backstep",
        [
          item("About Backstep", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
          .separator(),
          item("Hide Backstep", #selector(NSApplication.hide(_:)), "h"),
          item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
          item("Show All", #selector(NSApplication.unhideAllApplications(_:)), ""),
          .separator(),
          item("Quit Backstep", #selector(NSApplication.terminate(_:)), "q"),
        ]))
    main.addItem(submenu("File", [home, item("Close Window", #selector(NSWindow.performClose(_:)), "w")]))
    main.addItem(
      submenu(
        "Edit",
        [
          item("Undo", Selector(("undo:")), "z"),
          item("Redo", Selector(("redo:")), "z", [.command, .shift]),
          .separator(),
          item("Cut", #selector(NSText.cut(_:)), "x"),
          item("Copy", #selector(NSText.copy(_:)), "c"),
          item("Paste", #selector(NSText.paste(_:)), "v"),
          item("Select All", #selector(NSText.selectAll(_:)), "a"),
        ]))
    let window = submenu(
      "Window",
      [
        item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
        item("Zoom", #selector(NSWindow.performZoom(_:)), ""),
        .separator(),
        item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:)), ""),
      ])
    NSApp.windowsMenu = window.submenu
    main.addItem(window)
    return main
  }

  @objc func openHome() { home() }
}

MainActor.assumeIsolated {
  let app = NSApplication.shared
  app.setActivationPolicy(.regular)
  let browser = Browser()
  app.delegate = browser
  app.run()
}
