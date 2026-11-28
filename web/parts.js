// UI.Parts as web components. Each kind of part is a custom element of its own, e.g.
// <bs-button> for a button, its class a Part. A redraw updates the elements still there in
// place, so a field keeps its focus. define, with redefine-custom-elements.js loaded
// first, replaces a kind's class, redrawing only the parts of that kind.

import { icon } from "./theme.js"

// every part drawn, in any view, so a kind defined again redraws its own, shadow roots and all
const drawnParts = new Set()

/** A drawn UI.Part: its view and renderer kept on it, drawn by update, its children by holds. */
export class Part extends HTMLElement {
  // whether it holds its children, e.g. a row, which draw draws into it
  static holds = false
  // whether it takes its own taps, e.g. a button, rather than any part's on-tap
  static taps = false

  draw(view, renderer) {
    this.view = view
    this.renderer = renderer
    drawnParts.add(this)
    this.update(view, renderer)

    // any part's on-tap, e.g. a row's, run on a click on it, not the parts it's in
    if (!this.constructor.taps && !this.tapping) {
      this.tapping = true
      this.addEventListener("click", (event) => {
        const tap = this.view.actions?.["on-tap"]
        const twice = this.view.actions?.["on-double-tap"]
        if (!tap && !twice) return
        event.stopPropagation()
        // its on-double-tap too, e.g. a comment's, told from a tap
        if (twice) tapping(this, event)
        else this.renderer.act(tap)
      })
    }
    this.classList.toggle("tappable", Boolean(view.actions?.["on-tap"]))

    // its on-delay, sent once its delay after it's first drawn, as setTimeout does, e.g. a toast
    // clearing itself. A redraw with the same action keeps the wait it started; one without it,
    // or another, stops it, and a part no longer drawn doesn't send it
    const delay = view.actions?.["on-delay"]
    const waiting = delay && `${delay.id} ${JSON.stringify(delay.bindings ?? {})}`
    const wait = () => {
      clearTimeout(this.waitTimer)
      const action = this.view.actions?.["on-delay"]
      if (!action) return
      this.waitTimer = setTimeout(() => {
        if (this.isConnected) this.renderer.act(this.view.actions?.["on-delay"] ?? action)
      }, action.delay ?? 0)
    }
    if (this.waiting !== waiting) {
      this.waiting = waiting
      if (delay) wait()
      else clearTimeout(this.waitTimer)
    }
    // with hold=#true, no wait while the pointer's over it, and a whole one again once it leaves
    if (delay?.hold && !this.holding) {
      this.holding = true
      this.addEventListener("mouseenter", () => {
        if (this.view.actions?.["on-delay"]?.hold) clearTimeout(this.waitTimer)
      })
      this.addEventListener("mouseleave", () => {
        if (this.view.actions?.["on-delay"]?.hold) wait()
      })
    }

    // how it looks, by its theme's style, e.g. style=faint as style-faint, and selected=#true
    const { style, selected } = view.properties
    if (this.styled !== style) {
      if (this.styled) this.classList.remove(`style-${this.styled}`)
      if (style) this.classList.add(`style-${style}`)
      this.styled = style
    }
    this.classList.toggle("selected", selected === true)
    // each other flag it has, e.g. large=#true, as is-large, for its style's large over it
    const flags = Object.keys(view.properties).filter(
      (name) => name !== "selected" && view.properties[name] === true,
    )
    for (let name of this.flags ?? []) {
      if (!flags.includes(name)) this.classList.remove(`is-${name}`)
    }
    for (let name of flags) this.classList.add(`is-${name}`)
    this.flags = flags

    // how much room it takes in a row: grow=2 twice the rest, width=200 just that
    const { grow, width, inset, maxHeight } = view.properties
    this.style.setProperty("--grow", grow ? String(grow) : "")
    this.style.setProperty("--width", width ? `${width}px` : "")
    // maxHeight=420 at most that tall, e.g. a sheet's results, which scroll past it
    this.style.setProperty("--max-height", maxHeight ? `${maxHeight}px` : "")
    // set in from the left, past its style's padding and any bleed, so its background spans it
    this.style.setProperty("--inset", inset ? `${inset}px` : "")
    if (this.constructor.holds) draw(this, view.children, renderer)
    else {
      // a popover among its children, e.g. in an if:, drawn by it, though it holds none
      const popovers = (view.children ?? []).filter((child) => child.part === "popover")
      if (popovers.length || this.popovers) {
        this.popovers ??= this.appendChild(element("span", { className: "popovers" }))
        draw(this.popovers, popovers, renderer)
      }
    }
  }

  update() {}
}

// a part's tag, e.g. bs-button, or bs-unknown for a part with no kind defined
const tagOf = (part) =>
  customElements.get(`bs-${part}`) ? `bs-${part}` : "bs-unknown"

/** Draws views into a container as parts, keeping each element that's still the same kind. */
export const draw = (container, views, renderer) => {
  const existing = [...container.children].filter(
    (child) => child instanceof Part,
  )

  views.forEach((view, index) => {
    const tag = tagOf(view.part)
    let element = existing[index]
    if (element?.localName !== tag) {
      const fresh = document.createElement(tag)
      if (element) element.replaceWith(fresh)
      else container.append(fresh)
      element = fresh
    }
    element.draw(view, renderer)
  })
  for (let extra of existing.slice(views.length)) extra.remove()
}

/** Defines a kind of part, e.g. define("button", Button), or redefines it, redrawing those drawn. */
export const define = (name, Kind) => {
  const tag = `bs-${name}`
  customElements.define(tag, Kind)
  for (let element of [...drawnParts]) {
    if (!element.isConnected) {
      drawnParts.delete(element)
      continue
    }
    if (element.localName !== tag) continue
    if (element instanceof Kind || !element.view) continue
    const fresh = document.createElement(tag)
    element.replaceWith(fresh)
    fresh.draw(element.view, element.renderer)
  }
}

