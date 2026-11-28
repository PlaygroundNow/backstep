#if os(macOS)
import AppKit
import CoreText
import SwiftUI

/// A screen's theme, UI.Theme as UI.Screens theme answers it: its palette's colors by name, each
/// light and dark, its styles, which style= names, code's colors by its tokens' kinds, and its
/// fonts, size and corners. A palette name with no color is the platform's own, e.g. muted
/// secondary text, so a screen with no theme of its own looks native.
struct Theme {
  var palette: [String: [String: Any]] = [:]
  var styles: [String: [String: Any]] = [:]
  var code: [String: [String: Any]] = [:]
  var icons: [String: [String: Any]] = [:]
  var font: String?
  var monospace: String?
  var size: CGFloat?
  var radius: CGFloat?
  /// Light, dark or system, as its window takes it
  var appearance: String?
  /// Its text size as a scale, e.g. 1.1 for textSize=110, which every view drawn in it scales its
  /// text by, its code and inherited entries among them
  var scale: CGFloat = 1

  init(_ data: Any? = nil) {
    let theme = data as? [String: Any] ?? [:]
    palette = theme["palette"] as? [String: [String: Any]] ?? [:]
    styles = theme["styles"] as? [String: [String: Any]] ?? [:]
    code = theme["code"] as? [String: [String: Any]] ?? [:]
    icons = theme["icons"] as? [String: [String: Any]] ?? [:]
    font = theme["font"] as? String
    monospace = theme["monospace"] as? String
    size = (theme["size"] as? NSNumber).map { CGFloat(truncating: $0) }
    radius = (theme["radius"] as? NSNumber).map { CGFloat(truncating: $0) }
    appearance = theme["appearance"] as? String
    if let size = (theme["textSize"] as? NSNumber).map({ CGFloat(truncating: $0) }), size > 0 { scale = size / 100 }
  }

  /// A color by its palette's name, e.g. muted, or as it is, e.g. #2f7fc1
  func color(_ name: String) -> Color {
    if let ns = nsColor(name) { return Color(nsColor: ns) }
    switch name {
    case "text": return .primary
    case "muted": return .secondary
    case "accent": return .accentColor
    case "selected": return Color.accentColor.opacity(0.22)
    case "background": return Color(nsColor: .windowBackgroundColor)
    case "surface": return Color(nsColor: .controlBackgroundColor)
    case "well": return Color(nsColor: .underPageBackgroundColor)
    case "line": return Color(nsColor: .separatorColor)
    case "bar": return .clear
    // the kinds' icons
    case "ref": return .orange
    case "slot": return .blue
    case "value": return .green
    case "event": return .orange
    case "code": return .yellow
    case "view": return .purple
    default: return .primary
    }
  }

  /// The theme's own color for a name, if it gives one
  func nsColor(_ name: String) -> NSColor? {
    if name.hasPrefix("#") { return Self.hex(name) }
    guard let entry = palette[name] else { return nil }
    return Self.pair(entry)
  }

  func gives(_ name: String) -> Bool { palette[name] != nil }

  /// Its text's font: the theme's at its size, or the platform's
  func font(size: CGFloat? = nil, weight: Font.Weight = .regular, italic: Bool = false, monospaced: Bool = false) -> Font {
    // at the viewer's text size, e.g. a size up at 110
    let points = (size ?? self.size ?? NSFont.systemFontSize) * scale
    let name = monospaced ? monospace : font
    var font: Font =
      if let name, NSFont(name: name, size: points) != nil {
        .custom(name, size: points)
      } else if monospaced {
        .system(size: points, design: .monospaced)
      } else {
        .system(size: points)
      }
    font = font.weight(weight)
    return italic ? font.italic() : font
  }

