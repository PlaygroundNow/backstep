import Backstep
import Foundation
#if os(macOS)
import AppKit
#endif
import SwiftUI

/// A screen drawn natively, by UI.Renderer.macos's side of the protocol. It sends UI.Opened with
/// its params, draws the UI.Screen it gets, holds its state, and sets a part's binds as the user
/// types. It sends UI.Acted for an action with the state it holds. On a UI.Redraw, e.g. after a
/// commit, it sends UI.Opened again with that state. It talks to its program by its
/// `Connection`: in this process, by `Programs`, or over HTTP, as the web renderer does.
@MainActor
public final class Screen: ObservableObject {
  public let connection: Connection
  /// The program it's drawn from, by name, e.g. todo
  public var program: String { connection.program }
  /// Its path, e.g. Browser.Browser.view
  public let path: String
  let params: [String: Any]

  @Published var parts: [Part] = []
  @Published var theme = Theme()
  // each pane's width the user's dragged it to, by its key, kept for this screen across launches
  @Published var widths: [String: CGFloat] = [:]
  @Published var failure: String?
  // the screen it's drawing: its path, or UI.Failure.view once it's failed
  private var drawing: String
  // the failure file it drew UI.Failure.view for, which a UI.Resolved for it draws over
  private var failedFile: String?
  // its own actions, by event, e.g. on-hover and on-click, each with the keys it's for
  var actions: [String: [String: Any]] = [:]
  // its layers: those at a corner, drawn over it, and those over a part, by its at
  @Published var cornerLayers: [Part] = []
  @Published var layersOver: [String: [Part]] = [:]
  // whether the keys its on-click takes are held, so a button that's off can still be clicked
  @Published var taking = false
  // the parts the pointer's in, by at, the innermost the one hovered; not published, so moving
  // the pointer draws nothing again
  var pointedAt: [String: Part] = [:]
  // the keys held, and the hovered part's at last sent to on-hover, and whether one's waiting
  var keys = ""
  private var hoverSent = ""
  private var hoverWaiting = false
  // its parts as the program answered them, for an action's answer to keep those it didn't draw
  private var answeredView: [Any] = []
  // the state the program answered, and what the user's typed into it since
  var state: [String: Any] = [:]

  // one request at a time. It makes the body when its turn comes, so a redraw that arrives during
  // an action is sent with the state the action answered
  private var queue: Task<Void, Never>?
  private var cancel: (() -> Void)?
  /// Closes the window it's in, for a close effect, set by what opened it
  var close: (() -> Void)?
  /// Resizes the window it's in to a size for its content, or with none, to fit what it shows, for
  /// a resize effect, set by what opened it
  var resize: ((CGSize?) -> Void)?
  /// Whether its window fits it once it's first drawn, e.g. a preview's, unless a screen part in it
  /// fits it instead, once that's drawn
  var fitsWhenDrawn = false
  /// What its window does once it's first drawn, e.g. sizing the room below its toolbar
  var drawn: (() -> Void)?
  /// What its window does with its theme's appearance, light, dark or system, e.g. the Mac app's
  /// window taking it, so its palette's light or dark colors follow
  var appear: ((String?) -> Void)?

  public init(connection: Connection, path: String, params: [String: Any] = [:]) {
    self.connection = connection
    self.path = path
    self.drawing = path
    self.params = params
    widths = (UserDefaults.standard.dictionary(forKey: widthsKey) as? [String: Double] ?? [:])
      .mapValues { CGFloat($0) }
  }

  private var widthsKey: String { "backstep.widths.\(program).\(path)" }

  /// A pane's width, by its key, or its own again with none
  func setWidth(_ width: CGFloat?, for key: String) {
    widths[key] = width
    UserDefaults.standard.set(widths.mapValues { Double($0) }, forKey: widthsKey)
  }

  /// Opens it, and draws it again on each UI.Redraw its program pushes, until it's stopped.
  public func start() {
    // already started, e.g. drawn again in a new place: it keeps what it's drawing, which may be
    // UI.Failure.view in its place, rather than opening that with its own params
    guard cancel == nil else { return }
    send(nil)
    // its program's copy here, loaded while it's first drawn, before it's first needed
    _ = Copies.of(connection)
    cancel = connection.listen { [weak self] type, event in
      guard let self else { return }
      if type == "UI.Resolved" { return resolve(event) }
      guard type == "UI.Redraw" else { return }
      // a commit: the copy here loaded again, with the program as it is now
      Copies.reload(connection)
      send { [weak self] in ["state": self?.state ?? [:]] }
    }
  }