const element = (tag, props = {}) =>
  Object.assign(document.createElement(tag), props)

// e.g. "in 2 hours", for format=relative
const relative = (text) => {
  const time = new Date(text)
  if (!text || Number.isNaN(time.getTime())) return text ?? ""
  const minutes = Math.round((time - Date.now()) / 60000)
  const [value, unit] =
    Math.abs(minutes) < 60
      ? [minutes, "minute"]
      : Math.abs(minutes) < 1440
        ? [Math.round(minutes / 60), "hour"]
        : [Math.round(minutes / 1440), "day"]
  return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(
    value,
    unit,
  )
}

// column, row and a list's item: parts one under or beside another
class Box extends Part {
  static holds = true

  update({ properties }) {
    this.style.gap = `${properties.gap ?? 0}px`
    // align=top or bottom lines a row's parts up along that edge
    const edges = { top: "flex-start", bottom: "flex-end" }
    this.style.alignItems = edges[properties.align] ?? ""
    this.classList.toggle("compact-column", properties.compact === "column")
    this.classList.toggle("scrolls", properties.scrolls === true)
  }
}
define("column", class Column extends Box {})
define("row", class Row extends Box {})

define(
  "list",
  class List extends Part {
    static holds = true

    update({ properties, children }) {
      this.style.gap = `${properties.gap ?? 2}px`
      let empty = this.querySelector(":scope > p.empty")
      if (children.length || !properties.empty) return empty?.remove()
      empty ??= this.appendChild(
        element("p", { className: "empty style-faint" }),
      )
      empty.textContent = properties.empty
    }
  },
)

// a picture of the renderer's, by name, e.g. backstep for web/images/backstep.svg, at its size
define(
  "image",
  class Image extends Part {
    update({ values, properties }) {
      this.image ??= this.appendChild(element("img", { alt: "" }))
      // a picture's address, e.g. https://…, or the name of one of the renderer's own
      const value = String(values[0] ?? "")
      const remote = /^https?:\/\//.test(value)
      this.image.src = remote
        ? value
        : new URL(`./images/${value}.svg`, import.meta.url).href
      // a photo as wide as size, but no wider than its room, in its own proportions; an icon square
      const size = `${properties.size ?? 64}px`
      Object.assign(
        this.image.style,
        remote
          ? { width: size, maxWidth: "100%", height: "auto" }
          : { width: size, height: size, maxWidth: "" },
      )
    }
  },
)

// the room left over in a row or column, e.g. either side of a column to center it
define("spacer", class Spacer extends Part {})

define(
  "title",
  class Title extends Part {
    update({ values }) {
      this.heading ??= this.appendChild(element("h1"))
      withIcon(this.heading, this.view.properties.icon, values[0] ?? "", this.renderer.theme)
      // e.g. a path's rest, dimmed after it
      const detail = this.view.properties.detail
      if (detail)
        this.heading.append(
          element("span", { className: "style-faint", textContent: detail }),
        )
    }
  },
)

define(
  "text",
  class Text extends Part {
    update({ values, properties }) {
      const [first] = values
      // markdown, e.g. a ref's comment, a click on a link running its on-link with its path
      if (properties.format === "markdown") {
        this.classList.add("markdown")
        this.replaceChildren(...markdown(String(first ?? "")))
        if (!this.linking) {
          this.linking = true
          this.addEventListener("click", (event) => {
            const link = event.target.closest?.("a[data-link]")
            if (!link) return
            event.preventDefault()
            // not a tap on the text too, e.g. its on-double-tap
            event.stopImmediatePropagation()
            const action = this.view.actions?.["on-link"]
            if (action) this.renderer.act(action, { link: link.dataset.link })
          })
        }
        return
      }
      withIcon(
        this,
        properties.icon,
        properties.format === "relative" ? relative(first) : (first ?? ""),
        this.renderer.theme,
      )
    }
  },
)

// markdown as elements: paragraphs, list items, headings, quotes and code blocks, and within them
// code, emphasis and links, each to a path, e.g. [Launcher](Launcher). Its paragraphs' lines are
// already joined, as the index reads a comment
const markdown = (text) => {
  const blocks = []
  let fence
  let list
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (trimmed.startsWith("```")) {
      if (fence) {
        blocks.push(element("pre", { textContent: fence.join("\n") }))
        fence = undefined
      } else fence = []
      continue
    }
    if (fence) {
      fence.push(line)
      continue
    }
    const item = trimmed.match(/^([-*+]|\d+[.)])\s+(.*)$/)
    if (!item) list = undefined
    if (!trimmed) continue
    if (line.startsWith("    ")) blocks.push(element("pre", { textContent: line.slice(4) }))
    else if (trimmed.startsWith("#"))
      blocks.push(inlineMarkdown(element("p", { className: "heading" }), trimmed.replace(/^#+\s*/, "")))
    else if (trimmed.startsWith("> "))
      blocks.push(inlineMarkdown(element("blockquote"), trimmed.slice(2)))
    else if (item) {
      const ordered = /\d/.test(item[1])
      if (!list || list.ordered !== ordered) {
        list = { ordered, element: element(ordered ? "ol" : "ul") }
        blocks.push(list.element)
      }
      list.element.append(inlineMarkdown(element("li"), item[2]))
    } else blocks.push(inlineMarkdown(element("p"), trimmed))
  }
  if (fence) blocks.push(element("pre", { textContent: fence.join("\n") }))
  return blocks
}

// a line's code, emphasis and links into an element, its text never read as HTML
const inlineMarkdown = (into, text) => {
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_|\[([^\]]+)\]\(([^)\s]+)\)/g
  let at = 0
  for (const match of text.matchAll(pattern)) {
    into.append(text.slice(at, match.index))
    const [, code, strong, em, under, label, href] = match
    if (code) into.append(element("code", { textContent: code }))
    else if (strong) into.append(element("strong", { textContent: strong }))
    else if (em || under) into.append(element("em", { textContent: em ?? under }))
    else {
      const link = element("a", { textContent: label, href: "#" })
      link.dataset.link = href
      into.append(link)
    }
    at = match.index + match[0].length
  }
  into.append(text.slice(at))
  return into
}

