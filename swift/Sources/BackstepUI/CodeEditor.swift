#if os(macOS)
import AppKit
import SwiftUI

/// Code in an NSTextView, with native editing, undo, find and services. It's in a monospaced
/// font, unwrapped, with line numbers. It's highlighted by the KDL tokens its program's runtime
/// answers, as Index.String kdlTokens, so every editor colors code alike. It keeps what's typed
/// unless the program changes it, e.g. another selection. It scrolls to a line when it's given
/// one, and command-s calls save. It takes the room it's given and no more, so a long text
/// scrolls rather than growing the window.
struct CodeEditor: NSViewRepresentable {
  // its font and code's colors
  let theme: Theme
  let text: String
  let line: Int
  /// The cursor's column on line, from 1, e.g. at the end of a property; its start with none
  var column: Int = 0
  /// Whether it takes the keys as it's scrolled to its line, e.g. a source opened to edit
  var focused = false
  // with line, the last of the lines highlighted, e.g. a part option-clicked, until the user
  // clicks or types in it, or 0 for none
  var through: Int = 0
  // the palette's color the highlight takes, e.g. failed, or selected for none
  var mark: String = ""
  // a line pointed at by an arrow in its gutter, e.g. where a debugged run is stopped, or 0
  var pointer: Int = 0
  let changed: (String) -> Void
  let save: () -> Void
  // the text's tokens, each its kind and its from and to in UTF-16 code units
  let tokens: (String) async -> [[String: Any]]

  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeNSView(context: Context) -> NSView {
    let scroll = NSScrollView()
    scroll.hasVerticalScroller = true
    scroll.hasHorizontalScroller = true
    scroll.autohidesScrollers = true
    scroll.borderType = .noBorder
    scroll.drawsBackground = true

    // TextKit 1, for its layout manager, which the line numbers read
    let editor = SavingTextView(usingTextLayoutManager: false)
    editor.minSize = .zero
    editor.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
    editor.isVerticallyResizable = true
    editor.isHorizontallyResizable = true
    // sized to its longest line, never narrower than its view, not autoresized: autoresizing
    // takes away what its view loses, e.g. when a pane beside it widens, cutting its lines off
    editor.autoresizingMask = []
    editor.textContainer?.widthTracksTextView = false
    editor.textContainer?.containerSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)

    editor.font = theme.codeFont
    editor.textColor = .textColor
    editor.isRichText = false
    editor.allowsUndo = true
    editor.usesFindBar = true
    editor.isIncrementalSearchingEnabled = true
    editor.isAutomaticQuoteSubstitutionEnabled = false
    editor.isAutomaticDashSubstitutionEnabled = false
    editor.isAutomaticTextReplacementEnabled = false
    editor.isAutomaticSpellingCorrectionEnabled = false
    editor.isContinuousSpellCheckingEnabled = false
    editor.textContainerInset = NSSize(width: 4, height: 6)
    editor.delegate = context.coordinator
    scroll.documentView = editor

    // its line numbers in a gutter beside it, a view of their own, as NSScrollView's rulers
    // don't lay out beside their text when SwiftUI hosts them, both laid out from its size
    let numbers = LineNumbers(textView: editor, scrollView: scroll)
    let container = EditorContainer(numbers: numbers, scroll: scroll)
    // since macOS 14 a view draws outside its bounds unless told not to, e.g. a line number
    // only partly in view, below the editor
    numbers.clipsToBounds = true
    scroll.clipsToBounds = true