  public func stop() {
    cancel?()
    cancel = nil
  }

  /// A UI.Effect. copy puts its text on the clipboard. window opens a screen in a window of its
  /// own, of this program or the one it names, e.g. a project's browser from the launcher's home
  private func perform(_ effect: [String: Any]) {
    switch effect["kind"] as? String {
    case "copy":
      #if os(macOS)
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(effect["text"] as? String ?? "", forType: .string)
      #endif
    // open, a screen in this one's place, e.g. the browser at a failure's line: in a window of its
    // own, since a window here has no page to replace
    case "window", "open":
      #if os(macOS)
      let other = (effect["program"] as? String).map { connection.to($0) } ?? connection
      // at the size it asks for, e.g. a small one for a picker, else a browser's
      let width = (effect["width"] as? NSNumber).map { CGFloat(truncating: $0) }
      let height = (effect["height"] as? NSNumber).map { CGFloat(truncating: $0) }
      let size = width == nil && height == nil ? nil : NSSize(width: width ?? 1100, height: height ?? 700)
      Windows.open(
        connection: other, screen: effect["screen"] as? String ?? path,
        params: effect["params"] as? [String: Any] ?? [:], size: size,
        fits: (effect["fit"] as? NSNumber)?.boolValue ?? false)
      #endif
    case "close":
      close?()
    case "resize":
      let width = (effect["width"] as? NSNumber).map { CGFloat(truncating: $0) }
      let height = (effect["height"] as? NSNumber).map { CGFloat(truncating: $0) }
      if let width, let height { resize?(CGSize(width: width, height: height)) } else { resize?(nil) }
    default: break
    }
  }

  /// A state name the user changed, e.g. draft as they type, held until the next request.
  func set(_ name: String?, _ value: Any) {
    guard let name, !name.isEmpty else { return }
    state[name] = value
    typed[name] = value
  }

  // the names the user set since the last request was made, e.g. code typed while a hover's on
  // its way, which its answer, made from the state before, doesn't take back
  private var typed: [String: Any] = [:]

  /// An action taken, e.g. a button's on-tap: its id, the names it closes over and any the
  /// renderer gives it, e.g. clicked, the state, and the keys held, e.g. command.
  func act(_ action: [String: Any]?, given: [String: Any] = [:]) {
    let modifiers = Self.held()
    guard let action, let id = action["id"] else { return }
    send { [weak self] in
      var bindings = action["bindings"] as? [String: Any] ?? [:]
      bindings.merge(given) { $1 }
      return ["action": id, "state": self?.state ?? [:], "modifiers": modifiers, "bindings": bindings]
    }
  }

  /// The keys held, by name, as an action's modifiers: command, option and shift, each with +,
  /// e.g. command+shift
  static func held() -> String {
    #if os(macOS)
    let flags = NSEvent.modifierFlags.intersection(.deviceIndependentFlagsMask)
    return [(NSEvent.ModifierFlags.command, "command"), (.option, "option"), (.shift, "shift")]
      .filter { flags.contains($0.0) }.map(\.1).joined(separator: "+")
    #else
    return ""
    #endif
  }

  /// The part under the pointer: the innermost it's in, by at, e.g. 1.2.3 inside 1.2
  var hovered: Part? {
    let innermost = pointedAt.values.max { $0.at.split(separator: ".").count < $1.at.split(separator: ".").count }
    // inside another screen drawn here, e.g. a preview's, that screen's parts are the most
    // specific, so it inspects them and this one doesn't
    return innermost?.kind == "screen" ? nil : innermost
  }

  /// Its on-hover, as the part under the pointer or the keys held change: with the part as
  /// hovered, or, for one with modifiers=, only while they're held, and once more, with
  /// nothing, when they're let go. One sent waits its turn and goes with the part under the
  /// pointer then, so a quick move sends one, not one per part passed
  func hover() {
    // only when it changes, since every part's drawn again when it does
    let take = actions["on-click"]?["modifiers"] as? String == keys && !keys.isEmpty
    if taking != take { taking = take }
    guard let action = actions["on-hover"] else { return }
    let wanted = action["modifiers"] as? String
    let on = wanted == nil || keys == wanted
    let at = on ? (hovered?.at ?? "") : ""
    guard at != hoverSent else { return }
    hoverSent = at
    guard !hoverWaiting else { return }
    hoverWaiting = true
    send { [weak self] in
      guard let self else { return [:] }
      hoverWaiting = false
      let now = wanted == nil || keys == wanted
      let part = now ? hovered : nil
      hoverSent = part?.at ?? ""
      var bindings = action["bindings"] as? [String: Any] ?? [:]
      if let part { bindings["hovered"] = part.described }
      return ["action": action["id"] ?? "", "state": state, "modifiers": keys, "bindings": bindings]
    }
  }