// text the user enters into a state name, kept as typed, many lines with multiline=#true; its
// on-submit runs when it's done, on Enter or when it's left, if it changed, and without one,
// Enter taps the button beside it
define(
  "field",
  class Field extends Part {
    update(view) {
      const multiline = view.properties.multiline === true
      if (!this.input || this.multiline !== multiline) {
        this.multiline = multiline
        this.input?.remove()
        this.input = this.appendChild(
          multiline
            ? element("textarea", { rows: 3 })
            : element("input", { type: "text" }),
        )
        this.input.addEventListener("input", () => {
          this.drawn = this.input.value
          this.renderer.set(this.view.binds, this.input.value)
          // its on-change once typing pauses, e.g. searching what's typed; what it sends is
          // the user's, so the screen it gets back doesn't take back what's typed since
          const change = this.view.actions?.["on-change"]
          if (!change) return
          clearTimeout(this.changing)
          this.changing = setTimeout(() => {
            this.program = this.input.value
            this.renderer.act(change)
          }, 150)
        })
        this.input.addEventListener("keydown", (event) => {
          if (event.key === "Escape") {
            const cancel = this.view.actions?.["on-cancel"]
            if (cancel) this.renderer.act(cancel)
            return
          }
          if (event.key !== "Enter" || (multiline && event.shiftKey)) return
          const submit = this.view.actions?.["on-submit"]
          if (submit) {
            event.preventDefault()
            return this.done()
          }
          const tap = this.closest("bs-row")?.querySelector("bs-button button")
          if (tap) tap.click()
        })
        this.input.addEventListener("blur", () => this.done(true))
      }
      this.input.placeholder = view.properties.placeholder ?? ""
      this.input.classList.toggle("bare", view.properties.bordered === false)
      if (view.properties.focused && !this.focusedOnce) {
        this.focusedOnce = true
        requestAnimationFrame(() => this.input.focus())
      }

      // what the user typed stays, unless the program changed it, e.g. emptied it after Add
      const value = view.values[0] ?? ""
      if (value !== this.program) this.input.value = value
      this.program = value
    }

    // its on-submit, if what's typed isn't what the program has
    // its on-submit if what's typed changed, or left unchanged, e.g. clicked off, its on-cancel
    done(left = false) {
      const submit = this.view.actions?.["on-submit"]
      if (submit && this.input.value !== this.program) return this.renderer.act(submit)
      const cancel = this.view.actions?.["on-cancel"]
      if (left && cancel) this.renderer.act(cancel)
    }
  },
)

define(
  "button",
  class Button extends Part {
    static taps = true

    update(view) {
      if (!this.button) {
        this.button = this.appendChild(element("button"))
        this.button.addEventListener("click", () => {
          const tap = this.view.actions?.["on-tap"]
          if (tap) this.renderer.act(tap)
        })
      }
      // its label, with its icon if it has one, or its icon alone, e.g. a toolbar's
      withIcon(this.button, view.properties.icon, view.values[0] ?? "", this.renderer.theme)
      this.button.title = view.properties.tooltip ?? ""
      this.button.disabled = view.properties.enabled === false
      // a link's and a tree entry's shape; how they look is their theme's style
      this.button.className = ["link", "tree", "action"].includes(view.properties.style)
        ? view.properties.style
        : ""
    }
  },
)

define(
  "checkbox",
  class Checkbox extends Part {
    update(view) {
      if (!this.input) {
        this.input = this.appendChild(element("input", { type: "checkbox" }))
        this.input.addEventListener("change", () => {
          const change = this.view.actions?.["on-change"]
          if (change) this.renderer.act(change)
        })
      }
      this.input.checked = Boolean(view.values[0])
    }
  },
)