    context.coordinator.editor = editor
    context.coordinator.scroll = scroll
    context.coordinator.numbers = numbers
    // its view resized, e.g. its window or a pane beside it, it's fitted again to its text
    scroll.contentView.postsFrameChangedNotifications = true
    NotificationCenter.default.addObserver(
      context.coordinator, selector: #selector(Coordinator.fit), name: NSView.frameDidChangeNotification,
      object: scroll.contentView)
    return container
  }

  func updateNSView(_ container: NSView, context: Context) {
    let coordinator = context.coordinator
    guard let scroll = coordinator.scroll, let editor = scroll.documentView as? SavingTextView else { return }
    coordinator.changed = changed
    coordinator.tokens = tokens
    editor.save = save
    if coordinator.theme?.code.description != theme.code.description || coordinator.theme?.monospace != theme.monospace
      || coordinator.theme?.palette.description != theme.palette.description || coordinator.theme?.scale != theme.scale
    {
      coordinator.theme = theme
      editor.font = theme.codeFont
      // on its theme's surface, as its pane is
      let surface = theme.nsColor("surface") ?? .textBackgroundColor
      editor.backgroundColor = surface
      scroll.backgroundColor = surface
      coordinator.numbers?.background = surface
      coordinator.numbers?.scale = theme.scale
      coordinator.numbers?.needsDisplay = true
      coordinator.highlight()
      coordinator.fit()
    }

    // what the user typed stays, unless the program changed it
    if text != coordinator.drawn {
      coordinator.drawn = text
      if editor.string != text {
        coordinator.moving = true
        editor.string = text
        // from its start, not scrolled along to where setting it left the cursor
        editor.setSelectedRange(NSRange(location: 0, length: 0))
        coordinator.moving = false
        // again once it's laid out, since it's set before it has a width, when keeping its
        // cursor in view scrolls it along
        DispatchQueue.main.async {
          editor.scrollRangeToVisible(NSRange(location: 0, length: 0))
          scroll.contentView.scroll(to: NSPoint(x: 0, y: scroll.contentView.bounds.origin.y))
          scroll.reflectScrolledClipView(scroll.contentView)
        }
        coordinator.line = nil
        coordinator.fit()
        coordinator.highlight()
      }
    }
    // the line pointed at, as the program gives it; edits move it along with its line after
    if coordinator.pointer != pointer {
      coordinator.pointer = pointer
      coordinator.numbers?.pointer = pointer
      coordinator.numbers?.pointerColor = theme.nsColor("pointer") ?? .systemYellow
      coordinator.numbers?.stopColor = theme.nsColor("stop") ?? .systemRed
      coordinator.numbers?.needsDisplay = true
    }
    if line != coordinator.line || column != coordinator.column || through != coordinator.through
      || mark != coordinator.color
    {
      coordinator.line = line
      coordinator.column = column
      coordinator.through = through
      coordinator.color = mark
      coordinator.moving = true
      scrollTo(line, column: column, in: editor)
      if focused, let editor = editor as? SavingTextView { DispatchQueue.main.async { editor.focus() } }
      coordinator.moving = false
      coordinator.mark(from: line, through: through)
    }
  }

  // the room it's given, whatever its text, so the window never grows to fit it
  func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSView, context: Context) -> CGSize? {
    CGSize(width: proposal.width ?? 400, height: proposal.height ?? 160)
  }

  private func scrollTo(_ line: Int, column: Int = 0, in editor: NSTextView) {
    guard line >= 1 else { return }
    let text = editor.string as NSString
    var location = 0
    for _ in 1..<line {
      let next = text.range(of: "\n", options: [], range: NSRange(location: location, length: text.length - location))
      guard next.location != NSNotFound else { break }
      location = next.location + 1
    }
    // at its column, kept on its line
    let end = text.range(of: "\n", options: [], range: NSRange(location: min(location, text.length), length: text.length - min(location, text.length)))
    let lineEnd = end.location == NSNotFound ? text.length : end.location
    let range = NSRange(location: min(location + max(column - 1, 0), lineEnd), length: 0)
    editor.setSelectedRange(range)
    center(range, in: editor, tries: 10)
  }

  // the line in the middle of the view, as the web's editor puts it, e.g. a search's match, once
  // it's laid out and has its size. A pane just made, e.g. by opening a slot, has none on the next
  // turn of the run loop, when scrolling it would do nothing and leave it at its top, so it waits
  // a few turns for one
  private func center(_ range: NSRange, in editor: NSTextView, tries: Int) {
    DispatchQueue.main.async {
      guard let scroll = editor.enclosingScrollView, let layout = editor.layoutManager,
        let container = editor.textContainer
      else { return }
      let visible = scroll.contentView.bounds
      if visible.height < 1 {
        if tries > 0 { center(range, in: editor, tries: tries - 1) }
        return
      }
      layout.ensureLayout(for: container)
      let length = (editor.string as NSString).length
      let line =
        range.location < length
        ? layout.lineFragmentRect(forGlyphAt: layout.glyphIndexForCharacter(at: range.location), effectiveRange: nil)
        : layout.extraLineFragmentRect
      let middle = line.midY + editor.textContainerOrigin.y
      let top = max(0, min(middle - visible.height / 2, editor.frame.height - visible.height))
      scroll.contentView.scroll(to: NSPoint(x: visible.origin.x, y: top))
      scroll.reflectScrolledClipView(scroll.contentView)
    }
  }

  @MainActor
  final class Coordinator: NSObject, NSTextViewDelegate {
    weak var editor: NSTextView?
    weak var scroll: NSScrollView?
    weak var numbers: LineNumbers?
    var drawn: String?
    var line: Int?
    var column: Int?
    var through: Int?
    var color = ""
    // the selection being set by the program, not the user, e.g. scrolling to a line
    var moving = false
    // the lines highlighted, if any, and which they are now, moved along by edits above them
    private var marked: NSRange?
    private var markedLines = (from: 0, through: 0)
    // the line pointed at as the program last gave it
    var pointer = 0
    // the edit about to be made: where, and how many lines it adds, less those it takes away
    private var edit: (location: Int, lines: Int)?
    var changed: (String) -> Void = { _ in }
    var tokens: (String) async -> [[String: Any]] = { _ in [] }
    var theme: Theme?
    private var pending: Task<Void, Never>?

    /// Its text view as wide as its longest line, and at least as wide and tall as its view
    @objc func fit() {
      guard let editor, let scroll else { return }
      editor.minSize = scroll.contentSize
      editor.sizeToFit()
    }

    /// The lines from one through another, highlighted behind the text, not part of it, so
    /// it's neither selected nor undone, or none for through before from
    func mark(from line: Int, through last: Int) {
      unmark()
      guard let editor, let layout = editor.layoutManager, line >= 1, last >= line else { return }
      let text = editor.string as NSString
      var start = 0
      var lineNumber = 1
      var found: NSRange?
      while start <= text.length {
        let range = text.lineRange(for: NSRange(location: start, length: 0))
        if lineNumber == line { found = NSRange(location: range.location, length: 0) }
        if lineNumber == last, let begun = found {
          found = NSRange(location: begun.location, length: NSMaxRange(range) - begun.location)
          break
        }
        if NSMaxRange(range) >= text.length { break }
        start = NSMaxRange(range)
        lineNumber += 1
      }
      guard let range = found, range.length > 0 else { return }
      let color =
        theme?.nsColor(color.isEmpty ? "selected" : color) ?? theme?.nsColor("selected")
        ?? NSColor.selectedTextBackgroundColor
      layout.addTemporaryAttribute(.backgroundColor, value: color, forCharacterRange: range)
      marked = range
      markedLines = (line, last)
    }

    /// The highlighted lines, if any, highlighted no longer: all of the text's, since an edit
    /// may have moved them
    func unmark() {
      guard marked != nil, let editor, let layout = editor.layoutManager else { return }
      let length = (editor.string as NSString).length
      layout.removeTemporaryAttribute(.backgroundColor, forCharacterRange: NSRange(location: 0, length: length))
      marked = nil
    }

    // where a line starts in a text, from 1, or its end past its last
    private func start(of line: Int, in text: NSString) -> Int {
      var at = 0
      var number = 1
      while number < line, at < text.length {
        at = NSMaxRange(text.lineRange(for: NSRange(location: at, length: 0)))
        number += 1
      }
      return at
    }

    // an edit about to be made, e.g. Enter above the line that failed: how many lines it adds
    func textView(_ textView: NSTextView, shouldChangeTextIn range: NSRange, replacementString text: String?) -> Bool {
      let old = textView.string as NSString
      let removed = old.substring(with: range).filter { $0 == "\n" }.count
      let added = (text ?? "").filter { $0 == "\n" }.count
      edit = (range.location, added - removed)
      return true
    }

    // the highlighted lines and the line pointed at moved along with an edit above them, e.g. a
    // line added, so they stay on the line that failed; one with no color of its own is done.
    // An edit is above a line if it starts at or before where the line starts in the text after
    // it: one above shifts the line's start no earlier than the edit, one in it or below doesn't
    private func follow(_ change: (location: Int, lines: Int), in text: NSString) {
      if marked != nil {
        if color.isEmpty { unmark() } else {
          let moves = change.location <= start(of: markedLines.from, in: text)
          let shift = moves ? change.lines : 0
          mark(from: markedLines.from + shift, through: markedLines.through + shift)
        }
      }
      if let numbers, numbers.pointer > 0, change.location <= start(of: numbers.pointer, in: text) {
        numbers.pointer += change.lines
        numbers.needsDisplay = true
      }
    }

    // the user moved the cursor, e.g. by a click: the highlight's done, unless it's in a color
    // of its own, e.g. a debugged run's failed line, which stays until the program moves it
    func textViewDidChangeSelection(_ notification: Notification) {
      if !moving, color.isEmpty { unmark() }
    }

    func textDidChange(_ notification: Notification) {
      guard let editor = notification.object as? NSTextView else { return }
      if let change = edit {
        edit = nil
        follow(change, in: editor.string as NSString)
      } else {
        unmark()
      }
      // drawn stays the text the program last gave, so a redraw that gives the same, e.g. a
      // hover while option's held to move by words, keeps what's been typed since
      changed(editor.string)
      highlight(after: .milliseconds(120))
    }

    /// Colors the text by its tokens, once typing pauses, unless it's changed again since
    func highlight(after delay: Duration = .zero) {
      pending?.cancel()
      pending = Task { @MainActor [weak self] in
        if delay > .zero { try? await Task.sleep(for: delay) }
        guard let self, !Task.isCancelled, let editor = self.editor else { return }
        let text = editor.string
        let found = await self.tokens(text)
        guard !Task.isCancelled, editor.string == text, let storage = editor.textStorage else { return }
        Highlight.apply(found, to: storage, theme: self.theme ?? Theme())
        self.fit()
      }
    }
  }
}

