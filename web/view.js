// <bs-view src="https://todo.example.com/ui/Todo.Todo.view"> is a view of a Backstep program, on
// any page, by UI.Renderer.web's protocol. It sends UI.Opened as GET <view>.json, with the params
// as its query. It draws the UI.Screen it gets back part by part in a shadow root of its own, so
// the page's styles and its theme don't meet. It holds its state and sends UI.Acted as a POST there.
// It draws again on a UI.Redraw from the program's /ui/events, keeping its state. What it does beyond
// drawing is the platform's own, as generic primitives: a screen's on-hover and on-click, any
// part's on-tap, with the keys held, and layers over the view. What they mean is the view's code.
// Without src, it's the view at the page's own URL, as the app page a program serves at /ui/<view>.

import { draw } from "./parts.js"
import { applyTheme } from "./theme.js"

// the keys held, by name, as an action's modifiers: command, or control off Apple's platforms,
// then option and shift, each with +, e.g. command+shift
const appleKeys = /Mac|iPhone|iPad/.test(navigator.platform)
const held = (event) =>
  [
    (appleKeys ? event.metaKey : event.ctrlKey) && "command",
    event.altKey && "option",
    event.shiftKey && "shift",
  ]
    .filter(Boolean)
    .join("+")

// a part as a screen's on-hover and on-click give it: its at, kind, style and source
const described = (element) =>
  element && {
    at: element.view.at,
    part: element.view.part,
    ...(element.view.properties?.style
      ? { style: element.view.properties.style }
      : {}),
    ...(element.view.source ? { source: element.view.source } : {}),
  }

// the innermost part an element's in
const partOf = (target) => {
  for (let element = target; element; element = element.parentElement) {
    if (element.view?.at) return element
  }
}

// each part's at, its place in the drawn tree, e.g. 1.2.3, from 1, a list's items among them,
// as UI.Part says every renderer works it out, for on-hover, on-click and a layer's over
const placed = (views, prefix = "") =>
  views?.forEach((view, index) => {
    view.at = prefix ? `${prefix}.${index + 1}` : `${index + 1}`
    placed(view.children, view.at)
  })

// the screen's keys, e.g. mod+[ for back, by name
const keyNames = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Enter: "enter",
  Backspace: "delete",
  Delete: "delete",
  Escape: "escape",
}
const keysOf = (views, found = []) => {
  for (let view of views ?? []) {
    if (view.part === "key") found.push(view)
    keysOf(view.children, found)
  }
  return found
}

// each program's packages run in the page, by its origin, loaded once, for the actions of its
// views that need nothing but the view, e.g. a hover. It tries them here first, and sends them to
// the program only if they reach for anything else, e.g. its data, which the copy here has no host
// for. A copy that can't be loaded, e.g. web/runtime.js unbuilt, leaves every action to the program
const locals = new Map()
const localOf = (origin) => {
  if (!locals.has(origin)) locals.set(origin, loadLocal(origin))
  return locals.get(origin)
}
const loadLocal = async (origin) => {
  try {
    const { local } = await import(new URL("./runtime.js", import.meta.url).href)
    const response = await fetch(`${origin}/bs/packages`)
    if (!response.ok) return undefined
    const { entry, texts } = await response.json()
    return await local(entry, texts)
  } catch (error) {
    console.warn("Backstep: actions go to the program, without a copy here", error)
    return undefined
  }
}

// the fonts themes name, e.g. Lexend, for the page, since a shadow root's @font-face isn't used
const fonts = () => {
  if (document.querySelector("link[data-backstep-fonts]")) return
  const link = document.createElement("link")
  link.rel = "stylesheet"
  link.href = new URL("./fonts/fonts.css", import.meta.url).href
  link.dataset.backstepFonts = ""
  document.head.append(link)
}

class View extends HTMLElement {
  // its theme's appearance and text size, e.g. dark and 110 a size up, the viewer's preferences
  // over its theme's, as the index answers them
  appear(theme) {
    const { appearance, textSize = 100 } = theme ?? {}
    this.style.colorScheme = appearance === "light" || appearance === "dark" ? appearance : ""
    this.style.zoom = Number(textSize) === 100 ? "" : String(Number(textSize) / 100)
  }