// many lines of text in CodeMirror, highlighted as KDL, kept as typed, scrolled to its line,
// e.g. from an option-click on a part; a plain text area until CodeMirror loads, or if it can't.
// language and highlight load at the versions codemirror itself asks esm.sh for, so all three
// share one @codemirror/state
let codemirror
const loadCodemirror = () =>
  (codemirror ??= Promise.all([
    import("https://esm.sh/codemirror@6.0.1"),
    import("https://esm.sh/@codemirror/language@^6.0.0?target=es2022"),
    import("https://esm.sh/@lezer/highlight@^1.0.0?target=es2022"),
    import("https://esm.sh/@codemirror/view@^6.0.0?target=es2022"),
    import("https://esm.sh/@codemirror/state@^6.0.0?target=es2022"),
  ]).then(([{ EditorView, basicSetup }, language, { tags }, view, state]) => {
    // lines highlighted, e.g. a part option-clicked, until the user clicks or types
    const { Decoration } = view
    const { StateEffect, StateField } = state
    const mark = StateEffect.define()
    // one in a color of its own, e.g. a debugged run's failed line, stays when the user clicks,
    // until the program moves it
    let sticky = false
    const marked = StateField.define({
      create: () => Decoration.none,
      update(lines, transaction) {
        for (let effect of transaction.effects)
          if (effect.is(mark)) {
            const { doc } = transaction.state
            const [from, through, color] = effect.value
            sticky = Boolean(color)
            if (!(from >= 1) || !(through >= from)) return Decoration.none
            // in the palette's color it names, e.g. failed, or the theme's selected one
            const decoration = Decoration.line({
              class: "cm-marked",
              attributes: color
                ? { style: `background: var(--color-${color}, var(--color-selected, Highlight))` }
                : {},
            })
            const ranges = []
            for (let n = from; n <= Math.min(through, doc.lines); n++)
              ranges.push(decoration.range(doc.line(n).from))
            return Decoration.set(ranges)
          }
        // one in a color of its own moves along with edits above it, e.g. a line added, so it
        // stays on the line that failed
        if (!sticky && (transaction.docChanged || transaction.isUserEvent("select")))
          return Decoration.none
        return lines.map(transaction.changes)
      },
      provide: (field) => EditorView.decorations.from(field),
    })
    // a line pointed at by an arrow in the gutter, e.g. where a debugged run is stopped
    const { RangeSet } = state
    class Pointer extends view.GutterMarker {
      elementClass = "cm-pointed"
    }
    const point = StateEffect.define()
    const pointed = StateField.define({
      create: () => RangeSet.empty,
      update(lines, transaction) {
        for (let effect of transaction.effects)
          if (effect.is(point)) {
            const { doc } = transaction.state
            const line = effect.value
            return line >= 1 && line <= doc.lines
              ? RangeSet.of([new Pointer().range(doc.line(line).from)])
              : RangeSet.empty
          }
        return lines.map(transaction.changes)
      },
      provide: (field) => view.gutterLineClass.from(field),
    })
    const { StreamLanguage, HighlightStyle, syntaxHighlighting } = language
    // each kind's color and style from the screen's theme, as --code-<kind>, e.g. --code-comment
    const kind = (name) => ({
      color: `var(--code-${name})`,
      fontStyle: `var(--code-${name}-style, normal)`,
    })
    const highlight = HighlightStyle.define([
      { tag: tags.comment, ...kind("comment") },
      { tag: tags.string, ...kind("string") },
      { tag: tags.number, ...kind("number") },
      { tag: tags.bool, ...kind("keyword") },
      { tag: tags.keyword, ...kind("node") },
      { tag: tags.propertyName, ...kind("property") },
      { tag: tags.typeName, ...kind("path") },
      { tag: tags.annotation, ...kind("annotation") },
      { tag: tags.special(tags.variableName), ...kind("bound") },
      { tag: tags.brace, ...kind("brace") },
      { tag: tags.operator, ...kind("operator") },
    ])
    return {
      EditorView,
      mark,
      point,
      extensions: [
        basicSetup,
        marked,
        pointed,
        StreamLanguage.define({ ...kdl, tokenTable: kdlTags(tags) }),
        syntaxHighlighting(highlight),
      ],
    }
  }))

// the highlight tag of each kind of token kdl answers
// a line of text as code, each token in a span of its kind's color, as code's editor colors it,
// e.g. a debugger's variable, x = 1, by the KDL tokenizer below, a line at a time
const codeSpans = (text) => {
  const spans = []
  const state = kdl.startState()
  for (let line of String(text).split("\n")) {
    const stream = new LineStream(line)
    if (spans.length) spans.push(document.createTextNode(" "))
    while (!stream.eol()) {
      const start = stream.pos
      const kind = kdl.token(stream, state)
      if (stream.pos === start) stream.pos++
      const piece = line.slice(start, stream.pos)
      spans.push(
        kind
          ? element("span", {
              textContent: piece,
              style: `color: var(--code-${kind}); font-style: var(--code-${kind}-style, normal)`,
            })
          : document.createTextNode(piece),
      )
    }
  }
  return spans
}

// what CodeMirror's StringStream does that the tokenizer uses, over one line
class LineStream {
  constructor(string) {
    this.string = string
    this.pos = 0
    this.start = 0
  }
  sol() {
    return this.pos === 0
  }
  eol() {
    return this.pos >= this.string.length
  }
  peek() {
    return this.string.charAt(this.pos) || undefined
  }
  next() {
    if (this.pos < this.string.length) return this.string.charAt(this.pos++)
  }
  eat(match) {
    const ch = this.string.charAt(this.pos)
    const ok = typeof match === "string" ? ch === match : ch && (match.test ? match.test(ch) : match(ch))
    if (ok) {
      this.pos++
      return ch
    }
  }
  eatSpace() {
    const start = this.pos
    while (/[\s\u00a0]/.test(this.string.charAt(this.pos))) this.pos++
    return this.pos > start
  }
  skipToEnd() {
    this.pos = this.string.length
  }
  skipTo(text) {
    const found = this.string.indexOf(text, this.pos)
    if (found > -1) {
      this.pos = found
      return true
    }
  }
  match(pattern, consume = true) {
    if (typeof pattern === "string") {
      if (this.string.startsWith(pattern, this.pos)) {
        if (consume) this.pos += pattern.length
        return true
      }
      return null
    }
    const found = this.string.slice(this.pos).match(pattern)
    if (found && found.index > 0) return null
    if (found && consume) this.pos += found[0].length
    return found
  }
}