/// The editor's gutter and text. It lays them out from its own size each time it's sized, not by
/// autoresizing. Autoresizing, if sized to nothing first, as SwiftUI may, clamps the text's view
/// to nothing and then grows it by the whole of the next size, which makes the gutter's width
/// too wide
final class EditorContainer: NSView {
  let numbers: NSView
  let scroll: NSView

  init(numbers: NSView, scroll: NSView) {
    self.numbers = numbers
    self.scroll = scroll
    super.init(frame: .zero)
    addSubview(numbers)
    addSubview(scroll)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func resizeSubviews(withOldSize oldSize: NSSize) {
    let gutter = min(LineNumbers.width, bounds.width)
    numbers.frame = NSRect(x: 0, y: 0, width: gutter, height: bounds.height)
    scroll.frame = NSRect(x: gutter, y: 0, width: bounds.width - gutter, height: bounds.height)
  }
}

/// How code is colored: the text in its theme's code font and text color, then each token in
/// its kind's color, italic where the theme says
enum Highlight {
  static func apply(_ tokens: [[String: Any]], to storage: NSTextStorage, theme: Theme) {
    let font = theme.codeFont
    let italic = NSFontManager.shared.convert(font, toHaveTrait: .italicFontMask)
    let length = storage.length
    storage.beginEditing()
    storage.setAttributes(
      [.font: font, .foregroundColor: theme.nsColor("text") ?? NSColor.textColor],
      range: NSRange(location: 0, length: length))
    for token in tokens {
      guard let from = (token["from"] as? NSNumber)?.intValue, let to = (token["to"] as? NSNumber)?.intValue,
        let kind = token["kind"] as? String, from < to, to <= length
      else { continue }
      let range = NSRange(location: from, length: to - from)
      if let color = theme.codeColor(kind) { storage.addAttribute(.foregroundColor, value: color, range: range) }
      if theme.codeItalic(kind) { storage.addAttribute(.font, value: italic, range: range) }
    }
    storage.endEditing()
  }
}

/// Line numbers beside the text, for the lines in view, following its scrolling
final class LineNumbers: NSView {
  static let width: CGFloat = 40
  private weak var textView: NSTextView?
  var background: NSColor = .textBackgroundColor
  // the line an arrow points at, e.g. where a debugged run is stopped, or 0
  var pointer = 0
  // its numbers' size, as the viewer's text size scales it
  var scale: CGFloat = 1
  // its color, the theme's palette's pointer, or the platform's yellow
  var pointerColor: NSColor = .systemYellow
  // and its dot's, the theme's palette's stop, or the platform's red
  var stopColor: NSColor = .systemRed

