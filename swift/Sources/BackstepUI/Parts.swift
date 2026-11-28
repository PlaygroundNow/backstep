import AppKit
import SwiftUI

/// A screen's parts drawn as SwiftUI views, each the platform's own control: a button a
/// Button, a field a TextField, a checkbox a checkbox Toggle, in the system's font, accent
/// color and appearance, so a screen follows the platform's look without asking. Each part is
/// identified by its place, so a redraw keeps the views still there, e.g. a field's focus.
public struct ScreenView: View {
  @ObservedObject var screen: Screen
  // drawn up to the window's top edge, under its title bar, e.g. a welcome window
  var plain = false
  // drawn inside another screen, by a screen part, its toolbar a bar across its top, not the window's
  var embedded = false

  public init(screen: Screen, plain: Bool = false, embedded: Bool = false) {
    self.screen = screen
    self.plain = plain
    self.embedded = embedded
  }

  var toolbar: Part? { screen.parts.first { $0.kind == "toolbar" } }

  // whether its toolbar's style casts a shadow, e.g. the theme's toolbar's
  func toolbarShadow(_ toolbar: Part) -> Bool {
    let style = screen.theme.style(toolbar.string("style") ?? "toolbar", selected: false, flags: toolbar.flags)
    return (style?["shadow"] as? NSNumber)?.boolValue ?? false
  }
  var parts: [Part] { screen.parts.filter { $0.kind != "toolbar" } }

  // its parts, in its theme's screen style's padding, or the platform's room
  func padded(_ parts: [Part]) -> some View {
    VStack(alignment: .leading, spacing: 0) { Parts(parts: parts) }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .padding(.horizontal, screen.theme.number("screen", "padding") ?? 16)
      .padding(.vertical, screen.theme.number("screen", "padding") ?? 12)
  }

  public var body: some View {
    VStack(spacing: 0) {
      if embedded, let toolbar { InlineToolbar(part: toolbar, theme: screen.theme) }
      Group {
        if let failure = screen.failure {
          Text(failure).foregroundStyle(.red).textSelection(.enabled)
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        } else {
          // a layout that's taller than its window asks to scroll, by column scrolls=#true
          padded(parts)
        }
      }
    }
    // nothing drawn past its edges, e.g. over its window's title bar
    .clipped()
    .modifier(WindowToolbar(part: embedded ? nil : toolbar, theme: screen.theme, owns: !embedded))
    // its window toolbar's shadow, as its style says, drawn at the top of what's below it, since a
    // title bar in the theme's color is transparent and the platform's own shadow goes with it
    .overlay(alignment: .top) {
      if !embedded, let toolbar, toolbarShadow(toolbar) {
        LinearGradient(colors: [.black.opacity(0.15), .black.opacity(0)], startPoint: .top, endPoint: .bottom)
          .frame(height: 5)
          .allowsHitTesting(false)
      }
    }
    .background(KeyCatcher(keys: screen.parts.flatMap { $0.kind == "keys" ? $0.children : [] }.filter { $0.kind == "key" }, screen: screen))
    // the keys held, for on-hover, and a click its on-click takes, before the part under it
    .background(KeysAndClicks(screen: screen))
    // its layers at a corner, over it
    .overlay { CornerLayers(screen: screen) }
    // its theme's font, text and accent, on its background, each the platform's own unless given
    .font(screen.theme.font())
    .foregroundStyle(screen.theme.color("text"))
    .tint(screen.theme.color("accent"))
    .background(screen.theme.gives("background") ? screen.theme.color("background") : Color.clear)
    .environment(\.theme, screen.theme)
    .environmentObject(screen)
    .ignoresSafeArea(edges: plain ? .top : [])
  }
}

/// Parts in order, each by its place
struct Parts: View {
  let parts: [Part]

  var body: some View {
    ForEach(Array(parts.enumerated()), id: \.offset) { _, part in PartView(part: part) }
  }
}

// where a part is drawn: in a row, whose columns share its room, each scrolling on its own
private struct InRow: EnvironmentKey { static let defaultValue = false }
// what Enter in a field taps: the button in the same row, if there's one
private struct Submit: EnvironmentKey { static let defaultValue: [String: Any]? = nil }
// a part of a layer over another, which fills it, e.g. an outline, though not the parts in it
private struct Fills: EnvironmentKey { static let defaultValue = false }

extension EnvironmentValues {
  var inRow: Bool {
    get { self[InRow.self] }
    set { self[InRow.self] = newValue }
  }
  var submit: [String: Any]? {
    get { self[Submit.self] }
    set { self[Submit.self] = newValue }
  }
  var fills: Bool {
    get { self[Fills.self] }
    set { self[Fills.self] = newValue }
  }
}

/// A part filling the room it's given, for one in a layer over another part
struct Fill: ViewModifier {
  let fills: Bool

  func body(content: Content) -> some View {
    if fills { content.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading) } else { content }
  }
}

struct PartView: View {
  let part: Part
  @EnvironmentObject var screen: Screen
  @Environment(\.inRow) var inRow
  @Environment(\.theme) var theme
  @Environment(\.fills) var fills
  @State private var pointing = false

  var body: some View {
    drawn
      // set in from the leading edge, inside its style, so its background, e.g. a nested
      // entry's selection, still spans its whole column
      .padding(.leading, part.number("inset") ?? 0)
      .environment(\.fills, false)
      .modifier(Fill(fills: fills))
      .modifier(Styled(style: theme.style(styleName, selected: part.flag("selected"), hovered: pointing, flags: part.flags)))
      // only a style with a hovered tracks the pointer
      .modifier(Pointing(tracking: theme.hovers(styleName), pointing: $pointing))
      .modifier(Room(part: part, inRow: inRow))
      .modifier(First(first: inRow && ["text", "title"].contains(part.kind)))
      // the pointer's place, for on-hover and on-click, and any part's on-tap
      .modifier(Pointer(part: part))
      .modifier(Tapped(part: part))
      .modifier(Delayed(part: part))
      // the layers over it, as big as it is
      .overlay { LayersOver(at: part.at) }
      // a popover by it, while one's drawn among its children, e.g. a theme switcher's
      .modifier(Popover(part: part))
  }

  var gap: CGFloat { part.number("gap") ?? 0 }

  // its style=, or an entry's the theme's entry style
  var styleName: String? { part.string("style") ?? (part.kind == "entry" ? "entry" : nil) }

