import AppKit
import Backstep
import ServiceManagement
import UniformTypeIdentifiers
import UserNotifications

// the Desktop package's callouts on macOS, as Desktop.Platform.macos declares: the tray an
// NSStatusItem, the workspace NSWorkspace and NSOpenPanel, login items SMAppService, and
// notifications UNUserNotificationCenter
extension Launcher {
  static let agentPlist = "dev.backstep.launcher.plist"

  func desktop() -> [String: HostFunction] {
    [
      "Desktop.Tray.update": { [unowned self] call in
        await MainActor.run {
          if let badge = call["badge"] as? String { tray.badge = badge }
          if let tooltip = call["tooltip"] as? String { tray.item.button?.toolTip = tooltip }
          if let icon = call["icon"] as? String { tray.icon = icon }
          tray.draw()
        }
        return nil
      },
      "Desktop.Window.open": { [unowned self] call in
        let program = call["program"] as? String ?? ""
        let screen = call["screen"] as? String ?? "Browser.Browser.view"
        let params = call["params"] as? [String: Any] ?? [:]
        // drawn by the browser app, not this service; without one, e.g. from swift run, it answers
        // false, and the launcher's code opens it on the web
        guard Self.browserApp != nil else { return false }
        await MainActor.run { show(program: program, screen: screen, params: params) }
        return true
      },
      "Desktop.Workspace.open": { call in
        await MainActor.run {
          if let url = (call["url"] as? String).flatMap(URL.init(string:)) {
            NSWorkspace.shared.open(url)
          } else if let file = call["file"] as? String {
            NSWorkspace.shared.open(URL(fileURLWithPath: file))
          }
        }
        return nil
      },
      "Desktop.Workspace.choose": { call in
        await MainActor.run {
          NSApp.activate(ignoringOtherApps: true)
          let panel = NSOpenPanel()
          panel.message = call["prompt"] as? String ?? ""
          panel.canChooseDirectories = false
          if let ext = call["extension"] as? String, let type = UTType(filenameExtension: ext) {
            panel.allowedContentTypes = [type]
          }
          return panel.runModal() == .OK ? panel.url?.path : nil
        }
      },
      "Desktop.Login.register": { _ in
        do {
          try SMAppService.agent(plistName: Self.agentPlist).register()
        } catch {
          throw BackstepError("Desktop.LoginUnavailable", cause: ["error": "\(error)"])
        }
        return nil
      },
      "Desktop.Login.unregister": { _ in
        try? await SMAppService.agent(plistName: Self.agentPlist).unregister()
        return nil
      },
      "Desktop.Login.status": { _ in
        switch SMAppService.agent(plistName: Self.agentPlist).status {
        case .enabled: "registered"
        case .requiresApproval: "needs approval"
        case .notFound: "unavailable"
        default: "unregistered"
        }
      },
      "Desktop.Notifications.send": { call in
        // only an app bundle can post them, e.g. not swift run
        guard Bundle.main.bundleIdentifier != nil else {
          print("notification: \(call["title"] ?? "") \(call["body"] ?? "")")
          return nil
        }
        let center = UNUserNotificationCenter.current()
        _ = try? await center.requestAuthorization(options: [.alert, .sound])
        let content = UNMutableNotificationContent()
        content.title = call["title"] as? String ?? ""
        content.body = call["body"] as? String ?? ""
        if let url = call["url"] as? String { content.userInfo = ["url": url] }
        try? await center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
        return nil
      },
    ]
  }
}

/// The launcher's tray: an NSStatusItem whose menu is the launcher's `(menu)` slot, drawn from the
/// Desktop.Items it answers each time it's clicked, and the host's own way back after them.
@MainActor
final class Tray: NSObject, NSMenuDelegate {
  let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  unowned let launcher: Launcher
  var icon = "backstep"
  var badge = ""
  // the menu slot's path, e.g. Launcher.Tray.menu
  var menuPath = ""
  // holding Option when it opened: choosing an item opens the browser at its source
  var developer = false

  init(launcher: Launcher) {
    self.launcher = launcher
    super.init()
    item.button?.target = self
    item.button?.action = #selector(clicked)
    draw()
  }

  func draw() {
    item.button?.image =
      icon == "backstep" ? Self.logo : NSImage(systemSymbolName: icon, accessibilityDescription: "Backstep")
    item.button?.imagePosition = .imageLeading
    item.button?.title = badge.isEmpty ? "" : " \(badge)"
  }