  connectedCallback() {
    if (this.root) return
    fonts()
    // where the view is: its URL, e.g. https://todo.example.com/ui/Todo.Todo.view?path=Todo.Todo
    this.url = new URL(this.getAttribute("src") ?? location.href, location.href)
    this.json = `${this.url.origin}${this.url.pathname}.json`

    const shadow = this.attachShadow({ mode: "open" })
    const sheet = document.createElement("link")
    sheet.rel = "stylesheet"
    sheet.href = new URL("./backstep.css", import.meta.url).href
    this.themeStyle = document.createElement("style")
    this.root = document.createElement("main")
    shadow.append(sheet, this.themeStyle, this.root)

    const view = this
    this.renderer = {
      screen: undefined,
      theme: {},
      // where its popups go, e.g. a right-click's menu, so they're in its styles
      root: shadow,
      // what a pane's width is kept under, e.g. the view's path
      key: this.url.pathname,
      // where its program is, e.g. for a screen part's screen
      origin: this.url.origin,
      // a state name, set as the user types, e.g. draft
      set: (name, value) => {
        if (!name || !view.renderer.screen) return
        view.renderer.screen.state[name] = value
        // set since the last request was made, e.g. code typed while a hover's on its way, which
        // its answer, made from the state before, doesn't take back
        view.typed[name] = value
      },
      // the keys held at the last click, e.g. command for a command-click
      modifiers: "",
      // an action the user took, e.g. a button's on-tap, with the state as it's held, the keys
      // held, and any names the renderer gives it, e.g. clicked
      act: (action, given = {}) => {
        const modifiers = view.renderer.modifiers
        view.renderer.modifiers = ""
        return view.send(() => ({
          action: action.id,
          bindings: { ...action.bindings, ...given },
          state: view.renderer.screen.state,
          modifiers,
        }))
      },
    }
    this.queue = Promise.resolve()
    this.typed = {}
    this.hovering = { element: undefined, keys: "", sent: "", waiting: false }

    this.listen(shadow)
    this.send()
    // its program's copy, loaded while it's first drawn, before it's first needed
    this.viewName = this.url.pathname.replace(/^\/ui\//, "")
    localOf(this.url.origin)

    // events from its program, e.g. UI.Redraw after a commit. It draws again, keeping its state
    this.events = new EventSource(`${this.url.origin}/ui/events`)
    this.events.addEventListener("message", (message) => {
      const event = JSON.parse(message.data)
      // a screen that failed, drawn as the screen a fixed run answered, e.g. by the browser's
      // debugger running it to its end, for the failure file it drew UI.Failure for
      if (event.type === "UI.Resolved" && this.failed && event.failure === this.failed.file) {
        const { viewName, json } = this.failed
        this.failed = undefined
        this.viewName = viewName
        this.json = json
        this.renderer.screen = undefined
        this.queue = this.queue.then(() => this.drawAnswer(event.screen))
        return
      }
      if (event.type === "UI.Redraw" && this.renderer.screen) {
        // a commit: the copy here loaded again, with the program as it is now
        locals.delete(this.url.origin)
        localOf(this.url.origin)
        this.send(() => ({ state: this.renderer.screen.state }))
      }
    })
  }

  disconnectedCallback() {
    this.events?.close()
  }

  // one request at a time. It makes the body when its turn comes, so a redraw that arrives during
  // an action, e.g. a commit's, is sent with the state the action answered, not the state before
  send(body) {
    this.queue = this.queue
      .then(async () => {
        this.typed = {}
        const sent = body?.()
        // an action, tried in the page first, and only sent if it can't be answered here
        if (sent?.action !== undefined) {
          const answer = await this.locally(sent)
          if (answer) return this.drawAnswer(answer)
        }
        return this.request(sent && { method: "POST", body: JSON.stringify(sent) })
      })
      .catch((error) => console.error(error))
    return this.queue
  }

  // an action answered by the program's copy in the page. It answers nothing if there's no copy, or
  // the action needs the program, e.g. its data. It answers nothing too if the action fails here,
  // since it'd fail again there, so the program writes its failure file
  async locally(sent) {
    const local = await localOf(this.url.origin)
    if (!local) return undefined
    try {
      return await local.act({ ...sent, screen: this.viewName, at: new Date().toISOString() })
    } catch {
      return undefined
    }
  }


  async request(init) {
    const response = await fetch(
      init ? this.json : `${this.json}${this.url.search}`,
      init && { ...init, headers: { "content-type": "application/json" } },
    )
    const answer = await response.json()
    if (!response.ok) {
      // a screen that failed: UI.Failure in its place, with what failed as its params, which
      // draws its links, or the error as text if that fails too
      if (this.viewName !== "UI.Failure.view") {
        // what it was drawing, for a UI.Resolved for its failure file to draw over it
        this.failed = { file: answer.failure ?? "", viewName: this.viewName, json: this.json }
        this.viewName = "UI.Failure.view"
        this.json = `${this.url.origin}/ui/UI.Failure.view.json`
        this.renderer.screen = undefined
        const { error, cause, stacktrace, failure = "" } = answer
        return this.request({
          method: "POST",
          body: JSON.stringify({ params: { error, cause, stacktrace, failure } }),
        })
      }
      const error = document.createElement("p")
      error.className = "error"
      error.textContent = [answer.error, JSON.stringify(answer.cause ?? "")].join("\n")
      this.root.replaceChildren(error)
      return
    }
    this.drawAnswer(answer)
  }

  // a UI.Screen answered, by the program or the copy here. It does its effects, then draws it
  drawAnswer(answer) {
    // what it asks to be done once, e.g. a copy, then left out of the state it holds
    for (let effect of answer.state?.effects ?? []) this.perform(effect)
    // after the windows it asked for, its own closed, where a script may close it
    if ((answer.state?.effects ?? []).some((effect) => effect.kind === "close"))
      window.close()
    if (answer.state) delete answer.state.effects
    if (answer.state) Object.assign(answer.state, this.typed ?? {})
    // after an action, the parts that read nothing it changed, each group's as they were drawn,
    // and its theme, which it doesn't send again
    const previous = this.renderer.screen
    if (previous) {
      answer.view = answer.view.flatMap((view) =>
        view.part === "same"
          ? previous.view.filter((part) => part.group === view.group)
          : [view],
      )
      answer.theme ??= previous.theme
    }
    placed(answer.view)
    this.renderer.screen = answer
    this.renderer.theme = answer.theme ?? {}
    applyTheme(this.themeStyle, answer.theme)
    this.appear(answer.theme)
    draw(this.root, answer.view, this.renderer)
    this.placeLayers()
  }

  // a UI.Effect done: a copy, a screen in this page's place, or a view in a window, e.g. one an
  // action asked for, of its program, or of another, by its name, e.g. todo at todo.localhost
  perform(effect) {
    if (effect.kind === "copy") navigator.clipboard?.writeText(effect.text ?? "")
    const query = new URLSearchParams(effect.params ?? {})
    // a screen of its program in this page's place, e.g. the browser at a failure's line
    if (effect.kind === "open") {
      location.href = `${this.url.origin}/ui/${effect.screen}?${query}`
      return
    }
    // its own window resized, which a page can do only to a popup it opened, e.g. a preview's
    if (effect.kind === "resize") {
      const chrome = [window.outerWidth - window.innerWidth, window.outerHeight - window.innerHeight]
      window.resizeTo(effect.width + chrome[0], effect.height + chrome[1])
      return
    }
    if (effect.kind !== "window") return
    const { protocol, port, origin } = this.url
    const at = effect.program
      ? `${protocol}//${effect.program}.localhost${port ? `:${port}` : ""}`
      : origin
    // at the size it asks for, e.g. a small one for a picker, as a popup, or one that fits what
    // it shows, e.g. a preview, as a popup at a size of its own, since a page can't measure
    // another before it's open, and only a popup can be resized after
    const size =
      effect.width || effect.height
        ? `popup,width=${effect.width ?? 1100},height=${effect.height ?? 700}`
        : effect.fit
          ? "popup,width=640,height=480"
          : ""
    window.open(`${at}/ui/${effect.screen}?${query}`, "_blank", size)
  }

  // whether the keys typed are its: the focus is in it, the pointer's over it, or it's the
  // page's only view
  active() {
    return (
      Boolean(this.shadowRoot.activeElement) ||
      this.matches(":hover") ||
      document.querySelectorAll("bs-view").length === 1
    )
  }

  // the screen's on-hover: run as the part under the pointer changes, with it as hovered, or,
  // for one with modifiers=, only while they're held, and once more, with nothing, when they're
  // let go. A hover sent waits its turn, and goes with the part under the pointer then, so a
  // quick move sends one, not one per part passed
  hover(keys) {
    const hovering = this.hovering
    hovering.keys = keys
    const action = this.renderer.screen?.actions?.["on-hover"]
    if (!action) return
    const wanted = action.modifiers
    const on = !wanted || keys === wanted
    const at = on ? (hovering.element?.view.at ?? "") : ""
    if (at === hovering.sent) return
    hovering.sent = at
    if (hovering.waiting) return
    hovering.waiting = true
    this.send(() => {
      hovering.waiting = false
      const now = !wanted || hovering.keys === wanted
      const part = now ? described(hovering.element) : undefined
      hovering.sent = part?.at ?? ""
      return {
        action: action.id,
        bindings: { ...action.bindings, ...(part ? { hovered: part } : {}) },
        state: this.renderer.screen.state,
        modifiers: hovering.keys,
      }
    })
  }

  // while the keys its on-click takes are held, a disabled button lets the click through to it
  taking(keys) {
    const wanted = this.renderer.screen?.actions?.["on-click"]?.modifiers
    this.classList.toggle("taking", Boolean(wanted) && keys === wanted)
  }

  // each layer, over the view, at a corner or over the part its over names
  placeLayers() {
    const byAt = new Map()
    for (let element of this.root.querySelectorAll("*")) {
      if (element.view?.at) byAt.set(element.view.at, element)
    }
    const box = this.getBoundingClientRect()
    for (let layer of this.root.querySelectorAll("bs-layer")) {
      layer.place(byAt.get(layer.view.properties.over), box)
    }
  }

  listen(shadow) {
    // the part under the pointer, and the keys held, for on-hover
    // inside another screen drawn here, e.g. a preview's, that screen's parts are the most
    // specific, so it inspects them and this one doesn't
    const inspectable = (part) => (part?.view?.part === "screen" ? undefined : part)
    shadow.addEventListener(
      "mouseover",
      (event) => {
        this.hovering.element = inspectable(partOf(event.target))
        this.hover(held(event))
      },
      true,
    )
    this.addEventListener("mouseleave", () => {
      this.hovering.element = undefined
      this.hover(this.hovering.keys)
    })
    const keys = (event) => {
      this.hover(held(event))
      this.taking(held(event))
    }
    addEventListener("keydown", keys)
    addEventListener("keyup", keys)
    addEventListener("blur", () => {
      this.hover("")
      this.taking("")
    })

    // the screen's on-click, for clicks with its modifiers held: the part clicked as clicked,
    // which doesn't get the click; any other click's keys held for the action it takes
    shadow.addEventListener(
      "click",
      (event) => {
        const keys = held(event)
        this.renderer.modifiers = keys
        const action = this.renderer.screen?.actions?.["on-click"]
        if (!action || keys !== (action.modifiers ?? "")) return
        const part = inspectable(partOf(event.target))
        if (!part) return
        event.preventDefault()
        event.stopPropagation()
        this.renderer.act(action, { clicked: described(part) })
      },
      true,
    )

    // layers kept in place as the page or a pane scrolls or the window's resized
    shadow.addEventListener("scroll", () => this.placeLayers(), true)
    addEventListener("scroll", () => this.placeLayers(), true)
    addEventListener("resize", () => this.placeLayers())

    // shortcuts: a button with shortcut="mod+s" is tapped by command-s on a Mac, control-s
    // elsewhere, before a part, e.g. CodeMirror, takes the key
    addEventListener(
      "keydown",
      (event) => {
        if (!this.active()) return
        const mod = appleKeys ? event.metaKey : event.ctrlKey
        for (let part of this.root.querySelectorAll("bs-button")) {
          const shortcut = part.view?.properties.shortcut
          if (!shortcut) continue
          const keys = String(shortcut).toLowerCase().split("+")
          const matches =
            keys.at(-1) === event.key.toLowerCase() &&
            keys.includes("mod") === mod &&
            keys.includes("shift") === event.shiftKey &&
            keys.includes("alt") === event.altKey
          if (!matches) continue
          event.preventDefault()
          event.stopPropagation()
          part.querySelector("button")?.click()
          return
        }
      },
      true,
    )

    // the screen's keys, e.g. mod+[ for back, wherever the focus is in it, but a key without
    // mod is left to a field or code being typed in
    addEventListener("keydown", (event) => {
      if (!this.renderer.screen || !this.active()) return
      const mod = appleKeys ? event.metaKey : event.ctrlKey
      const names = [
        mod && "mod",
        event.shiftKey && "shift",
        event.altKey && "alt",
        keyNames[event.key] ?? event.key.toLowerCase(),
      ].filter(Boolean)
      const combo = names.join("+")
      const key = keysOf(this.renderer.screen.view).find(
        (view) => String(view.values[0]).toLowerCase() === combo,
      )
      if (!key) return
      const typing = event.composedPath()[0]?.closest?.("input, textarea, .cm-content")
      if (typing && !mod) return
      event.preventDefault()
      const press = key.actions?.["on-press"]
      if (press) this.renderer.act(press)
    })
  }
}

customElements.define("bs-view", View)