  @ViewBuilder var drawn: some View {
    switch part.kind {
    case "column":
      VStack(alignment: .leading, spacing: gap) { Parts(parts: part.children) }
        .environment(\.inRow, false)
    case "row":
      // align=top or bottom lines its parts up along that edge, e.g. an icon beside a tall field
      let align: VerticalAlignment = ["top": .top, "bottom": .bottom][part.string("align") ?? ""] ?? .center
      HStack(alignment: align, spacing: gap) { Parts(parts: part.children) }
        .environment(\.inRow, true)
        .environment(\.submit, part.children.first { $0.kind == "button" }?.actions["on-tap"])
    case "list":
      ListPart(part: part)
    case "spacer":
      Spacer(minLength: 0)
    case "layer":
      // drawn over the screen, not here: at a corner, or over the part it names
      EmptyView()
    case "title":
      // its style's size, e.g. a welcome window's name, else a heading's
      if theme.style(styleName, selected: false)?["size"] != nil {
        Text(part.text)
      } else {
        Text(part.text).font(theme.font(size: (theme.size ?? NSFont.systemFontSize) * 1.4, weight: .semibold))
      }
    case "entry":
      EntryPart(part: part)
    case "columns":
      ColumnsPart(part: part)
    case "pane":
      PaneView(part: part, width: part.number("width"))
    case "header", "footer":
      VStack(alignment: .leading, spacing: 0) { Parts(parts: part.children) }
    case "toolbar", "menu", "item", "divider", "keys", "key", "popover":
      EmptyView()
    case "sheet":
      SheetPart(part: part)
    case "image":
      ImagePart(part: part)
    case "text":
      // nothing to show draws nothing, e.g. a status with none
      if !part.text.isEmpty || part.string("icon") != nil { TextPart(part: part, inRow: inRow) }
    case "field":
      FieldPart(part: part)
    case "button":
      ButtonPart(part: part)
    case "checkbox":
      Toggle("", isOn: Binding(get: { part.isOn }, set: { _ in screen.act(part.actions["on-change"]) }))
        .toggleStyle(.checkbox).labelsHidden()
    case "code":
      CodePart(part: part)
    case "screen":
      // another screen of the same program, with its own state, by its path
      ScreenPart(part: part, connection: screen.connection)
        .id(part.text)
    default:
      Text("\(part.kind)?").foregroundStyle(.secondary)
    }
  }
}

/// Text in a row takes the room it needs before the spacers beside it share what's left, so
/// row { spacer; text "…"; spacer } centers it whole, and it's cut short only when the row
/// hasn't the room for it
struct First: ViewModifier {
  let first: Bool

  func body(content: Content) -> some View {
    if first { content.layoutPriority(1) } else { content }
  }
}

/// How much room a part takes: width=200 just that, a column in a row a share of it, the
/// row's height, as a pane that scrolls on its own unless it holds code, which scrolls itself,
/// and inset=16 set in from the leading edge
struct Room: ViewModifier {
  let part: Part
  let inRow: Bool

  func body(content: Content) -> some View {
    // its inset's inside its style, by PartView, so its background spans it, e.g. a selection
    let set = content
    if inRow && part.kind == "column" {
      let pane = Group {
        // e.g. a window's side, its spacers sharing the row's height
        if part.properties["scrolls"] as? Bool == false {
          set.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        } else if part.holdsCode {
          set.frame(maxHeight: .infinity, alignment: .topLeading)
        } else {
          ScrollView(.vertical) { set.frame(maxWidth: .infinity, alignment: .topLeading) }
        }
      }
      if let width = part.number("width") {
        pane.frame(width: width).frame(maxHeight: .infinity, alignment: .topLeading)
      } else {
        pane.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
          .layoutPriority(Double(part.number("grow") ?? 1))
      }
    } else if part.kind == "column", part.properties["scrolls"] as? Bool == true {
      // anywhere else, one that asks to, e.g. a page taller than its window, scrolls in the room
      // it's given, or with maxHeight=420, e.g. a sheet's results, as tall as what it holds up to
      // that, since a sheet grows to fit what it holds and gives it no room of its own
      if let most = part.number("maxHeight") {
        ScrollView(.vertical) { set.frame(maxWidth: .infinity, alignment: .topLeading) }
          .frame(maxWidth: .infinity, maxHeight: most, alignment: .topLeading)
          .fixedSize(horizontal: false, vertical: true)
      } else {
        ScrollView(.vertical) { set.frame(maxWidth: .infinity, alignment: .topLeading) }
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      }
    } else if part.kind == "column", let most = part.number("maxHeight") {
      set.frame(maxHeight: most, alignment: .topLeading).clipped()
    } else if let width = part.number("width"), part.kind != "screen" {
      set.frame(width: width, alignment: .topLeading)
    } else {
      set
    }
  }
}

extension Part {
  /// Whether it or a part in it is code
  var holdsCode: Bool { kind == "code" || children.contains { $0.holdsCode } }
}

/// Its children once per item, one under another, or what it says when there are none
struct ListPart: View {
  let part: Part
  @Environment(\.theme) var theme

  var body: some View {
    // one with nothing to show takes no room, e.g. a field shown only while editing, which
    // would otherwise share a row's width with what's beside it
    if part.children.isEmpty && part.string("empty") == nil {
      EmptyView()
    } else {
      VStack(alignment: .leading, spacing: part.number("gap") ?? 2) {
        if part.children.isEmpty, let empty = part.string("empty") {
          Text(empty).modifier(Styled(style: theme.style("faint", selected: false)))
        }
        Parts(parts: part.children)
      }
      .frame(maxWidth: .infinity, alignment: .topLeading)
    }
  }
}

struct TextPart: View {
  let part: Part
  let inRow: Bool

  var body: some View {
    if part.string("format") == "markdown" {
      MarkdownText(part: part)
    } else {
      plain
    }
  }

  @ViewBuilder var plain: some View {
    let text = HStack(alignment: .firstTextBaseline, spacing: 6) {
      if let icon = part.string("icon") { IconView(name: icon) }
      Text(shown)
    }
    // selectable, as text on a page is, unless a tap on it does something, e.g. a row's
    let tapped = part.actions["on-tap"] != nil || part.actions["on-double-tap"] != nil
    if inRow {
      text.lineLimit(1).truncationMode(.tail).modifier(Selectable(on: !tapped))
    } else {
      text.fixedSize(horizontal: false, vertical: true).modifier(Selectable(on: !tapped))
    }
  }

  // e.g. "in 2 hours", for format=relative
  var shown: String {
    guard part.string("format") == "relative" else { return part.text }
    let parser = ISO8601DateFormatter()
    parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let date = parser.date(from: part.text) ?? ISO8601DateFormatter().date(from: part.text)
    guard let date else { return part.text }
    return RelativeDateTimeFormatter().localizedString(for: date, relativeTo: Date())
  }
}

/// Text that can be selected and copied, e.g. a toast's, while on
struct Selectable: ViewModifier {
  let on: Bool

  func body(content: Content) -> some View {
    if on { content.textSelection(.enabled) } else { content }
  }
}