  /// Its on-click, for a click with its modifiers held, with the part under the pointer as
  /// clicked: whether it took the click, which the part then doesn't get
  func click() -> Bool {
    guard let action = actions["on-click"], let wanted = action["modifiers"] as? String,
      Self.held() == wanted, let part = hovered
    else { return false }
    act(action, given: ["clicked": part.described])
    return true
  }

  private func send(_ body: (() -> [String: Any])?) {
    let previous = queue
    queue = Task { @MainActor [weak self] in
      await previous?.value
      guard let self else { return }
      var event: [String: Any] = ["screen": drawing]
      var type = "UI.Opened"
      if let body {
        typed = [:]
        for (key, value) in body() { event[key] = value }
        if event["action"] != nil { type = "UI.Acted" }
      } else {
        event["params"] = params
      }
      do {
        // an action, tried in the program's copy here first, and only sent if it can't be
        // answered here, e.g. it reaches for the program's data
        var answered: [String: Any]?
        if type == "UI.Acted", let copy = await Copies.of(connection).value {
          var local = event
          local["at"] = ISO8601DateFormatter().string(from: Date())
          answered = (try? await copy.dispatch(type, local))?.first as? [String: Any]
        }
        let remote = answered == nil ? try await connection.dispatch(type, event) as? [String: Any] : nil
        guard let screen = answered ?? remote else { return }
        draw(screen)
      } catch let error as BackstepError {
        // a screen that failed: UI.Failure in its place, with what failed as its params, which
        // draws its links, or the error as text if that fails too
        if drawing != "UI.Failure.view" {
          drawing = "UI.Failure.view"
          var failed = error.json
          failed["failure"] = error.file ?? ""
          failedFile = error.file
          send { ["params": failed] }
          return
        }
        failure = error.description
      } catch {
        failure = "\(error)"
      }
    }
  }

  /// A UI.Screen answered, e.g. by an action, or one that resolves this one's failure: its state,
  /// its effects done once it's drawn, its parts, theme, actions and layers
  private func draw(_ screen: [String: Any]) {
    state = screen["state"] as? [String: Any] ?? [:]
    for (name, value) in typed { state[name] = value }
    // what it asks to be done once, e.g. a copy, then left out of the state it holds, done
    // once it's drawn, e.g. a window fit to what it now shows
    let effects = state.removeValue(forKey: "effects") as? [[String: Any]] ?? []
    defer { DispatchQueue.main.async { [weak self] in effects.forEach { self?.perform($0) } } }
    // after an action, the parts that read nothing it changed, each group's as they were
    // drawn, and its theme, which it doesn't send again
    let previous = answeredView
    let view = (screen["view"] as? [Any] ?? []).flatMap { item -> [Any] in
      guard let same = item as? [String: Any], same["part"] as? String == "same" else { return [item] }
      let group = (same["group"] as? NSNumber)?.intValue
      return previous.filter { (($0 as? [String: Any])?["group"] as? NSNumber)?.intValue == group }
    }
    answeredView = view
    parts = view.enumerated().map { Part($1, at: "\($0 + 1)") }
    if screen["theme"] != nil {
      theme = Theme(screen["theme"])
      appear?(theme.appearance)
    }
    actions = screen["actions"] as? [String: [String: Any]] ?? [:]
    // its layers, wherever they're written, drawn over it
    var corners: [Part] = []
    var over: [String: [Part]] = [:]
    func gather(_ parts: [Part]) {
      for part in parts {
        if part.kind == "layer" {
          if let target = part.string("over") { over[target, default: []].append(part) } else { corners.append(part) }
        }
        gather(part.children)
      }
    }
    gather(parts)
    cornerLayers = corners
    layersOver = over
    failure = nil
    if let first = drawn {
      drawn = nil
      DispatchQueue.main.async(execute: first)
    }
    // its window fit to it once it's first drawn, unless a screen part in it does that
    if fitsWhenDrawn {
      fitsWhenDrawn = false
      func fitting(_ parts: [Part]) -> Bool {
        parts.contains { ($0.kind == "screen" && $0.flag("fits")) || fitting($0.children) }
      }
      if !fitting(parts) { DispatchQueue.main.async { [weak self] in self?.resize?(nil) } }
    }
  }