  /// A style by name, e.g. tree. Its macOS style goes over it, as UI.Renderer.macos draws it, its
  /// hovered over that while the pointer's on it, and its selected over that when it's the one
  /// chosen. Its other styles are flags': each goes over it when the part has it, e.g. large for
  /// toolbar large=#true. An empty value, e.g. line="", is none
  func style(_ name: String?, selected: Bool, hovered: Bool = false, flags: Set<String> = []) -> [String: Any]? {
    guard let name, var style = styles[name] else { return nil }
    let chosen = style.removeValue(forKey: "selected") as? [String: Any]
    let pointed = style.removeValue(forKey: "hovered") as? [String: Any]
    let own = style.removeValue(forKey: "macos") as? [String: Any]
    style.removeValue(forKey: "web")
    let flagged = style.filter { $0.value is [String: Any] }
    for key in flagged.keys { style.removeValue(forKey: key) }
    if let own { style.merge(own) { $1 } }
    for (flag, over) in flagged where flags.contains(flag) {
      if let over = over as? [String: Any] { style.merge(over) { $1 } }
    }
    if hovered, let pointed { style.merge(pointed) { $1 } }
    if selected, let chosen { style.merge(chosen) { $1 } }
    return style.filter { ($0.value as? String) != "" }
  }

  /// Whether a style changes while the pointer's on it, so only those parts track it
  func hovers(_ name: String?) -> Bool { name.flatMap { styles[$0]?["hovered"] } != nil }


  /// A style's number, e.g. columns' gap
  func number(_ style: String, _ key: String) -> CGFloat? {
    (self.style(style, selected: false)?[key] as? NSNumber).map { CGFloat(truncating: $0) }
  }

  // code: its font, and each kind's color and whether it's italic
  var codeFont: NSFont {
    let points = ((size ?? NSFont.systemFontSize) - 1) * scale
    return monospace.flatMap { NSFont(name: $0, size: points) }
      ?? .monospacedSystemFont(ofSize: points, weight: .regular)
  }

  func codeColor(_ kind: String) -> NSColor? { code[kind].flatMap(Self.pair) }
  func codeItalic(_ kind: String) -> Bool { (code[kind]?["italic"] as? NSNumber)?.boolValue ?? false }

  static func pair(_ entry: [String: Any]) -> NSColor? {
    let light = (entry["light"] as? String).flatMap(hex)
    let dark = (entry["dark"] as? String).flatMap(hex)
    guard let either = light ?? dark else { return nil }
    let (inLight, inDark) = (light ?? either, dark ?? either)
    return NSColor(name: nil) { appearance in
      appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? inDark : inLight
    }
  }

  // e.g. #2f7fc1
  static func hex(_ text: String) -> NSColor? {
    let digits = text.hasPrefix("#") ? String(text.dropFirst()) : text
    guard digits.count == 6, let value = Int(digits, radix: 16) else { return nil }
    return NSColor(
      srgbRed: CGFloat((value >> 16) & 0xff) / 255, green: CGFloat((value >> 8) & 0xff) / 255,
      blue: CGFloat(value & 0xff) / 255, alpha: 1)
  }
}

/// An icon of the theme, by name, e.g. code: its SF Symbol in its palette's color
struct IconView: View {
  let name: String
  @Environment(\.theme) var theme
  // its size where it's drawn, e.g. smaller in a toolbar, else a little under the text's
  @Environment(\.iconSize) var size

  var body: some View {
    if let icon = theme.icons[name], let symbol = icon["symbol"] as? String {
      // a little under the text's size, filled by its gradient, as v2's, or its color
      // a size set where it's drawn, e.g. a toolbar's, which sizes its symbols itself, as a frame
      let image = Group {
        if let size {
          Image(systemName: symbol).resizable().scaledToFit().frame(width: size, height: size)
        } else {
          Image(systemName: symbol)
            .font(.system(size: (theme.size ?? NSFont.systemFontSize) * 0.85 * theme.scale))
            .frame(width: 16)
        }
      }
      if let from = icon["from"] as? String, let to = icon["to"] as? String {
        image.foregroundStyle(LinearGradient(colors: [theme.color(from), theme.color(to)], startPoint: .top, endPoint: .bottom))
      } else {
        image.foregroundStyle((icon["color"] as? String).map(theme.color) ?? Color.primary)
      }
    }
  }
}