/// Text as markdown, e.g. a ref's comment: its paragraphs, list items, headings, quotes and code
/// blocks, each a block of its own, and within them code, emphasis and links. A link is to a
/// path, e.g. [Launcher](Launcher), and a click on it runs the part's on-link with it as link.
struct MarkdownText: View {
  let part: Part
  @EnvironmentObject var screen: Screen
  @Environment(\.theme) var theme

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      ForEach(Array(Self.blocks(part.text).enumerated()), id: \.offset) { _, block in
        switch block.kind {
        case "code":
          Text(block.text).font(.system(.body, design: .monospaced)).foregroundStyle(theme.color("muted"))
        case "heading":
          inline(block.text).fontWeight(.semibold)
        case "item":
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(block.marker)
            inline(block.text)
          }
        case "quote":
          inline(block.text).foregroundStyle(theme.color("muted")).padding(.leading, 8)
        default:
          inline(block.text)
        }
      }
    }
    // as wide as it's let be, e.g. the rest of a row, its lines wrapping there, not at each word
    .frame(maxWidth: .infinity, alignment: .leading)
    .fixedSize(horizontal: false, vertical: true)
    .tint(theme.color("accent"))
    .environment(\.openURL, OpenURLAction { url in
      screen.act(part.actions["on-link"], given: ["link": url.absoluteString.removingPercentEncoding ?? url.absoluteString])
      return .handled
    })
  }

  private func inline(_ text: String) -> Text {
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
    return Text((try? AttributedString(markdown: text, options: options)) ?? AttributedString(text))
  }

  struct Block {
    var kind: String
    var text: String
    var marker = ""
  }

  // a list's item, e.g. - one or 1. one
  nonisolated(unsafe) static let item = try! Regex("^([-*+]|\\d+[.)])\\s+")

  /// Its blocks, a paragraph's lines already joined, as the index reads a comment
  static func blocks(_ text: String) -> [Block] {
    var blocks: [Block] = []
    var fence: [String]?
    for line in text.components(separatedBy: "\n") {
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      if trimmed.hasPrefix("```") {
        if let lines = fence { blocks.append(Block(kind: "code", text: lines.joined(separator: "\n"))); fence = nil }
        else { fence = [] }
        continue
      }
      if fence != nil { fence?.append(line); continue }
      if trimmed.isEmpty { continue }
      if line.hasPrefix("    ") { blocks.append(Block(kind: "code", text: String(line.dropFirst(4)))); continue }
      if trimmed.hasPrefix("#") {
        blocks.append(Block(kind: "heading", text: trimmed.drop { $0 == "#" }.trimmingCharacters(in: .whitespaces)))
      } else if trimmed.hasPrefix("> ") {
        blocks.append(Block(kind: "quote", text: String(trimmed.dropFirst(2))))
      } else if let match = trimmed.firstMatch(of: Self.item), let found = match.output[1].substring {
        let marker = "-*+".contains(found) ? "•" : String(found)
        blocks.append(Block(kind: "item", text: String(trimmed[match.range.upperBound...]), marker: marker))
      } else {
        blocks.append(Block(kind: "paragraph", text: trimmed))
      }
    }
    if let lines = fence { blocks.append(Block(kind: "code", text: lines.joined(separator: "\n"))) }
    return blocks
  }
}

/// Text the user enters into a state name, kept as typed unless the program changes it, e.g.
/// empties it after Add; many lines with multiline=#true. Its on-submit runs when it's done, on
/// Enter or when it's left, if it changed; without one, Enter taps the button in the same row.
struct FieldPart: View {
  let part: Part
  @EnvironmentObject var screen: Screen
  @Environment(\.submit) var submit
  @State private var text = ""
  @State private var drawn: String?
  @State private var changing: Task<Void, Never>?
  @FocusState private var focused: Bool

  var body: some View {
    let multiline = part.flag("multiline")
    TextField(part.string("placeholder") ?? "", text: $text, axis: multiline ? .vertical : .horizontal)
      .lineLimit(multiline ? 1...12 : 1...1)
      .modifier(FieldBorder(bordered: (part.properties["bordered"] as? NSNumber)?.boolValue ?? true))
      .focused($focused)
      .onSubmit { done(entered: true) }
      .onExitCommand { screen.act(part.actions["on-cancel"]) }
      .onChange(of: focused) { was, now in if was && !now { done(entered: false) } }
      .onAppear {
        take(part.text)
        if part.flag("focused") { focused = true }
      }
      .onChange(of: part.text) { _, value in take(value) }
      .onChange(of: text) { _, value in
        screen.set(part.binds, value)
        changed(value)
      }
  }

  // its on-submit, on Enter or when it's left, or without one, on Enter only, the button beside it
  private func done(entered: Bool) {
    guard let action = part.actions["on-submit"] else {
      if entered { screen.act(submit) }
      return
    }
    if text != part.text { screen.act(action) }
    // left unchanged, e.g. clicked off: its on-cancel, as Escape runs it
    else if !entered { screen.act(part.actions["on-cancel"]) }
  }

  // its on-change once typing pauses, e.g. searching what's typed; what it sends is the user's,
  // so the screen it gets back doesn't take back what's typed since
  private func changed(_ value: String) {
    guard let action = part.actions["on-change"], value != drawn else { return }
    changing?.cancel()
    changing = Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(150))
      guard !Task.isCancelled else { return }
      drawn = text
      screen.act(action)
    }
  }

  private func take(_ value: String) {
    if value != drawn { text = value }
    drawn = value
  }
}

/// A button: a push button, or style=link reading as a link, or style=tree an entry in a
/// tree, filling its row; how each looks, e.g. the one chosen highlighted, is its theme's style
struct ButtonPart: View {
  let part: Part
  @EnvironmentObject var screen: Screen