  init(textView: NSTextView, scrollView: NSScrollView) {
    self.textView = textView
    super.init(frame: .zero)
    NotificationCenter.default.addObserver(
      self, selector: #selector(redraw), name: NSText.didChangeNotification, object: textView)
    scrollView.contentView.postsBoundsChangedNotifications = true
    NotificationCenter.default.addObserver(
      self, selector: #selector(redraw), name: NSView.boundsDidChangeNotification, object: scrollView.contentView)
  }

  required init?(coder: NSCoder) { fatalError("not from a nib") }

  override var isFlipped: Bool { true }

  @objc private func redraw() { needsDisplay = true }

  override func draw(_ dirtyRect: NSRect) {
    background.setFill()
    bounds.fill()
    guard let textView, let layout = textView.layoutManager, let container = textView.textContainer else { return }

    let text = textView.string as NSString
    let visible = textView.visibleRect
    let glyphs = layout.glyphRange(forBoundingRect: visible, in: container)
    let characters = layout.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)

    // the first line in view's number: the lines before it, plus one
    var number = 1
    text.enumerateSubstrings(
      in: NSRange(location: 0, length: characters.location), options: [.byLines, .substringNotRequired]
    ) { _, _, _, _ in number += 1 }
    if characters.location > 0, text.character(at: characters.location - 1) != 10 { number -= 1 }

    let attributes: [NSAttributedString.Key: Any] = [
      .font: NSFont.monospacedDigitSystemFont(ofSize: NSFont.smallSystemFontSize * scale, weight: .regular),
      .foregroundColor: NSColor.tertiaryLabelColor,
    ]
    // a line's top in the text, as a point in this view, which shares its top with the text's
    let draw = { (lineTop: CGFloat, lineHeight: CGFloat) in
      let label = "\(number)" as NSString
      let size = label.size(withAttributes: attributes)
      let y = lineTop + textView.textContainerOrigin.y - visible.minY
      // the arrow at the line pointed at, at the gutter's leading edge, as an editor's
      // debugger draws it: an outline in the pointer color around a dot in the stop color
      if number == self.pointer {
        let mid = y + lineHeight / 2
        let arrow = NSBezierPath()
        arrow.move(to: NSPoint(x: 2.5, y: mid - 5.5))
        arrow.line(to: NSPoint(x: 9.5, y: mid - 5.5))
        arrow.line(to: NSPoint(x: 15, y: mid))
        arrow.line(to: NSPoint(x: 9.5, y: mid + 5.5))
        arrow.line(to: NSPoint(x: 2.5, y: mid + 5.5))
        arrow.close()
        arrow.lineWidth = 1.5
        arrow.lineJoinStyle = .round
        self.pointerColor.setStroke()
        arrow.stroke()
        self.stopColor.setFill()
        NSBezierPath(ovalIn: NSRect(x: 5, y: mid - 2.5, width: 5, height: 5)).fill()
      }
      label.draw(
        at: NSPoint(x: Self.width - size.width - 8, y: y + (lineHeight - size.height) / 2), withAttributes: attributes)
    }

    var index = characters.location
    while index < NSMaxRange(characters) {
      let lineRange = text.lineRange(for: NSRange(location: index, length: 0))
      let lineGlyphs = layout.glyphRange(forCharacterRange: lineRange, actualCharacterRange: nil)
      let fragment = layout.lineFragmentRect(forGlyphAt: lineGlyphs.location, effectiveRange: nil)
      draw(fragment.minY, fragment.height)
      number += 1
      index = NSMaxRange(lineRange)
    }
    // the empty line after a last newline
    if NSMaxRange(characters) == text.length, !layout.extraLineFragmentRect.isEmpty {
      draw(layout.extraLineFragmentRect.minY, layout.extraLineFragmentRect.height)
    }
  }
}

/// An NSTextView that runs its save on command-s, before the app's menus take the key
final class SavingTextView: NSTextView {
  var save: () -> Void = {}
  // whether the user's clicked into it, so it takes the keys: never by itself, e.g. as a window's
  // first editable view when it opens, which would take the arrows that move through a column
  private var invited = false

