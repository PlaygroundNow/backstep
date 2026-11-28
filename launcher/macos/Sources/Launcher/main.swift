import AppKit
import ServiceManagement
import Backstep

// Backstep Service hosts the launcher, a Backstep program, launcher/launcher.kdl, and draws its
// tray. It keeps every program running, serves them, and holds the settings and the debugging
// that run none of the launcher's code. The browser app, Backstep.app, draws screens. The service
// is a login item inside it, and hands it a screen by a backstep: URL. Everything the service does
// is the launcher's code. This only boots it, carries its events and answers its callouts. It
// reads the launcher and the core from its source: a folder given as --source, e.g. this repo,
// kept for next time, or else the copy bundled in the app.
//
//   swift run BackstepService --source ~/Documents/self/backstep

final class Launcher: NSObject, NSApplicationDelegate, @unchecked Sendable {
  var programs: Programs!
  var tray: Tray!
  // the folder with core/, launcher/ and web/, e.g. this repo
  var source: URL!
  // whether Rebuild and Restart is building, so the menu says so and it's not started twice
  var rebuilding = false

  static var bundled: URL? {
    Bundle.main.resourceURL.map { $0.appendingPathComponent("source") }
      .flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil }
  }

  // the launcher's own database, wherever its source is, so its projects outlive a change of source
  static var data: URL {
    FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("Backstep")
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    // one launcher at a time, and launchd's wins. If it started at login, or was just registered by
    // "Start at Login", it quits any other, e.g. the one opened from Finder that registered it, so
    // it's the one launchd keeps running. Any other quits if one's already running
    let others = NSRunningApplication.runningApplications(withBundleIdentifier: Bundle.main.bundleIdentifier ?? "")
      .filter { $0 != NSRunningApplication.current }
    if !others.isEmpty {
      guard ProcessInfo.processInfo.environment["XPC_SERVICE_NAME"] == "dev.backstep.launcher" else {
        exit(0)
      }
      for other in others { other.terminate() }
      // its port and folders free before this one takes them
      let deadline = Date().addingTimeInterval(5)
      while others.contains(where: { !$0.isTerminated }), Date() < deadline {
        RunLoop.current.run(until: Date().addingTimeInterval(0.1))
      }
      for other in others where !other.isTerminated { other.forceTerminate() }
    }

    // opened while it starts at login, but launchd's isn't running, e.g. quit, or the app rebuilt,
    // which an ad-hoc signature's registration doesn't survive. It registers again, so launchd starts
    // its own, which quits this one
    let launchedByLaunchd = ProcessInfo.processInfo.environment["XPC_SERVICE_NAME"] == "dev.backstep.launcher"
    let agent = SMAppService.agent(plistName: Self.agentPlist)
    if !launchedByLaunchd, agent.status == .enabled {
      Task {
        try? await agent.unregister()
        if (try? agent.register()) != nil {
          // launchd's quits this one; if it doesn't come, this one runs after all
          try? await Task.sleep(for: .seconds(10))
        }
        await MainActor.run { self.launch() }
      }
      return
    }
    launch()
  }

  @MainActor
  func launch() {
    let arguments = CommandLine.arguments
    if let flag = arguments.firstIndex(of: "--source"), flag + 1 < arguments.count {
      UserDefaults.standard.set(URL(fileURLWithPath: arguments[flag + 1]).standardizedFileURL.path, forKey: "source")
    }
    tray = Tray(launcher: self)
    Task { await start() }
  }

  // boots the launcher from its source, tells it the host started, and finds its tray
  func start() async {
    let saved = UserDefaults.standard.string(forKey: "source").map(URL.init(fileURLWithPath:))
    source = saved ?? Self.bundled ?? URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
    let bundledRuntime = Bundle.main.resourceURL?.appendingPathComponent("runtime.js")
    programs = Programs(
      core: source.appendingPathComponent("core"),
      web: source.appendingPathComponent("web"),
      runtime: bundledRuntime.flatMap { FileManager.default.fileExists(atPath: $0.path) ? $0 : nil })
    programs.onFailure = { [weak self] name, _, error in
      Task { @MainActor in
        self?.tray.badge = "!"
        self?.tray.item.button?.toolTip = "\(name) failed: \(error.message)"
        self?.tray.draw()
      }
    }

    let problems = await programs.boot(
      name: "launcher", entry: source.appendingPathComponent("launcher/launcher.kdl").path,
      extra: desktop(), capabilities: true, data: Self.data, replacing: true)
    if let problems {
      print("the launcher doesn't boot: \(problems)")
      await MainActor.run {
        tray.badge = "!"
        tray.item.button?.toolTip = "The launcher doesn't boot"
        tray.draw()
      }
      return
    }

    // its tray: the first ref linking Desktop.Tray, its menu slot, icon and tooltip
    let found = try? await programs.run(
      "launcher",
      """
      let tray = Desktop.Tray linkedBy first
      Index.Ref new path: tray path icon: tray.icon tooltip: tray.tooltip
      """) as? [String: Any]
    await MainActor.run {
      tray.menuPath = "\(found?["path"] as? String ?? "Launcher.Tray").menu"
      tray.icon = found?["icon"] as? String ?? "backstep"
      tray.item.button?.toolTip = found?["tooltip"] as? String
      tray.badge = ""
      tray.draw()
    }
    do {
      try await programs.dispatch("launcher", "Host.Launched")
    } catch {
      print("the launcher failed to start: \(error)")
    }
  }

  // the browser at a path in the launcher, e.g. a menu item's source
  @MainActor
  func browse(path: String, line: Int?) {
    var params: [String: Any] = ["path": path]
    if let line { params["line"] = "\(line)" }
    show(program: "launcher", screen: "Browser.Browser.view", params: params)
  }

  // the browser app, Backstep.app, which this is a login item inside, else the one installed
  static var browserApp: URL? {
    let outer = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    if outer.pathExtension == "app" { return outer }
    return NSWorkspace.shared.urlForApplication(withBundleIdentifier: "dev.backstep.app")
  }

  // a program's screen, handed to the browser app by its backstep: URL, e.g.
  // backstep://open?program=todo&screen=Browser.Browser.view&path=Todo.Todo, or with no app, e.g.
  // from swift run, the web renderer's page in the default web browser
  @MainActor
  func show(program: String, screen: String, params: [String: Any]) {
    let query = params.map { URLQueryItem(name: $0.key, value: "\($0.value)") }
    var link = URLComponents()
    link.scheme = "backstep"
    link.host = "open"
    link.queryItems = [URLQueryItem(name: "program", value: program), URLQueryItem(name: "screen", value: screen)] + query
    if let app = Self.browserApp, let url = link.url {
      NSWorkspace.shared.open([url], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration())
      return
    }
    var web = URLComponents()
    web.scheme = "http"
    web.host = "\(program).localhost"
    web.port = Int(programs?.server.ports.first ?? 8787)
    web.path = "/ui/\(screen)"
    web.queryItems = query.isEmpty ? nil : query
    if let url = web.url { NSWorkspace.shared.open(url) }
  }

  // the items the host adds after the launcher's own, which run none of its code, so a launcher
  // edited into a menu that fails still has a way back
  @MainActor
  func wayBack() -> [NSMenuItem] {
    var items: [NSMenuItem] = []
    items.append(
      menuItem("Open Backstep") {
        guard let app = Self.browserApp else { return }
        NSWorkspace.shared.openApplication(at: app, configuration: NSWorkspace.OpenConfiguration())
      })
    items.append(.separator())
    // the launcher's failures, each by when it was written and opened as its file, read by no
    // code, since the launcher's code may be what fails
    let failures = (programs?.failureFiles("launcher") ?? []).prefix(10)
    if !failures.isEmpty {
      let submenu = NSMenu()
      let shown = DateFormatter()
      shown.dateFormat = "MMM d, HH:mm:ss"
      for file in failures {
        let written = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
        submenu.addItem(menuItem(written.map { shown.string(from: $0) } ?? file.lastPathComponent) { NSWorkspace.shared.open(file) })
      }
      let parent = NSMenuItem(title: "Launcher Failures", action: nil, keyEquivalent: "")
      parent.submenu = submenu
      items.append(parent)
    }
    let from = NSMenuItem(title: "Launcher from \(source?.path ?? "nowhere")", action: nil, keyEquivalent: "")
    from.isEnabled = false
    items.append(from)
    items.append(menuItem("Restart the Launcher") { Task { await self.start() } })
    // the app built again from its source folder, e.g. this repo, then reopened, for a change to
    // the runtime, the renderers or the Swift host, which a commit doesn't reload
    if let source, FileManager.default.fileExists(atPath: source.appendingPathComponent("launcher/macos/build.sh").path) {
      let rebuild = menuItem(rebuilding ? "Rebuilding Backstep…" : "Rebuild and Restart Backstep") { self.rebuild(from: source) }
      rebuild.isEnabled = !rebuilding
      items.append(rebuild)
    }
    items.append(
      menuItem("Use Source Folder…") {
        NSApp.activate(ignoringOtherApps: true)
        let panel = NSOpenPanel()
        panel.message = "A folder with core/ and launcher/, e.g. the Backstep repo"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        guard panel.runModal() == .OK, let url = panel.url else { return }
        UserDefaults.standard.set(url.path, forKey: "source")
        Task { await self.start() }
      })
    if Self.bundled != nil, UserDefaults.standard.string(forKey: "source") != nil {
      items.append(
        menuItem("Use the Bundled Launcher") {
          UserDefaults.standard.removeObject(forKey: "source")
          Task { await self.start() }
        })
    }
    items.append(.separator())
    items.append(menuItem("Quit Backstep", key: "q") { NSApp.terminate(nil) })
    return items
  }

  /// Builds the app again by its build.sh, logging to build/rebuild.log, then quits the browser
  /// and this service, and opens the new app, which starts its service. A build that fails opens
  /// its log and changes nothing.
  @MainActor
  func rebuild(from source: URL) {
    guard !rebuilding else { return }
    rebuilding = true
    let folder = source.appendingPathComponent("launcher/macos")
    let log = folder.appendingPathComponent("build/rebuild.log")
    Task.detached {
      try? FileManager.default.createDirectory(at: log.deletingLastPathComponent(), withIntermediateDirectories: true)
      FileManager.default.createFile(atPath: log.path, contents: nil)
      let output = try? FileHandle(forWritingTo: log)
      // a login shell, for npm and swift on its PATH
      let build = Process()
      build.executableURL = URL(fileURLWithPath: "/bin/zsh")
      build.arguments = ["-lc", "./build.sh"]
      build.currentDirectoryURL = folder
      build.standardOutput = output
      build.standardError = output
      let built: Bool
      do {
        try build.run()
        build.waitUntilExit()
        built = build.terminationStatus == 0
      } catch {
        built = false
      }
      try? output?.close()

      await MainActor.run {
        self.rebuilding = false
        guard built else {
          NSWorkspace.shared.open(log)
          return
        }
        // once this service has quit, the new app, which starts the new service, from a session
        // of its own, so launchd, which stops this service's process group, leaves it running
        let app = folder.appendingPathComponent("build/Backstep.app").path
        let pid = ProcessInfo.processInfo.processIdentifier
        let reopen = Process()
        reopen.executableURL = URL(fileURLWithPath: "/usr/bin/perl")
        reopen.arguments = [
          "-e", "use POSIX; POSIX::setsid(); exec @ARGV", "/bin/sh", "-c",
          "while kill -0 \(pid) 2>/dev/null; do sleep 0.2; done; open '\(app)'",
        ]
        try? reopen.run()
        for browser in NSRunningApplication.runningApplications(withBundleIdentifier: "dev.backstep.app") {
          browser.terminate()
        }
        NSApp.terminate(nil)
      }
    }
  }

  @MainActor
  func menuItem(_ title: String, key: String = "", _ action: @escaping () -> Void) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: #selector(Action.run), keyEquivalent: key)
    let target = Action(action)
    item.target = target
    item.representedObject = target
    return item
  }
}

final class Action: NSObject {
  let action: () -> Void
  init(_ action: @escaping () -> Void) { self.action = action }
  @objc func run() { action() }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let launcher = Launcher()
app.delegate = launcher
app.run()