  var body: some View {
    let tap = { screen.act(part.actions["on-tap"]) }
    Group {
      switch part.string("style") {
      case "link":
        Button(part.text, action: tap).buttonStyle(.link)
      case "action":
        // wide, its icon then its label, looking as its theme's action style says
        Button(action: tap) {
          HStack(spacing: 10) {
            if let icon = part.string("icon") { IconView(name: icon) }
            Text(part.text)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      case "tree":
        Button(action: tap) {
          Text(part.text).lineLimit(1).truncationMode(.tail)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      default:
        // an icon alone, e.g. a toolbar's, or its label, with its icon if it has one
        Button(action: tap) {
          if let icon = part.string("icon"), part.text.isEmpty {
            IconView(name: icon)
          } else {
            HStack(spacing: 4) {
              if let icon = part.string("icon") { IconView(name: icon) }
              Text(part.text)
            }
          }
        }
      }
    }
    .help(part.string("tooltip") ?? "")
    // while the keys the screen's on-click takes are held, one that's off can still be clicked,
    // for it, e.g. back with nothing to go back to
    .disabled(off && !screen.taking)
  }

  private var off: Bool {
    part.properties["enabled"] as? Bool == false || (part.properties["enabled"] as? NSNumber)?.boolValue == false
  }
}

/// A picture of the renderer's, by name, e.g. backstep, web/images/backstep.svg, read through
/// the screen's connection, at its size
struct ImagePart: View {
  let part: Part
  @EnvironmentObject var screen: Screen
  @State private var image: NSImage?

  var body: some View {
    let size = part.number("size") ?? 64
    Group {
      if let image { Image(nsImage: image).resizable().scaledToFit() } else { Color.clear }
    }
    .frame(width: size, height: size)
    .task(id: part.text) {
      image = await screen.connection.asset("web/images/\(part.text).svg").flatMap(NSImage.init(data:))
    }
  }
}

/// Many lines of text, edited as code, highlighted by its program's Index.String kdlTokens,
/// taking the height left below it, scrolled to its line, and command-s running its on-save
struct CodePart: View {
  let part: Part
  @EnvironmentObject var screen: Screen
  @Environment(\.theme) var theme

  var body: some View {
    CodeEditor(
      theme: theme,
      text: part.text,
      line: Int(part.number("line") ?? 0),
      column: Int(part.number("column") ?? 0),
      focused: part.flag("focused"),
      through: Int(part.number("through") ?? 0),
      mark: part.string("mark") ?? "",
      pointer: Int(part.number("pointer") ?? 0),
      changed: { screen.set(part.binds, $0) },
      save: { screen.act(part.actions["on-save"]) },
      tokens: { [connection = screen.connection] text in
        await connection.tokens(text)
      }
    )
    .frame(minHeight: 160, maxHeight: .infinity)
    // its theme's code style: e.g. a bordered box, or flush with its pane
    .clipShape(RoundedRectangle(cornerRadius: theme.number("code", "radius") ?? 0))
    .modifier(Styled(style: theme.style("code", selected: false)))
  }
}

/// A row of a list: a disclosure, if it holds others, an icon, its label, inherited ones in the
/// theme's inherited style, then its detail and count, dimmed; a tap picks it
/// A click on a part, e.g. an entry, which runs its on-tap, or for a double-click, its on-double-tap. One with
/// an on-double-tap waits a moment before its on-tap, so a double-click runs on-double-tap alone,
/// without the first click's tap drawn first, e.g. the browser's columns opening then closing. A
/// slower double-click, within the system's interval, still runs it, after the tap. Clicks are
/// told apart by where the entry is and what it says, since the first click's tap can draw it
/// again, a view of its own.
@MainActor
enum Tapping {
  private static var waiting: (key: String, work: DispatchWorkItem)?
  private static var last: (key: String, at: Date)?
  /// How long a click waits for a second, shorter than the system's interval, so a tap isn't slow
  private static let wait = min(NSEvent.doubleClickInterval, 0.25)

  static func tap(_ part: Part, on screen: Screen) {
    guard let twice = part.actions["on-double-tap"] else { return screen.act(part.actions["on-tap"]) }
    let key = "\(part.at)|\(part.text)"
    // the second click, while the first's tap waits: the double-click alone
    if let waiting, waiting.key == key {
      waiting.work.cancel()
      self.waiting = nil
      return screen.act(twice)
    }
    // the second, after the first's tap ran, still within the system's interval
    if let last, last.key == key, Date().timeIntervalSince(last.at) < NSEvent.doubleClickInterval {
      self.last = nil
      return screen.act(twice)
    }
    // another entry's tap still waiting runs now, once
    if let earlier = waiting?.work {
      earlier.perform()
      earlier.cancel()
    }
    let work = DispatchWorkItem { [weak screen] in
      MainActor.assumeIsolated {
        Tapping.waiting = nil
        Tapping.last = (key, Date())
        screen?.act(part.actions["on-tap"])
      }
    }
    waiting = (key, work)
    DispatchQueue.main.asyncAfter(deadline: .now() + wait, execute: work)
  }
}

struct EntryPart: View {
  let part: Part

  @EnvironmentObject var screen: Screen
  @Environment(\.theme) var theme

  // its style's text size, e.g. a debugger's a size down, for its text shown as code
  var size: CGFloat? {
    (theme.style(part.string("style") ?? "entry", selected: false)?["size"] as? NSNumber).map { CGFloat(truncating: $0) }
  }

  var body: some View {
    Button {
      Tapping.tap(part, on: screen)
    } label: {
      HStack(spacing: 6) {
        if let disclosure = part.string("disclosure"), !disclosure.isEmpty {
          Image(systemName: disclosure == "open" ? "chevron.down" : "chevron.right")
            .font(.system(size: 9, weight: .bold)).foregroundStyle(theme.color("muted")).frame(width: 10)
        }
        if let note = part.string("note") {
          // two lines, e.g. a project and its folder, its icon beside both
          if let icon = part.string("icon"), !icon.isEmpty { IconView(name: icon).environment(\.iconSize, 30) }
          // wraps: all of both, on as many lines as they take, e.g. a variable's value
          let wraps = part.flag("wraps")
          VStack(alignment: .leading, spacing: 2) {
            if part.flag("code") {
              CodeText(text: part.text, size: size).lineLimit(wraps ? nil : 1).truncationMode(.tail)
              CodeText(text: note, size: size).lineLimit(wraps ? nil : 1).truncationMode(.tail)
            } else {
              Text(part.text).lineLimit(wraps ? nil : 1).truncationMode(.tail).fontWeight(.semibold)
              // its end cut off first, as its start says the most
              Text(note).lineLimit(wraps ? nil : 1).truncationMode(.tail)
                .modifier(Styled(style: theme.style("detail", selected: false)))
            }
          }
          .fixedSize(horizontal: false, vertical: wraps)
        } else {
          if let icon = part.string("icon"), !icon.isEmpty { IconView(name: icon) }
          if part.flag("code") {
            CodeText(text: part.text, size: size).lineLimit(1).truncationMode(.tail)
          } else {
            Text(part.text).lineLimit(1).truncationMode(.tail)
              .modifier(Styled(style: part.flag("inherited") ? theme.style("inherited", selected: false) : nil))
          }
        }
        Spacer(minLength: 8)
        // its detail and count, in its theme's detail and count styles, e.g. a size down
        if let detail = part.string("detail"), !detail.isEmpty {
          Text(detail).lineLimit(1).truncationMode(.middle)
            .modifier(Styled(style: theme.style("detail", selected: false)))
        }
        if let count = part.number("count"), count > 0 {
          Text("\(Int(count))").monospacedDigit()
            .modifier(Styled(style: theme.style("count", selected: false)))
        }
        // e.g. a link's eye, a button of its own
        if let accessory = part.string("accessory"), !accessory.isEmpty {
          Button { screen.act(part.actions["on-accessory"]) } label: { IconView(name: accessory) }
            .buttonStyle(.plain)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .contextMenu { MenuItems(menu: part.children.first { $0.kind == "menu" }) }
  }
}

/// A menu part's items, dividers and submenus, as a context menu's
struct MenuItems: View {
  let menu: Part?
  @EnvironmentObject var screen: Screen

  // its entries, each a Button or Divider of the menu's own: a context menu draws a view of ours
  // nested in it as blank rows. A for:'s or if:'s entries are already among them, in their place
  var body: some View {
    if let menu {
      ForEach(Array(menu.children.enumerated()), id: \.offset) { _, child in
        switch child.kind {
        case "item": Button(child.text) { screen.act(child.actions["on-choose"]) }
        case "divider": Divider()
        case "menu": Menu(child.text) { MenuItems(menu: child).environmentObject(screen) }
        default: EmptyView()
        }
      }
    }
  }
}

/// A dialog over the screen while it's drawn, e.g. one asking first
/// A popover by a part, while a popover part is among its children, e.g. in an if:: its
/// parts in the platform's popover, in the screen's theme. Clicking away runs its on-dismiss
struct Popover: ViewModifier {
  let part: Part
  @EnvironmentObject var screen: Screen
  @Environment(\.theme) var theme

  func body(content: Content) -> some View {
    let popover = part.children.first { $0.kind == "popover" }
    content.popover(
      isPresented: Binding(
        get: { popover != nil },
        set: { shown in if !shown, let popover { screen.act(popover.actions["on-dismiss"]) } }),
      arrowEdge: .bottom
    ) {
      if let popover {
        VStack(alignment: .leading, spacing: popover.number("gap") ?? 10) { Parts(parts: popover.children) }
          .modifier(Styled(style: theme.style(popover.string("style") ?? "popover", selected: false)))
          .frame(width: popover.number("width"))
          .font(theme.font())
          .foregroundStyle(theme.color("text"))
          .environment(\.theme, theme)
          .environmentObject(screen)
      }
    }
  }
}

struct SheetPart: View {
  let part: Part
  @EnvironmentObject var screen: Screen
  @Environment(\.theme) var theme

  var body: some View {
    Color.clear.frame(width: 0, height: 0)
      .sheet(isPresented: .constant(true)) {
        VStack(alignment: .leading, spacing: 12) { Parts(parts: part.children) }
          .padding(20)
          .frame(minWidth: 360)
          .font(theme.font())
          .environment(\.theme, theme)
          .environmentObject(screen)
      }
  }
}

extension Part {
  /// It without the parts of some kinds anywhere in it, e.g. a pane's body without its footer
  func without(_ kinds: Set<String>) -> Part {
    Part(
      kind: kind, values: values, properties: properties,
      children: children.filter { !kinds.contains($0.kind) }.map { $0.kind == "entry" ? $0 : $0.without(kinds) },
      actions: actions, binds: binds, source: source, at: at)
  }

  /// The parts of a kind anywhere in it, e.g. a pane's header, through lists
  func all(_ kind: String) -> [Part] {
    children.flatMap { $0.kind == kind ? [$0] : $0.all(kind) }
  }
}

/// Panes side by side, scrolling sideways, the newest scrolled into view; a grow= pane takes
/// what the others leave, at least 360 points
struct ColumnsPart: View {
  let part: Part
  @EnvironmentObject var screen: Screen
  @Environment(\.theme) var theme
  // the pane the pointer's over, by key
  @State private var hovered: String?

  var body: some View {
    let panes = part.children.filter { $0.kind == "pane" }
    // by its theme's columns style: 0 sets the panes flush, a line between them
    let gap = theme.number(part.string("style") ?? "columns", "gap") ?? 8
    GeometryReader { geometry in
      let fixed = panes.enumerated().reduce(CGFloat(0)) { total, pair in
        pair.element.number("grow") == nil ? total + shown(pair.offset, panes: panes) : total
      }
      let growing = panes.filter { $0.number("grow") != nil }.count
      // between each two panes, the gap, or with none, the divider's line
      let between = CGFloat(max(panes.count - 1, 0)) * (gap == 0 ? 1 : gap)
      let left = geometry.size.width - fixed - between
      let share = growing > 0 ? max(360, left / CGFloat(growing)) : 0
      ScrollViewReader { proxy in
        ScrollView(.horizontal) {
          HStack(alignment: .top, spacing: gap) {
            // each by its key, so a pane that's new, e.g. code's after a value's, is one of its own
            ForEach(Array(panes.enumerated()), id: \.element.paneKey) { place, pane in
              if gap == 0 && place > 0 { Divider() }
              PaneView(
                part: pane, width: pane.number("grow") == nil ? width(pane, place) : share,
                key: key(pane, place), resizable: pane.number("grow") == nil
              )
              .frame(height: geometry.size.height)
              // under a stacked pane: only its peek shows, the stacked one over the rest, moving as
              // the columns style says: sliding, a column narrowing or widening, though not one
              // that grows, e.g. code's, whose text redrawn at each width looks wrong, or fading,
              // everything in place at once. Either way a pane that's new, e.g. code's after a
              // value's, starts at its width and fades in
              .modifier(
                Narrowing(
                  width: pane.number("grow") == nil ? shown(place, panes: panes) : share,
                  animation: motion == "slide" && pane.number("grow") == nil ? moving : nil))
              .modifier(FadeIn(animation: moving))
              // its on-tap, e.g. a click on its empty space, as any part's; drawn here, not by
              // PartView, it needs its own
              .modifier(Tapped(part: pane))
              // the pane the pointer's over, so a covered one peeks out further
              .onHover { inside in
                if inside { hovered = pane.paneKey } else if hovered == pane.paneKey { hovered = nil }
              }
              .zIndex(Double(place))
            }
          }
        }
        // the newest in view, at once: an animation here would move everything else with it,
        // e.g. code's width
        .onChange(of: panes.count) { _, _ in
          if let last = panes.last { proxy.scrollTo(last.paneKey, anchor: .trailing) }
        }
      }
    }
  }

  private func key(_ pane: Part, _ place: Int) -> String { pane.string("key") ?? "\(place)" }

  // how its panes move: slide, into place, or fade, in, by its style's motion
  private var motion: String {
    theme.style(part.string("style") ?? "columns", selected: false)?["motion"] as? String ?? "slide"
  }

  // how its panes move, by its style's duration, in milliseconds, and easing, or at once
  private var moving: Animation? {
    let style = theme.style(part.string("style") ?? "columns", selected: false)
    return Animation.named(style?["easing"] as? String, milliseconds: (style?["duration"] as? NSNumber)?.doubleValue)
  }

  // how much of a pane shows: its width, or under the stacked pane after it, the columns style's
  // peek, the stacked one over the rest, or while the pointer's over it, its hoverPeek
  private func shown(_ place: Int, panes: [Part]) -> CGFloat {
    let covered = place + 1 < panes.count && panes[place + 1].flag("stacked")
    let style = part.string("style") ?? "columns"
    let peek = theme.number(style, "peek") ?? 40
    let hoverPeek = theme.number(style, "hoverPeek") ?? peek
    let showing = hovered == panes[place].paneKey ? max(peek, hoverPeek) : peek
    return covered ? min(showing, width(panes[place], place)) : width(panes[place], place)
  }

  private func width(_ pane: Part, _ place: Int) -> CGFloat {
    screen.widths[key(pane, place)] ?? pane.number("width") ?? 300
  }
}

/// A pane at a width, clipped to it, moving to a new one by an animation, e.g. a column narrowing
/// to its peek under a stacked one, or at once without one. A pane that's new starts at its width,
/// not grown from none
struct Narrowing: ViewModifier {
  let width: CGFloat
  let animation: Animation?
  @State private var drawn: CGFloat?

  func body(content: Content) -> some View {
    content
      // without an animation, its width now, not a moment late
      .frame(width: animation == nil ? width : (drawn ?? width), alignment: .leading)
      .clipped()
      .onChange(of: width) { _, now in
        if let animation { withAnimation(animation) { drawn = now } } else { drawn = now }
      }
      .onAppear { drawn = width }
  }
}

/// A view fading in when it's first drawn, by an animation, or at once without one
struct FadeIn: ViewModifier {
  let animation: Animation?
  @State private var shown = false

  func body(content: Content) -> some View {
    content
      .opacity(animation == nil || shown ? 1 : 0)
      .onAppear {
        if let animation { withAnimation(animation) { shown = true } } else { shown = true }
      }
  }
}

extension Part {
  /// A pane's identity among its columns: its key, e.g. its path, or its kind and style
  var paneKey: String { string("key") ?? "\(kind):\(string("style") ?? "")" }
}

/// A pane: its header, its body, scrolling unless it holds code, which scrolls itself, and its
/// footer, in its style, e.g. a card; its right edge drags its width, kept under its key
struct PaneView: View {
  let part: Part
  let width: CGFloat?
  var key: String? = nil
  var resizable = false
  @EnvironmentObject var screen: Screen
  @Environment(\.theme) var theme
  @State private var start: CGFloat?

  // its style's room between what it holds, e.g. an aside's
  var gap: CGFloat? { theme.number(part.string("style") ?? "", "gap") }

  var body: some View {
    let body = part.without(["header", "footer", "menu"])
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(part.all("header").enumerated()), id: \.offset) { _, header in
        VStack(alignment: .leading, spacing: 0) { Parts(parts: header.children) }
        Divider().padding(.vertical, 4)
      }
      if body.holdsCode {
        VStack(alignment: .leading, spacing: gap ?? 4) { Parts(parts: body.children) }
          .frame(maxHeight: .infinity, alignment: .topLeading)
      } else {
        ScrollView(.vertical) {
          VStack(alignment: .leading, spacing: gap ?? 0) { Parts(parts: body.children) }
            .frame(maxWidth: .infinity, alignment: .topLeading)
        }
        // clipped above and below, not at its sides, so a part's style can bleed into the pane's
        // padding, e.g. a selection across the whole column
        .scrollClipDisabled()
        .mask(Rectangle().padding(.horizontal, -200))
        .frame(maxHeight: .infinity)
      }
      ForEach(Array(part.all("footer").enumerated()), id: \.offset) { _, footer in
        VStack(alignment: .leading, spacing: 0) { Parts(parts: footer.children) }
          .frame(maxWidth: .infinity, alignment: .leading)
          .modifier(Styled(style: theme.style(footer.string("style"), selected: false)))
          .padding(.top, 4)
      }
    }
    .modifier(Styled(style: theme.style(part.string("style"), selected: part.flag("selected"), flags: part.flags)))
    .frame(width: width)
    // its own menu, for its empty space
    .contextMenu { MenuItems(menu: part.children.first { $0.kind == "menu" }) }
    .overlay(alignment: .trailing) {
      if resizable, let key {
        // drags its width, from 160 to 800 points; a double-click puts it back
        Color.clear.frame(width: 8).contentShape(Rectangle())
          .onHover { inside in if inside { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() } }
          .gesture(
            DragGesture(minimumDistance: 1)
              .onChanged { drag in
                let from = start ?? width ?? 300
                start = from
                screen.setWidth(min(800, max(160, from + drag.translation.width)), for: key)
              }
              .onEnded { _ in start = nil }
          )
          .onTapGesture(count: 2) { screen.setWidth(nil, for: key) }
      }
    }
  }
}

/// The window's toolbar, from a toolbar part: its title, with its icon, at its leading edge,
/// its buttons at its trailing, on the theme's bar, if it gives one
struct WindowToolbar: ViewModifier {
  let part: Part?
  let theme: Theme
  // whether its screen is the window's own, not one drawn inside another, which leaves the window be
  var owns = true

  func body(content: Content) -> some View {
    if owns { toolbar(content) } else { content }
  }

  // its style, the theme's toolbar unless it names one, with its flags', e.g. large
  var style: [String: Any]? {
    theme.style(part?.string("style") ?? "toolbar", selected: false, flags: part?.flags ?? [])
  }

  // its buttons' icons' size, its style's iconSize, e.g. 16, or a size down from the text's
  var iconSize: CGFloat { (style?["iconSize"] as? NSNumber).map { CGFloat(truncating: $0) } ?? 13 }

  func toolbar(_ content: Content) -> some View {
    let title = part?.all("title").first
    // its buttons before its title at its leading edge, e.g. back and forward, the rest trailing;
    // a for:'s or if:'s buttons in their place, e.g. those shown only when something's picked
    let children = part?.children ?? []
    let titleAt = children.firstIndex { $0.kind == "title" } ?? children.count
    let leading = children.prefix(titleAt).filter { $0.kind == "button" }
    let buttons = children.suffix(from: titleAt).filter { $0.kind == "button" }
    return content
      .navigationTitle(title?.text ?? "")
      .toolbar {
        ToolbarItemGroup(placement: .navigation) {
          ForEach(Array(leading.enumerated()), id: \.offset) { _, button in PartView(part: button).environment(\.iconSize, iconSize) }
        }
        if let title {
          ToolbarItem(placement: .navigation) {
            HStack(spacing: 6) {
              if let icon = title.string("icon"), !icon.isEmpty { IconView(name: icon) }
              (Text(title.text).font(theme.font(weight: .semibold))
                + Text(title.string("detail") ?? "").font(theme.font()))
                .foregroundStyle(theme.gives("barText") ? theme.color("barText") : .primary)
            }
            .environment(\.theme, theme)
            // the pointer's place, as a part's is, for on-hover and on-click
            .modifier(Pointer(part: title))
          }
        }
        // room between the title and the actions, so they sit at the trailing edge
        ToolbarItem(placement: .principal) { Color.clear.frame(minWidth: 8, maxWidth: .infinity) }
        // trailing, as the platform's toolbars keep their actions, a size down
        ToolbarItemGroup(placement: .primaryAction) {
          ForEach(Array(buttons.enumerated()), id: \.offset) { _, button in
            PartView(part: button).environment(\.iconSize, iconSize)
          }
        }
      }
      // its title bar in the theme's bar, by a transparent title bar over the window's own color,
      // as tall as its style says, e.g. a large one's, toolbar large=#true, as the platform's nearest
      .background(
        TitleBar(
          color: theme.nsColor("bar"), height: style?["height"] as? NSNumber,
          shadow: (style?["shadow"] as? NSNumber)?.boolValue ?? false))
  }

}

/// A toolbar part as a bar across the top of a screen drawn inside another, by a screen part:
/// its buttons before its title, its title, then the rest at its trailing edge, on the theme's bar
struct InlineToolbar: View {
  let part: Part
  let theme: Theme

  var body: some View {
    let children = part.children
    let title = children.first { $0.kind == "title" }
    let titleAt = children.firstIndex { $0.kind == "title" } ?? children.count
    let leading = children.prefix(titleAt).filter { $0.kind == "button" }
    let buttons = children.suffix(from: titleAt).filter { $0.kind == "button" }
    let style = theme.style(part.string("style") ?? "toolbar", selected: false, flags: part.flags)
    let height = (style?["height"] as? NSNumber).map { CGFloat(truncating: $0) }
    let size = (style?["size"] as? NSNumber).map { CGFloat(truncating: $0) }
    HStack(spacing: 8) {
      ForEach(Array(leading.enumerated()), id: \.offset) { _, button in PartView(part: button) }
      if let title {
        HStack(spacing: 6) {
          if let icon = title.string("icon"), !icon.isEmpty { IconView(name: icon) }
          (Text(title.text).font(theme.font(size: size, weight: .semibold))
            + Text(title.string("detail") ?? "").font(theme.font(size: size)))
        }
        .lineLimit(1)
      }
      Spacer(minLength: 8)
      ForEach(Array(buttons.enumerated()), id: \.offset) { _, button in PartView(part: button) }
    }
    .environment(\.iconSize, (style?["iconSize"] as? NSNumber).map { CGFloat(truncating: $0) } ?? 13)
    .foregroundStyle(theme.gives("barText") ? theme.color("barText") : .primary)
    .padding(.horizontal, 12)
    .frame(maxWidth: .infinity, minHeight: height ?? 32)
    .background(theme.gives("bar") ? AnyShapeStyle(theme.color("bar")) : AnyShapeStyle(.bar))
    .overlay(alignment: .bottom) { Divider() }
    // a shadow below it, as its style's shadow says, over what's under it
    .shadow(color: .black.opacity((style?["shadow"] as? NSNumber)?.boolValue == true ? 0.18 : 0), radius: 4, y: 2)
    .zIndex(1)
  }
}

/// A screen part: another screen of the program, drawn here with its own state and actions, as in
/// a window of its own. Given a width and height, it's drawn at that size, centered, scaled down
/// to fit the room it has, e.g. a phone's in a preview; without them it fills the room.
struct ScreenPart: View {
  let part: Part
  @StateObject private var inner: Screen
  // the screen it's in, whose window fits it with fits=#true
  @EnvironmentObject var outer: Screen
  @State private var fitted = false

  init(part: Part, connection: Connection) {
    self.part = part
    _inner = StateObject(wrappedValue: Screen(connection: connection, path: part.text))
  }

  var body: some View {
    let width = part.number("width") ?? 0
    let height = part.number("height") ?? 0
    let drawn = ScreenView(screen: inner, embedded: true)
    // one container, so a change of size, e.g. a phone's to fitting, keeps its screen running,
    // not stopped as one way of drawing it goes and started again as the other comes
    ZStack(alignment: .topLeading) { sized(drawn, width: width, height: height) }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .onAppear { inner.start() }
      .onDisappear { inner.stop() }
      // with fits=#true, its window fits it once it's first drawn, e.g. a preview of a fragment
      .onChange(of: inner.parts.count) {
        guard part.flag("fits"), !fitted, !inner.parts.isEmpty else { return }
        fitted = true
        // once what it drew is laid out
        DispatchQueue.main.async { outer.resize?(nil) }
      }
  }

  @ViewBuilder func sized(_ drawn: ScreenView, width: CGFloat, height: CGFloat) -> some View {
    if width > 0, height > 0 {
      GeometryReader { room in
        let scale = min(1, room.size.width / width, room.size.height / height)
        // one wider than it, e.g. a desktop's layout on a phone, cut off at its trailing edge,
        // not both
        drawn
          .frame(width: width, height: height, alignment: .topLeading)
          .clipped()
          .scaleEffect(scale)
          .frame(width: room.size.width, height: room.size.height)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    } else {
      // wider than its room, cut off at its trailing edge, not both
      drawn.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
  }
}

/// The window's title bar in a color, e.g. the theme's bar: transparent, over the window's
/// background in that color, or the platform's own with none
struct TitleBar: NSViewRepresentable {
  let color: NSColor?
  // its toolbar's height in points, e.g. 52, as the platform's nearest: tall from 44, else compact
  var height: NSNumber? = nil
  // a shadow below it, as its style's shadow says, else the platform's own line
  var shadow = false

  func makeNSView(context: Context) -> NSView { NSView() }

  func updateNSView(_ view: NSView, context: Context) {
    DispatchQueue.main.async {
      guard let window = view.window else { return }
      window.titlebarAppearsTransparent = color != nil
      window.backgroundColor = color ?? .windowBackgroundColor
      window.toolbarStyle = (height?.doubleValue ?? 0) >= 44 ? .unified : .unifiedCompact
      window.titlebarSeparatorStyle = shadow ? .shadow : .automatic
    }
  }
}

/// The screen's keys, caught in its window wherever its focus is, e.g. mod+[ for back; a key
/// without mod is left to a field or code being typed in
struct KeyCatcher: NSViewRepresentable {
  let keys: [Part]
  let screen: Screen

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeNSView(context: Context) -> NSView {
    let view = NSView()
    context.coordinator.monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak view] event in
      guard let view, event.window === view.window else { return event }
      return context.coordinator.handle(event) ? nil : event
    }
    return view
  }

  func updateNSView(_ view: NSView, context: Context) {
    context.coordinator.keys = keys
    context.coordinator.screen = screen
  }

  static func dismantleNSView(_ view: NSView, coordinator: Coordinator) {
    if let monitor = coordinator.monitor { NSEvent.removeMonitor(monitor) }
  }

  final class Coordinator {
    var monitor: Any?
    var keys: [Part] = []
    weak var screen: Screen?

    // e.g. mod+shift+n, as a key part names it
    func handle(_ event: NSEvent) -> Bool {
      let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
      var names: [String] = []
      if flags.contains(.command) { names.append("mod") }
      if flags.contains(.shift) { names.append("shift") }
      if flags.contains(.option) { names.append("alt") }
      let special: [UInt16: String] = [126: "up", 125: "down", 123: "left", 124: "right", 36: "enter", 76: "enter", 51: "delete", 117: "delete", 53: "escape"]
      let key = special[event.keyCode] ?? (event.charactersIgnoringModifiers ?? "").lowercased()
      names.append(key)
      let combo = names.joined(separator: "+")
      guard let found = keys.first(where: { $0.text.lowercased() == combo }) else { return false }
      // plain keys stay with a field or code being typed in
      let typing = event.window?.firstResponder is NSTextView
      if typing && !flags.contains(.command) { return false }
      MainActor.assumeIsolated { screen?.act(found.actions["on-press"]) }
      return true
    }
  }
}

/// A field's border: the platform's rounded one, or none, e.g. a comment edited in place
struct FieldBorder: ViewModifier {
  let bordered: Bool

  func body(content: Content) -> some View {
    if bordered { content.textFieldStyle(.roundedBorder) } else { content.textFieldStyle(.plain) }
  }
}

/// Whether the pointer's on a part, kept only for one whose style changes with it
struct Pointing: ViewModifier {
  let tracking: Bool
  @Binding var pointing: Bool

  func body(content: Content) -> some View {
    if tracking { content.onHover { pointing = $0 } } else { content }
  }
}

/// The pointer's place: the parts it's in, the innermost the one hovered, and the screen's
/// on-hover told as it changes, for a screen that has an on-hover or on-click
struct Pointer: ViewModifier {
  let part: Part
  @EnvironmentObject var screen: Screen

  func body(content: Content) -> some View {
    if screen.actions["on-hover"] != nil || screen.actions["on-click"] != nil {
      content.onHover { inside in
        if inside { screen.pointedAt[part.at] = part } else { screen.pointedAt.removeValue(forKey: part.at) }
        screen.hover()
      }
    } else {
      content
    }
  }
}

/// Any part's on-tap, e.g. a row's or a pane's, as a button's is: a tap on it, not the parts
/// it's in, and its on-double-tap; a button takes its own
struct Tapped: ViewModifier {
  let part: Part
  @EnvironmentObject var screen: Screen

  func body(content: Content) -> some View {
    // an entry's too, for a tap on its style's padding, outside its button, so it takes a tap
    // across its whole column
    // and any part's on-double-tap, e.g. a comment's, which Tapping tells from a tap
    if part.actions["on-tap"] != nil || part.actions["on-double-tap"] != nil, part.kind != "button" {
      if part.kind == "text" {
        // alongside its links' own clicks, e.g. a comment's
        content.contentShape(Rectangle()).simultaneousGesture(TapGesture().onEnded { Tapping.tap(part, on: screen) })
      } else {
        content.contentShape(Rectangle()).onTapGesture { Tapping.tap(part, on: screen) }
      }
    } else {
      content
    }
  }
}

/// Any part's on-delay, sent once its delay after it's first drawn, as setTimeout does, e.g. a
/// toast clearing itself. A redraw with the same action keeps the wait it started, since the
/// task's id is the same; one without it, or another, restarts or stops it, and a part no
/// longer drawn cancels it. With hold, it doesn't wait while the pointer's over it, and waits
/// the whole time again once it leaves
struct Delayed: ViewModifier {
  let part: Part
  @EnvironmentObject var screen: Screen
  @State private var hovered = false

  func body(content: Content) -> some View {
    if let action = part.actions["on-delay"] {
      let milliseconds = (action["delay"] as? NSNumber)?.doubleValue ?? 0
      let holds = (action["hold"] as? NSNumber)?.boolValue ?? false
      let held = holds && hovered
      let bindings = action["bindings"].flatMap { try? JSONSerialization.data(withJSONObject: $0, options: .sortedKeys) }
      let waiting = "\(action["id"] ?? "") \(bindings.map { String(decoding: $0, as: UTF8.self) } ?? "") \(held)"
      content
        .onHover { if holds { hovered = $0 } }
        .task(id: waiting) {
          guard !held else { return }
          try? await Task.sleep(for: .milliseconds(milliseconds))
          if !Task.isCancelled { screen.act(action) }
        }
    } else {
      content
    }
  }
}

/// A layer's parts, letting the pointer through: over a part, filling it, or at a corner, as
/// big as they are, unless it's interactive, e.g. a toast, whose parts take it; and the layer's
/// own on-delay, since it isn't drawn as a part
struct LayerParts: View {
  let layer: Part
  let fills: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(layer.children.enumerated()), id: \.offset) { _, part in
        if fills {
          PartView(part: part).environment(\.fills, true)
        } else {
          PartView(part: part)
        }
      }
    }
    .allowsHitTesting(layer.flag("interactive"))
    .modifier(Delayed(part: layer))
  }
}

/// The layers over a part, by its at, as big as it is
struct LayersOver: View {
  let at: String
  @EnvironmentObject var screen: Screen