  override func mouseDown(with event: NSEvent) {
    invited = true
    window?.makeFirstResponder(self)
    super.mouseDown(with: event)
  }

  /// Takes the keys, asked to by its program, e.g. a source opened to edit
  func focus() {
    invited = true
    window?.makeFirstResponder(self)
  }

  override func becomeFirstResponder() -> Bool {
    guard invited else { return false }
    return super.becomeFirstResponder()
  }

  override func resignFirstResponder() -> Bool {
    invited = false
    return super.resignFirstResponder()
  }

  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    let held = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
    if held == .command, event.charactersIgnoringModifiers == "s" {
      save()
      return true
    }
    // find in the text, as any editor does: command-F for the find bar, command-G and
    // shift-command-G for the next and previous match, and command-E to find the selection. The
    // text view has the find bar, but its keys come from an app's Find menu, which a window here
    // may not have, so they're sent to it here
    let finding: [String: NSTextFinder.Action] = [
      "f": .showFindInterface, "g": .nextMatch, "e": .setSearchString,
    ]
    if held == .command, let key = event.charactersIgnoringModifiers, let action = finding[key] {
      return find(action)
    }
    if held == [.command, .shift], event.charactersIgnoringModifiers?.lowercased() == "g" {
      return find(.previousMatch)
    }
    return super.performKeyEquivalent(with: event)
  }

  // a find action, sent as a menu item with its tag would send it
  private func find(_ action: NSTextFinder.Action) -> Bool {
    let item = NSMenuItem()
    item.tag = action.rawValue
    performTextFinderAction(item)
    return true
  }
}
#endif