  /// Backstep's logo in the menu bar: its two carets, as web/images/backstep.svg draws them on
  /// its 1024 square, without the tile, in the menu bar's own color, as a template image
  static let logo: NSImage = {
    let carets: [[CGPoint]] = [
      [(586.2, 268.0), (505.8, 268.0), (287.8, 512.0), (505.8, 756.0), (586.2, 756.0), (368.2, 512.0)],
      [(736.2, 268.0), (655.8, 268.0), (437.8, 512.0), (655.8, 756.0), (736.2, 756.0), (518.2, 512.0)],
    ].map { $0.map { CGPoint(x: $0.0, y: $0.1) } }
    let size = NSSize(width: 18, height: 18)
    let image = NSImage(size: size, flipped: true) { _ in
      // the carets' 448 by 488 box, a little inside the image's height, centered
      let scale: CGFloat = 15 / 488
      let left: CGFloat = (size.width - 448.5 * scale) / 2 - 287.8 * scale
      let top: CGFloat = (size.height - 488 * scale) / 2 - 268 * scale
      NSColor.black.setFill()
      for caret in carets {
        let path = NSBezierPath()
        for (i, point) in caret.enumerated() {
          let at = NSPoint(x: left + point.x * scale, y: top + point.y * scale)
          if i == 0 { path.move(to: at) } else { path.line(to: at) }
        }
        path.close()
        path.fill()
      }
      return true
    }
    image.isTemplate = true
    image.accessibilityDescription = "Backstep"
    return image
  }()

  @objc func clicked() {
    developer = NSEvent.modifierFlags.contains(.option)
    Task {
      let menu = await build()
      menu.delegate = self
      item.menu = menu
      item.button?.performClick(nil)
    }
  }

  func menuDidClose(_ menu: NSMenu) { item.menu = nil }

  // the launcher's menu as it answers it now, then the way back, which runs none of its code
  func build() async -> NSMenu {
    let menu = NSMenu()
    menu.autoenablesItems = false
    if developer {
      let note = NSMenuItem(title: "Developer Mode: choose an item to browse it", action: nil, keyEquivalent: "")
      note.isEnabled = false
      menu.addItem(note)
      menu.addItem(.separator())
    }
    do {
      let answers = try await launcher.programs.dispatch("launcher", "Desktop.MenuOpened", ["menu": menuPath])
      let items = (answers.first as? [String: Any])?["items"] as? [[String: Any]] ?? []
      for entry in items { menu.addItem(self.entry(entry)) }
    } catch {
      let failed = NSMenuItem(title: "The launcher's menu failed: \((error as? BackstepError)?.message ?? "\(error)")", action: nil, keyEquivalent: "")
      failed.isEnabled = false
      menu.addItem(failed)
    }
    if menu.items.count > 0 { menu.addItem(.separator()) }
    for way in launcher.wayBack() { menu.addItem(way) }
    return menu
  }

  // a Desktop.Item as an NSMenuItem: a divider, a submenu, or an item that dispatches Desktop.ItemChosen
  func entry(_ entry: [String: Any]) -> NSMenuItem {
    let kind = entry["kind"] as? String ?? "item"
    if kind == "divider" { return .separator() }
    let item = NSMenuItem(title: entry["label"] as? String ?? "", action: nil, keyEquivalent: "")
    item.isEnabled = (entry["enabled"] as? Bool) ?? true
    item.state = (entry["checked"] as? Bool) == true ? .on : .off
    if let shortcut = entry["shortcut"] as? String, let key = shortcut.split(separator: "+").last {
      item.keyEquivalent = String(key).lowercased()
      item.keyEquivalentModifierMask = shortcut.contains("mod") ? .command : []
    }
    if kind == "menu" {
      let submenu = NSMenu()
      submenu.autoenablesItems = false
      for child in entry["children"] as? [[String: Any]] ?? [] { submenu.addItem(self.entry(child)) }
      item.submenu = submenu
      return item
    }
    item.representedObject = entry
    item.target = self
    item.action = #selector(chose(_:))
    return item
  }

  @objc func chose(_ item: NSMenuItem) {
    guard let entry = item.representedObject as? [String: Any] else { return }
    if developer, let source = entry["source"] as? [String: Any] {
      return launcher.browse(path: source["path"] as? String ?? "", line: source["line"] as? Int)
    }
    guard let action = entry["action"] as? [String: Any] else { return }
    let event: [String: Any] = [
      "menu": menuPath, "action": action["id"] as? String ?? "", "bindings": action["bindings"] ?? [:],
    ]
    Task.detached { [launcher] in
      _ = try? await launcher.programs.dispatch("launcher", "Desktop.ItemChosen", event)
    }
  }
}