  var body: some View {
    ForEach(Array((screen.layersOver[at] ?? []).enumerated()), id: \.offset) { _, layer in
      LayerParts(layer: layer, fills: true)
    }
  }
}

/// The screen's layers at a corner or edge, by align=, over it
struct CornerLayers: View {
  @ObservedObject var screen: Screen

  var body: some View {
    ZStack {
      ForEach(Array(screen.cornerLayers.enumerated()), id: \.offset) { _, layer in
        let alignments: [String: Alignment] = [
          "top-leading": .topLeading, "top": .top, "top-trailing": .topTrailing, "leading": .leading,
          "center": .center, "trailing": .trailing, "bottom-leading": .bottomLeading, "bottom": .bottom,
          "bottom-trailing": .bottomTrailing,
        ]
        LayerParts(layer: layer, fills: false)
          .frame(
            maxWidth: .infinity, maxHeight: .infinity,
            alignment: alignments[layer.string("align") ?? ""] ?? .topLeading)
      }
    }
    // each layer's parts let the pointer through, or take it, by LayerParts; the room around
    // them, transparent, never does
    .environmentObject(screen)
  }
}

/// The keys held, told to the screen's on-hover as they change, and a click its on-click takes,
/// with its keys held, taken before the part under it gets it, e.g. a button's tap
struct KeysAndClicks: NSViewRepresentable {
  let screen: Screen

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeNSView(context: Context) -> NSView {
    let view = NSView()
    let coordinator = context.coordinator
    coordinator.view = view
    coordinator.monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .flagsChanged, .mouseMoved]) {
      event in
      // a local monitor runs on the main thread
      MainActor.assumeIsolated { coordinator.took(event) } ? nil : event
    }
    return view
  }

  func updateNSView(_ view: NSView, context: Context) {
    context.coordinator.screen = screen
    view.window?.acceptsMouseMovedEvents = true
  }

  static func dismantleNSView(_ view: NSView, coordinator: Coordinator) {
    if let monitor = coordinator.monitor { NSEvent.removeMonitor(monitor) }
  }

  @MainActor
  final class Coordinator {
    var monitor: Any?
    weak var screen: Screen?
    weak var view: NSView?

    // whether it took the event, a click the screen's on-click took
    func took(_ event: NSEvent) -> Bool {
      guard let view, event.window === view.window, let screen else { return false }
      // the keys held, as they change, e.g. option pressed, or let go in another window
      let keys = Screen.held()
      if keys != screen.keys {
        screen.keys = keys
        screen.hover()
      }
      return event.type == .leftMouseDown && screen.click()
    }
  }
}