  /// A screen that failed, drawn as the screen a fixed run answered, e.g. by the browser's
  /// debugger running it to its end: UI.Resolved, for the failure file it drew UI.Failure for
  func resolve(_ event: [String: Any]) {
    guard let file = failedFile, event["failure"] as? String == file,
      let screen = event["screen"] as? [String: Any]
    else { return }
    failedFile = nil
    drawing = path
    answeredView = []
    draw(screen)
  }
}

/// A drawn UI.Part, as the runtime answers it: its kind, what it shows, how, what it holds,
/// its actions, and the state name it sets, if any.
struct Part {
  init(
    kind: String, values: [Any], properties: [String: Any], children: [Part], actions: [String: [String: Any]],
    binds: String?, source: [String: Any]? = nil, at: String = ""
  ) {
    self.source = source
    self.at = at
    self.kind = kind
    self.values = values
    self.properties = properties
    self.children = children
    self.actions = actions
    self.binds = binds
  }

  let kind: String
  let values: [Any]
  let properties: [String: Any]
  let children: [Part]
  let actions: [String: [String: Any]]
  let binds: String?
  /// Where it's written: its screen's path and its line, e.g. path=Todo.Todo.view line=42
  let source: [String: Any]?
  /// Its place in the drawn tree, e.g. 1.2.3, from 1, as UI.Part says
  /// every renderer works it out, for on-hover, on-click and a layer's over
  let at: String

  init(_ data: Any, at: String = "") {
    let part = data as? [String: Any] ?? [:]
    self.at = at
    kind = part["part"] as? String ?? "unknown"
    values = part["values"] as? [Any] ?? []
    properties = part["properties"] as? [String: Any] ?? [:]
    children = (part["children"] as? [Any] ?? []).enumerated().map { Part($1, at: "\(at).\($0 + 1)") }
    actions = part["actions"] as? [String: [String: Any]] ?? [:]
    binds = part["binds"] as? String
    source = part["source"] as? [String: Any]
  }

  /// It as on-hover and on-click give it, a UI.Hovered: its at, kind, style and source
  var described: [String: Any] {
    var found: [String: Any] = ["at": at, "part": kind]
    if let style = string("style") { found["style"] = style }
    if let source { found["source"] = source }
    return found
  }

  /// Its first value as text, e.g. a button's label
  var text: String { values.first.map(Self.text) ?? "" }

  /// Its first value as a boolean, e.g. a checkbox's
  var isOn: Bool { (values.first as? NSNumber)?.boolValue ?? false }

  func string(_ name: String) -> String? { properties[name].map(Self.text) }
  func number(_ name: String) -> CGFloat? { (properties[name] as? NSNumber).map { CGFloat(truncating: $0) } }
  func flag(_ name: String) -> Bool { (properties[name] as? NSNumber)?.boolValue ?? false }

  /// Its flags, each a property it has as #true, e.g. large, for its style's flags' over it
  var flags: Set<String> {
    Set(properties.compactMap { name, value in
      (value as? NSNumber).flatMap { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue ? name : nil }
    })
  }

  static func text(_ value: Any) -> String {
    switch value {
    case let string as String: return string
    case let number as NSNumber:
      if CFGetTypeID(number) == CFBooleanGetTypeID() { return number.boolValue ? "true" : "false" }
      return number.stringValue
    case is NSNull: return ""
    default: return "\(value)"
    }
  }
}

/// Each program's copy here, by its connection's copyKey, shared by its windows. It boots the
/// packages with no host functions. A view's action that needs nothing but the view, e.g. a hover
/// or a tree opened, gets its answer at once. One that reaches for a host function, e.g. its data,
/// fails here and is sent to the program, which runs it again for real. A program with no
/// packages to give, e.g. one in this process, has no copy, and answers every action itself.
@MainActor
enum Copies {
  private static var loaded: [String: Task<Program?, Never>] = [:]

  static func of(_ connection: Connection) -> Task<Program?, Never> {
    if let found = loaded[connection.copyKey] { return found }
    let loading = Task<Program?, Never> {
      guard let (entry, texts) = await connection.packages() else { return nil }
      return try? await Program(entry: entry, name: "\(connection.program) copy", texts: texts)
    }
    loaded[connection.copyKey] = loading
    return loading
  }

  /// Its copy loaded again, e.g. after a commit
  static func reload(_ connection: Connection) {
    loaded.removeValue(forKey: connection.copyKey)
    _ = of(connection)
  }
}