// a line's first word's kind, as runtime/tokens.ts's nodeKind has it: path for a capitalized
// one, bound for a name a message is sent to in code, e.g. answers in answers add: answer, or
// answers.first, but not a keyword, e.g. let or if:, else node, e.g. row or let
const nodeKind = (word, rest) =>
  /^[A-Z]/.test(word)
    ? "path"
    : /^(let|return|next|break)$|:$/.test(word)
      ? "node"
      : word === "self" || word.includes(".") || /^\s+[^\s(){}[\]\\/";=#]+:(\s|$)/.test(rest)
        ? "bound"
        : "node"

// what a /- comments out, as runtime/tokens.ts's slashdash and dashed have it: a node to its end,
// its children too, an entry, or a children block, each token of it a comment
const slashdash = (atNode, rest) => ({
  kind: /^\s*\{/.test(rest) ? "block" : atNode ? "node" : "entry",
  depth: 0,
})
const dashed = (dash, kind, text, rest) => {
  if (kind === "brace") {
    if (text === "{") return { ...dash, depth: dash.depth + 1 }
    if (text === "}") {
      const depth = dash.depth - 1
      return depth <= 0 && dash.kind !== "entry" ? undefined : { ...dash, depth }
    }
    if (text === ";" && dash.depth === 0) return undefined
    return dash
  }
  if (dash.kind !== "entry" || kind === "annotation" || kind === "comment") return dash
  if (kind === "operator" && text === "=") return { ...dash, equals: true }
  if (/^\s*=/.test(rest)) return dash
  return undefined
}

const kdlTags = (tags) => ({
  comment: tags.comment,
  string: tags.string,
  number: tags.number,
  keyword: tags.bool,
  node: tags.keyword,
  property: tags.propertyName,
  path: tags.typeName,
  annotation: tags.annotation,
  bound: tags.special(tags.variableName),
  brace: tags.brace,
  operator: tags.operator,
})

// KDL's tokens, line by line, for CodeMirror's StreamLanguage, as Index.String kdlTokens has
// them: a node's name, e.g. row or let in code, its type annotation, e.g. (ui), properties'
// names and keywords, e.g. at:, paths, e.g. Index.String, names where a value goes, e.g.
// todo.title, a bare word after a value a message, left plain, strings, numbers, #true and the
// like, and comments, /- too
const kdl = {
  name: "kdl",
  startState: () => ({
    node: true,
    value: false,
    comment: 0,
    multiline: false,
    continued: false,
    afterValue: false,
    dash: undefined,
  }),
  // a token, as read, but every one a /- comments out a comment
  token(stream, state) {
    // a node commented out ends with its line, unless its children are still open
    if (stream.sol() && state.dash?.kind === "node" && state.dash.depth === 0 && !state.continued)
      state.dash = undefined
    const atNode = stream.sol() ? !state.continued : state.node
    const from = stream.pos
    const kind = kdl.read(stream, state)
    const text = stream.string.slice(from, stream.pos)
    if (text === "/-") {
      state.dash = slashdash(atNode, stream.string.slice(stream.pos))
      return "comment"
    }
    if (!state.dash || !text.trim()) return kind
    state.dash = dashed(state.dash, kind ?? "bound", text, stream.string.slice(stream.pos))
    return "comment"
  },
  read(stream, state) {
    // a node starts a line, unless the line before ended in \
    if (stream.sol()) {
      state.node = !state.continued
      state.continued = false
      state.afterValue = false
    }
    if (state.multiline) {
      if (stream.skipTo('"""')) {
        stream.pos += 3
        state.multiline = false
      } else stream.skipToEnd()
      return "string"
    }
    if (state.comment) {
      while (!stream.eol()) {
        if (stream.match("/*")) state.comment++
        else if (stream.match("*/")) {
          if (--state.comment === 0) break
        } else stream.next()
      }
      return "comment"
    }
    if (stream.eatSpace()) return null
    if (stream.match("//")) {
      stream.skipToEnd()
      return "comment"
    }
    if (stream.match("/*")) {
      state.comment = 1
      return "comment"
    }
    if (stream.match("/-")) return "comment"
    if (stream.match('"""')) {
      state.multiline = true
      state.node = false
      return "string"
    }

    // a string, raw too, e.g. #"…"#
    const raw = stream.match(/^(#+)"/)
    if (raw || stream.eat('"')) {
      if (raw) {
        if (!stream.skipTo(`"${raw[1]}`)) stream.skipToEnd()
        else stream.pos += raw[1].length + 1
      } else {
        let escaped = false
        for (let ch; (ch = stream.next()) != null; ) {
          if (ch === '"' && !escaped) break
          escaped = !escaped && ch === "\\"
        }
      }
      state.node = false
      state.afterValue = true
      return "string"
    }
    if (stream.match(/^\([^)]*\)/)) return "annotation"
    if (stream.match(/^#(true|false|null|inf|-inf|nan)\b/)) {
      state.node = false
      state.afterValue = true
      return "keyword"
    }
    if (stream.match(/^[{};]/)) {
      state.node = true
      state.afterValue = false
      return "brace"
    }
    if (stream.match("\\")) {
      state.continued = true
      return "operator"
    }
    if (stream.eat("=")) {
      state.value = true
      state.afterValue = false
      return "operator"
    }
    if (stream.match(/^[+-]?\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?/)) {
      state.node = false
      state.afterValue = true
      return "number"
    }

    // a word: a node's name, a property's, a bound value, a path, or a bare value
    const word = stream.match(/^[^\s(){}[\]\\/";=#]+/)
    if (!word) {
      stream.next()
      return null
    }
    const { node, value, afterValue } = state
    state.node = state.value = false
    state.afterValue = true
    // a node's name, a value after it but let's, return's or a keyword's, e.g. if:, or a path,
    // e.g. Ref in Ref new, a ref's name, or a frame's code in a debugger's call stack
    if (node) {
      if (/^(let|return)$|.:$/.test(word[0])) state.afterValue = false
      return nodeKind(word[0], stream.string.slice(stream.pos))
    }
    // an operator, e.g. + or is, a value after it
    if (/^([-+*%<>]|is|isNot|over)$/.test(word[0])) {
      state.afterValue = false
      return null
    }
    if (stream.peek() === "=" || (word[0].length > 1 && word[0].endsWith(":"))) {
      state.afterValue = false
      return "property"
    }
    if (/^[A-Z]/.test(word[0])) return "path"
    if (value || !afterValue) return "bound"
    return null
  },
}

define(
  "code",
  class Code extends Part {
    update(view) {
      if (!this.fallback && !this.editor) this.start()
      // its theme's code style, e.g. a line around it, unless it names another
      if (!view.properties.style) this.classList.add("style-code")
      const text = view.values[0] ?? ""
      const line = Number(view.properties.line ?? 0)
      const through = Number(view.properties.through ?? 0)
      const mark = view.properties.mark ?? ""
      this.pointer = Number(view.properties.pointer ?? 0)
      this.pointAt()

      // what the user typed stays, unless the program changed it, e.g. another selection
      const changed = text !== this.drawn
      this.drawn = text
      if (this.editor) {
        const current = this.editor.state.doc.toString()
        if (changed && current !== text) {
          this.editor.dispatch({
            changes: { from: 0, to: current.length, insert: text },
          })
        }
      } else if (changed) {
        this.fallback.value = text
      }

      // its cursor's column on its line, and whether it takes the keys as it's put there, e.g.
      // a source opened to edit by a double-click
      const column = Number(view.properties.column ?? 0)
      this.focused = view.properties.focused === true
      if (line !== this.line || column !== this.column || through !== this.through || mark !== this.markColor) {
        this.line = line
        this.column = column
        this.through = through
        this.markColor = mark
        this.scrollToLine()
      }
    }

    start() {

      // command-s on a Mac, control-s elsewhere, runs its on-save
      this.addEventListener("keydown", (event) => {
        const mod = /Mac|iPhone|iPad/.test(navigator.platform)
          ? event.metaKey
          : event.ctrlKey
        if (!mod || event.key.toLowerCase() !== "s") return
        event.preventDefault()
        const save = this.view.actions?.["on-save"]
        if (save) this.renderer.act(save)
      })

      this.fallback = this.appendChild(
        element("textarea", { spellcheck: false }),
      )
      this.fallback.addEventListener("input", () => {
        this.renderer.set(this.view.binds, this.fallback.value)
      })

      loadCodemirror()
        .then(({ EditorView, mark, point, extensions }) => {
          this.EditorView = EditorView
          this.mark = mark
          this.point = point
          this.editor = new EditorView({
            doc: this.fallback.value,
            // its styles in its view's shadow root, where it's drawn, not the page's head
            root: this.getRootNode(),
            extensions: [
              ...extensions,
              // drawn stays the text the program last gave, so a redraw that gives the same, e.g. a
              // hover while option's held, keeps what's been typed since
              EditorView.updateListener.of((update) => {
                if (update.docChanged) {
                  this.renderer.set(this.view.binds, update.state.doc.toString())
                }
              }),
            ],
          })
          this.fallback.replaceWith(this.editor.dom)
          this.fallback = undefined
          this.scrollToLine()
          this.pointAt()
        })
        .catch(() => {})
    }

    // the arrow at the line pointed at, if it's moved
    pointAt() {
      if (!this.editor || this.pointer === this.pointedAt) return
      this.pointedAt = this.pointer
      this.editor.dispatch({ effects: this.point.of(this.pointer) })
    }

    scrollToLine() {
      if (!this.editor || !(this.line >= 1)) return
      const { doc } = this.editor.state
      const placed = doc.line(Math.min(this.line, doc.lines))
      const at = Math.min(placed.from + Math.max((this.column ?? 0) - 1, 0), placed.to)
      if (this.focused) this.editor.focus()
      this.editor.dispatch({
        selection: { anchor: at },
        effects: [
          this.EditorView.scrollIntoView(at, { y: "center" }),
          this.mark.of([this.line, this.through, this.markColor]),
        ],
      })
    }
  },
)

// an icon of the theme beside a part's text, e.g. icon=info
const withIcon = (part, name, text, theme) => {
  const shown = name && icon(name, theme)
  part.replaceChildren(...(shown ? [shown, " "] : []), text)
}

// the window's toolbar: on the web, a bar across the top, its title and icon, then its buttons
define(
  "toolbar",
  class Toolbar extends Part {
    static holds = true

    update({ properties }) {
      if (!properties.style) this.classList.add("style-toolbar")
    }
  },
)

// another screen of the program drawn here, as a <bs-view> of its own, with its own state. Given
// a width and height, it's drawn at that size, centered, scaled down to fit the room it has, e.g.
// a phone's in a preview; without them it fills the room
define(
  "screen",
  class ScreenPart extends Part {
    update({ values, properties }, renderer) {
      if (!this.frame) {
        this.frame = element("div", { className: "screen-frame" })
        this.append(this.frame)
        new ResizeObserver(() => this.fit()).observe(this)
      }
      const src = `${renderer.origin ?? location.origin}/ui/${values[0] ?? ""}`
      if (this.src !== src) {
        this.src = src
        const view = document.createElement("bs-view")
        view.setAttribute("src", src)
        this.frame.replaceChildren(view)
      }
      this.size = [properties.width || 0, properties.height || 0]
      this.fit()
    }

    fit() {
      const [width, height] = this.size
      const sized = width > 0 && height > 0
      const scale = sized
        ? Math.min(1, this.clientWidth / width, this.clientHeight / height)
        : 1
      Object.assign(this.frame.style, {
        width: sized ? `${width}px` : "100%",
        height: sized ? `${height}px` : "100%",
        transform: scale < 1 ? `scale(${scale})` : "",
      })
    }
  },
)

// panes side by side, scrolling sideways, the newest scrolled into view, spaced by the theme's
// columns style
define(
  "columns",
  class Columns extends Part {
    static holds = true

    update({ properties }) {
      if (!properties.style) this.classList.add("style-columns")
      const count = this.querySelectorAll("bs-pane").length
      requestAnimationFrame(() => {
        // a gap of 0 sets its panes flush, with a line between, as UI.Style's gap says
        this.classList.toggle("flush", parseFloat(getComputedStyle(this).columnGap) === 0)
        // a stacked pane slid over the one before it, all of it but the columns style's peek,
        // moving as its duration and easing say
        const style = this.renderer.theme?.styles?.[properties.style ?? "columns"] ?? {}
        const peek = style.peek ?? 40
        const motion = style.web?.motion ?? style.motion ?? "slide"
        this.classList.toggle("fade", motion === "fade")
        this.style.setProperty("--move-duration", `${style.duration ?? 0}ms`)
        // its peek, and a covered pane's while the pointer's over it
        this.style.setProperty("--peek", `${peek}px`)
        this.style.setProperty("--hover-peek", `${Math.max(peek, style.hoverPeek ?? peek)}px`)
        this.style.setProperty("--move-easing", style.easing === "spring" ? "cubic-bezier(0.2, 1.3, 0.4, 1)" : (style.easing ?? "ease-in-out"))
        // under a stacked pane: only its peek shows, the stacked one beside it, over the rest
        const panes = [...this.querySelectorAll("bs-pane")]
        panes.forEach((pane, place) => {
          pane.style.zIndex = String(place)
          const covered = Boolean(panes[place + 1]?.view?.properties.stacked)
          pane.classList.toggle("covered", covered)
        })
        const now = this.querySelectorAll("bs-pane").length
        if (now > count || this.count !== now)
          this.scrollTo({ left: this.scrollWidth, behavior: "smooth" })
        this.count = now
      })
    }
  },
)

// a pane: its header and footer fixed, what's between scrolling, its right edge dragged to
// resize it, kept under its key in this browser
define(
  "pane",
  class Pane extends Part {
    static holds = true

    update({ properties }) {
      const key = `backstep-width:${this.renderer.key}:${properties.key ?? ""}`
      this.key = key
      const kept = Number(localStorage.getItem(key))
      if (kept) this.style.setProperty("--width", `${kept}px`)
      this.classList.toggle("grow", properties.grow !== undefined)
      if (this.handle) return
      this.handle = document.createElement("div")
      this.handle.className = "resize"
      this.handle.addEventListener("pointerdown", (event) => {
        event.preventDefault()
        this.handle.setPointerCapture(event.pointerId)
        const start = event.clientX
        const from = this.getBoundingClientRect().width
        const move = (event) => {
          const width = Math.min(
            800,
            Math.max(160, from + event.clientX - start),
          )
          this.style.setProperty("--width", `${width}px`)
          localStorage.setItem(this.key, String(Math.round(width)))
        }
        const up = () => {
          this.handle.removeEventListener("pointermove", move)
          this.handle.removeEventListener("pointerup", up)
        }
        this.handle.addEventListener("pointermove", move)
        this.handle.addEventListener("pointerup", up)
      })
      this.handle.addEventListener("dblclick", () => {
        localStorage.removeItem(this.key)
        this.draw(this.view, this.renderer)
      })
    }

    draw(view, renderer) {
      super.draw(view, renderer)
      if (this.handle && this.handle.parentNode !== this)
        this.append(this.handle)
      if (!this.listening) {
        this.listening = true
        this.addEventListener("contextmenu", (event) =>
          showMenu(event, this.view, this.renderer),
        )
      }
    }
  },
)
define("header", class Header extends Box {})

// parts over the view, out of its flow, letting the pointer through: at a corner or edge of
// the view, align=, or over another part, as big as it is, over=, placed by the view
// after each draw and as the page scrolls; one over a part that isn't drawn isn't shown
const corners = {
  "top-leading": { top: "0", left: "0" },
  top: { top: "0", left: "50%", transform: "translateX(-50%)" },
  "top-trailing": { top: "0", right: "0" },
  leading: { top: "50%", left: "0", transform: "translateY(-50%)" },
  center: { top: "50%", left: "50%", transform: "translate(-50%, -50%)" },
  trailing: { top: "50%", right: "0", transform: "translateY(-50%)" },
  "bottom-leading": { bottom: "0", left: "0" },
  bottom: { bottom: "0", left: "50%", transform: "translateX(-50%)" },
  "bottom-trailing": { bottom: "0", right: "0" },
}
define(
  "layer",
  class Layer extends Part {
    static holds = true

    // over the element of the part it's over, if any, or at its corner, in its view's box
    place(target, box) {
      const { over, align, interactive } = this.view.properties
      // interactive=#true takes the pointer, e.g. a toast's text selected, rather than letting
      // it through, as an outline over a part does
      this.classList.toggle("interactive", interactive === true)
      for (let key of ["top", "left", "right", "bottom", "width", "height", "transform"])
        this.style[key] = ""
      if (over !== undefined) {
        this.hidden = !target
        if (!target) return
        const { left, top, width, height } = target.getBoundingClientRect()
        Object.assign(this.style, {
          left: `${left - box.left}px`,
          top: `${top - box.top}px`,
          width: `${width}px`,
          height: `${height}px`,
        })
        return
      }
      this.hidden = false
      Object.assign(this.style, corners[align] ?? corners["top-leading"])
    }
  },
)
define("footer", class Footer extends Box {})

// a click on an entry, which runs its on-tap, or for a double-click, its on-double-tap. One with
// an on-double-tap waits a moment before its on-tap, so a double-click runs on-double-tap alone,
// without the first click's tap drawn first, e.g. the browser's columns opening then closing. A
// slower double-click, the browser's own, still runs it, after the tap. The second click is told
// by the event's count, since the first click's tap can draw the entry again
let waitingTap
const tapping = (entry, event) => {
  const tap = entry.view.actions?.["on-tap"]
  const twice = entry.view.actions?.["on-double-tap"]
  if (!twice) return tap && entry.renderer.act(tap)
  if (event.detail >= 2) {
    if (waitingTap) clearTimeout(waitingTap.timer)
    waitingTap = undefined
    return entry.renderer.act(twice)
  }
  // another entry's tap still waiting runs now
  if (waitingTap) {
    clearTimeout(waitingTap.timer)
    waitingTap.run()
  }
  const run = () => {
    waitingTap = undefined
    if (tap) entry.renderer.act(tap)
  }
  waitingTap = { run, timer: setTimeout(run, 250) }
}

// a row of a list: a disclosure, an icon, its label, its detail and count, dimmed; a tap picks it
define(
  "entry",
  class Entry extends Part {
    static taps = true

    update(view) {
      if (!this.button) {
        this.button = this.appendChild(element("button"))
        this.button.className = "entry"
        // the whole entry takes a tap, across its column, its style's padding and bleed too, not
        // only its button
        this.addEventListener("click", (event) => tapping(this, event))
        this.addEventListener("contextmenu", (event) =>
          showMenu(event, this.view, this.renderer),
        )
      }
      const { disclosure, detail, count, inherited } = view.properties
      const parts = []
      if (disclosure)
        parts.push(
          element("span", {
            className: "disclosure",
            textContent: disclosure === "open" ? "▾" : "▸",
          }),
        )
      const shown = view.properties.icon && icon(view.properties.icon, this.renderer.theme)
      if (shown) parts.push(shown)
      const code = view.properties.code === true
      this.button.classList.toggle("code", code)
      const label = element("span", {
        className: inherited ? "label style-inherited" : "label",
      })
      if (code) label.append(...codeSpans(view.values[0] ?? ""))
      else label.textContent = view.values[0] ?? ""
      // two lines, e.g. a project and its folder, its icon beside both
      const { note } = view.properties
      this.button.classList.toggle("noted", Boolean(note))
      this.button.classList.toggle("wraps", Boolean(view.properties.wraps))
      if (note) {
        const lines = element("span", { className: "lines" })
        const noted = element("span", { className: code ? "note" : "note style-detail" })
        if (code) noted.append(...codeSpans(note))
        else noted.textContent = note
        lines.append(label, noted)
        parts.push(lines)
      } else parts.push(label)
      if (detail)
        parts.push(
          element("span", {
            className: "detail style-detail",
            textContent: detail,
          }),
        )
      if (count)
        parts.push(
          element("span", {
            className: "count style-count",
            textContent: count,
          }),
        )
      // e.g. a link's eye, a button of its own
      const accessory =
        view.properties.accessory && icon(view.properties.accessory, this.renderer.theme)
      if (accessory) {
        accessory.classList.add("accessory")
        accessory.addEventListener("click", (event) => {
          event.stopPropagation()
          const tap = this.view.actions?.["on-accessory"]
          if (tap) this.renderer.act(tap)
        })
        parts.push(accessory)
      }
      this.button.replaceChildren(...parts)
      if (!view.properties.style) this.classList.add("style-entry")
    }
  },
)

// a menu, its items and dividers: not drawn where it is, but shown at the pointer when the part
// it's in, e.g. an entry or a pane, is right-clicked
define("keys", class Keys extends Part {})
define("key", class Key extends Part {})
define("menu", class Menu extends Part {})
define("divider", class Divider extends Part {})

// the menu a part's view holds, its items through any lists, shown at an event's pointer
export const showMenu = (event, view, renderer) => {
  const menu = view.children?.find((child) => child.part === "menu")
  if (!menu) return false
  event.preventDefault()
  event.stopPropagation()
  const root = renderer.root ?? document.body
  root.querySelector(".popup-menu")?.remove()
  const popup = element("div", { className: "popup-menu style-card" })
  const add = (views) => {
    for (let child of views) {
      if (child.part === "divider") popup.append(element("hr"))
      else if (child.part === "item" && child.actions?.["on-choose"]) {
        const button = element("button", { textContent: child.values[0] ?? "" })
        button.addEventListener("click", () => {
          popup.remove()
          renderer.act(child.actions["on-choose"])
        })
        popup.append(button)
      } else add(child.children ?? [])
    }
  }
  add(menu.children ?? [])
  popup.style.left = `${event.clientX}px`
  popup.style.top = `${event.clientY}px`
  root.append(popup)
  setTimeout(() =>
    addEventListener("click", () => popup.remove(), { once: true }),
  )
  return true
}

// a dialog over the screen while it's drawn, e.g. one asking first
define(
  "sheet",
  class Sheet extends Part {
    update(view, renderer) {
      this.panel ??= this.appendChild(
        element("div", { className: "panel style-card" }),
      )
      draw(this.panel, view.children, renderer)
    }
  },
)

define(
  "unknown",
  class Unknown extends Part {
    update({ part }) {
      this.textContent = `${part}?`
      this.classList.add("style-faint")
    }
  },
)

// a popover by the part it's in, e.g. a toolbar's button, below it and kept on the page, over
// everything, in its theme's popover style. A press anywhere but on it or its part runs its
// on-dismiss
define(
  "popover",
  class Popover extends Part {
    static holds = true

    update({ properties }) {
      if (!properties.style) this.classList.add("style-popover")
      this.style.gap = `${properties.gap ?? 10}px`
      requestAnimationFrame(() => this.place())
      if (!this.watching) {
        this.watching = (event) => {
          const path = event.composedPath()
          if (path.includes(this) || path.includes(this.anchor())) return
          const dismiss = this.view.actions?.["on-dismiss"]
          if (dismiss) this.renderer.act(dismiss)
        }
        addEventListener("pointerdown", this.watching, true)
      }
    }

    disconnectedCallback() {
      if (this.watching) removeEventListener("pointerdown", this.watching, true)
      this.watching = undefined
    }

    // the part it's by: the nearest one it's in, past the popovers that hold it
    anchor() {
      let at = this.parentElement
      while (at && at.classList.contains("popovers"))
        at = at.parentElement
      return at
    }

    place() {
      const by = this.anchor()?.getBoundingClientRect()
      if (!by) return
      const width = this.getBoundingClientRect().width
      this.style.top = `${by.bottom + 6}px`
      this.style.left = `${Math.max(8, Math.min(by.left, innerWidth - width - 8))}px`
    }
  },
)