/// Text shown as code: in the theme's monospace, colored by its KDL tokens as code's editor colors
/// them, e.g. a debugger's variable, x = 1, or the line a frame runs next. Its tokens come from its
/// program, as Index.String kdlTokens answers them, kept by text, since many are drawn at once.
struct CodeText: View {
  let text: String
  var size: CGFloat?
  @EnvironmentObject var screen: Screen
  @Environment(\.theme) var theme
  @State private var tokens: [[String: Any]] = []

  @MainActor static var kept: [String: [[String: Any]]] = [:]

  var body: some View {
    Text(colored)
      .font(theme.font(size: size ?? theme.codeFont.pointSize, monospaced: true))
      .task(id: text) {
        if let found = Self.kept[text] { return tokens = found }
        let found = await screen.connection.tokens(text)
        if Self.kept.count > 2000 { Self.kept.removeAll() }
        Self.kept[text] = found
        tokens = found
      }
  }

  // each token in its kind's color, e.g. a name's, an equals sign's and a string's, the rest plain
  var colored: AttributedString {
    let whole = text as NSString
    var shown = AttributedString()
    var at = 0
    let sorted = tokens.compactMap { token -> (Int, Int, String)? in
      guard let from = (token["from"] as? NSNumber)?.intValue, let to = (token["to"] as? NSNumber)?.intValue,
        let kind = token["kind"] as? String
      else { return nil }
      return (from, to, kind)
    }.sorted { $0.0 < $1.0 }
    for (from, to, kind) in sorted where from >= at && to <= whole.length && to > from {
      if from > at { shown += AttributedString(whole.substring(with: NSRange(location: at, length: from - at))) }
      var piece = AttributedString(whole.substring(with: NSRange(location: from, length: to - from)))
      if let color = theme.codeColor(kind) { piece.foregroundColor = Color(nsColor: color) }
      shown += piece
      at = to
    }
    if at < whole.length { shown += AttributedString(whole.substring(from: at)) }
    return shown
  }
}