private struct ThemeKey: EnvironmentKey { static let defaultValue = Theme() }
private struct IconSize: EnvironmentKey { static let defaultValue: CGFloat? = nil }

extension EnvironmentValues {
  var theme: Theme {
    get { self[ThemeKey.self] }
    set { self[ThemeKey.self] = newValue }
  }
  var iconSize: CGFloat? {
    get { self[IconSize.self] }
    set { self[IconSize.self] = newValue }
  }
}

/// How a part shows by its theme's style: its text's font, weight and color, then its padding,
/// fill, corners and edge
extension Animation {
  /// An animation by a style's easing and duration in milliseconds: ease, ease-in, ease-out,
  /// ease-in-out, linear or spring, or none, at once, without a duration
  static func named(_ easing: String?, milliseconds: Double?) -> Animation? {
    guard let milliseconds, milliseconds > 0 else { return nil }
    let seconds = milliseconds / 1000
    switch easing {
    case "linear": return .linear(duration: seconds)
    case "ease-in": return .easeIn(duration: seconds)
    case "ease-out": return .easeOut(duration: seconds)
    case "spring": return .spring(duration: seconds)
    case "ease": return .timingCurve(0.25, 0.1, 0.25, 1, duration: seconds)
    default: return .easeInOut(duration: seconds)
    }
  }
}

struct Styled: ViewModifier {
  let style: [String: Any]?
  @Environment(\.theme) var theme

  func body(content: Content) -> some View {
    guard let style else { return AnyView(content) }
    let number = { (key: String) in (style[key] as? NSNumber).map { CGFloat(truncating: $0) } }
    var view = AnyView(content)

    let weight = style["weight"] as? String
    let italic = (style["italic"] as? NSNumber)?.boolValue ?? false
    let size = number("size")
    let font = style["font"] as? String
    if weight != nil || italic || size != nil || font != nil {
      let weights: [String: Font.Weight] = ["light": .light, "regular": .regular, "medium": .medium, "semibold": .semibold, "bold": .bold]
      var picked = theme.font(
        size: size, weight: weights[weight ?? ""] ?? .regular, italic: italic, monospaced: font == "monospace")
      if let font, font != "monospace", NSFont(name: font, size: size ?? 13) != nil {
        picked = .custom(font, size: size ?? theme.size ?? NSFont.systemFontSize)
      }
      view = AnyView(view.font(picked))
    }
    if let color = style["color"] as? String {
      view = AnyView(view.foregroundStyle(theme.color(color)))
    }
    if let padding = number("padding") {
      view = AnyView(view.padding(padding))
    }
    // its background reaching past its sides into what holds it's padding, its content kept where
    // it was, e.g. a column's selection across the whole column
    let bleed = number("bleed") ?? 0
    if bleed > 0 { view = AnyView(view.padding(.horizontal, bleed)) }
    let corners = RoundedRectangle(cornerRadius: number("radius") ?? 0)
    if let background = style["background"] as? String {
      view = AnyView(view.background(theme.color(background), in: corners))
    }
    if let line = style["line"] as? String {
      view = AnyView(view.overlay(corners.stroke(theme.color(line), lineWidth: number("width") ?? 1)))
    }
    if (style["shadow"] as? NSNumber)?.boolValue == true {
      view = AnyView(view.shadow(color: .black.opacity(0.13), radius: 5, y: 2))
    }
    // and taking a tap there too, e.g. an entry's across its whole column
    if bleed > 0 { view = AnyView(view.contentShape(Rectangle()).padding(.horizontal, -bleed)) }
    return view
  }
}

/// The fonts a theme can name and every renderer has, registered for this process from the web
/// renderer's own, e.g. web/fonts: Lexend and JetBrains Mono, as .woff2
public enum Fonts {
  /// Registers each .woff2 in a folder, off the main thread, since registering waits on the
  /// main queue, which a launching app's start holds
  public static func register(folder: URL) {
    DispatchQueue.global(qos: .userInitiated).async {
      let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
      for font in files where font.pathExtension == "ttf" {
        CTFontManagerRegisterFontsForURL(font as CFURL, .process, nil)
      }
    }
  }
}
#endif
