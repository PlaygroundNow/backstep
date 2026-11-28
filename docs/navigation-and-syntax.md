# Improved navigation and syntax

Reading a change through the browser should take you from a word to where it's defined, and on past the index's edge into the host that does it. The syntax should show what code does without a name that means something only to the runtime. This plan came from tracing how the launcher opens a project, and it ends with that change.

Each step says where it lives. The index is the default. A renderer changes only to expose a generic primitive, as [CLAUDE.md](../CLAUDE.md) says.

## 1. Toasts

Today a commit's `Committed` is `text status style="faint"` in the flow of the editor, so it pushes what's under it down. The browser draws `status` this way in eight places, e.g. [core/browser.kdl:1235](../core/browser.kdl).

A toast is a message drawn over the screen in a `layer`, so nothing moves, and it goes away on its own. It's global, at the screen's foot, or a section's, over the part it's about. Errors that need reading, e.g. a parse error's problems, stay inline.

- **Renderer:** a timer, as `setTimeout` is. Nothing in a layout runs later today, and the index can't wait, so this is the one new primitive: `on-delay "2s" { … }` on any part, run once that long after it's drawn. Its duration is a string, `"2500ms"` or `"2.5s"`, since KDL doesn't read `2500ms` as one value, and a tag like `(s)2.5` would spend KDL's types on a unit. The index reads the string into milliseconds, as a `UI.Duration`, so a renderer is sent a number and only waits. Animations can read theirs the same way later, e.g. the theme's `250` milliseconds. Web and Mac both do it. It's generic: a toast, a hover's delay and a draft's autosave all use it.
- **Index:** a `UI.Toast` fragment in `core/ui.kdl`, `layer align="bottom"` with the text and an `on-delay` that clears it. Global first. A section's toast is `layer over=…`, once a part can be named, not only placed.
- **Browser:** `status` becomes a toast where it reports success, and stays inline where it's a problem.

Done when committing in the browser shows `Committed` over the screen, nothing shifts, and it fades out.

**Built, global only.** `toast` is state every view has, and [UI.View](../core/ui.kdl)'s `toast_layer` draws it, included at each layout's end as `inspecting` is, so any screen shows one with `let toast = UI.Toast message: "Committed"`, two seconds unless given a `delay:`. It doesn't fade yet, it goes. A section's toast waits on naming a part.

## 2. Search

Search today finds refs and slots by name, nothing else. Four kinds of search are missing, each from a question asked while tracing a change.

### Find in the file

Command-F does nothing in the code editor. It should find in the text shown, as any editor does, with next and previous.

- **Renderer:** a `code` part's find, CodeMirror's search on the web and the text view's find bar on the Mac. It's the platform's own, so it's a primitive, like the editor's undo.

### Text

Searching `Committed` should find `let toast = UI.Toast message: "Committed"`, so you can learn what shows the toast from the words on the screen. Search should match every package's text, its code, strings and comments, not only names, each result opening at its line.

- **Index:** a search over each package's text, beside the one over names, its results the slot that holds each line, e.g. `Browser.Browser.editor` line 1250.
- **Browser:** the search sheet shows both, names first.

### References

Finding where save is hooked up to command-S should be one step: the references to a slot, every place its path is used. [Index.Ref.linkedBy](../core/index.kdl) finds links only. A path named in code, e.g. `self save`, or in a layout, e.g. `include "Browser.Browser.toolbar"`, isn't a link, so it's never found.

- **Index:** `Index.Ref.usedBy`, every link, send and include naming a slot, each with its line, read from each dialect's own nodes.
- **Browser:** a slot's references in its column, as its links are, and a menu item, Find References.

**Built: find, text and references.** [Index.Program.find](../core/index.kdl) finds lines and [Index.Program.references](../core/index.kdl) finds uses, each an `Index.Match`, with the slot holding it worked out from the package's lines. The search sheet shows names, then lines, and Find References is on a slot's menu, a ref's and the editor's. Command-F, G and E reach the Mac editor's find bar. On the web, CodeMirror's own search already had them. References are found by what's written, so a message sent to a variable isn't one.

### What the renderers do

Two trails stop at the index's edge today.

- Searching `perform` finds nothing, because a renderer does an effect in Swift and JavaScript. **Index:** declare it on [UI.Renderer](../core/ui.kdl), a `perform` slot, `The host provides it.`, with `UI.Effect` as its input, each effect kind's comment saying what each renderer does.
- Searching `mod+s` finds nothing either. Command-S runs a `code` part's `on-save`, but it's written in each renderer ([web/parts.js](../web/parts.js), [CodeEditor.swift](../swift/Sources/BackstepUI/CodeEditor.swift)), with no slot behind it: the browser's save is code inline in its `on-save`, at [core/browser.kdl:1243](../core/browser.kdl). **Index:** the key in the layout, e.g. `on-save shortcut="mod+s"`, with `shortcut=` as a button has it, so the renderer only listens for what it's told, and the save a slot of its own, `Browser.Browser.save`, which References can find.

A host-provided slot can also name where its code is, per renderer, e.g. `swift/Sources/BackstepUI/Screen.swift`, so a result opens there.

## 3. Hover to definition

Hovering a word in code shows its comment and where it's defined, as an editor does. Clicking it opens that slot in the next column, as the [Glamorous Toolkit](https://gtoolkit.com/) does, so you explore in one browser and keep your place. The browser already has columns. What's new is following a word from code or a comment into one.

- **Renderer:** hover over a span of a `code` part, the span's place given to the action, and a layer over it. Hover and layers exist. A span inside code is the new part.
- **Index:** resolving a word to its slot, its comment and its source, and opening it as the next column, in the browser's own state.

## 4. Effects you can see

A handler's `let effects = …` is a name the runtime picks up, which reads like a magic variable.

- `List of: window close` already makes the list, by [decided 11](../syntax/3-decided.kdl). The launcher's home can use it today in place of `List new` and `add:`.
- The open question is the name. Options: a screen's `effects` is declared state with a comment, so the browser shows what it means; or a handler answers its effects as its last line, as a code slot answers its output. Decide in `syntax/`, then change the runtime ([runtime/code.ts](../runtime/code.ts)) and every handler.

Toasts ask the same question. Today a handler shows one by setting its screen's state, `let toast = UI.Toast message: "Committed"`, and `UI.View`'s `toast_layer` draws it. That's the declarative half React Hot Toast has as its `<Toaster />`. Its other half is `toast("Committed")`, a call that works from anywhere, because the library keeps a store outside the component that the toaster subscribes to.

- **The Backstep form:** a name every handler has beside `self`, `screen`, its screen's state as a ref. Code slots on [UI.View](../core/ui.kdl) can change it, e.g. `screen toast: "Committed"` or `screen open: "Browser.Browser.view"`, and the runtime takes its changes as the handler's own, as it takes a `let`. The store is the screen's state, kept where it is now, so a run is still data and replays.
- **The runtime:** the evaluator lets a send to `screen` change it ([runtime/code.ts](../runtime/code.ts)). That's the kernel, since it's how a handler runs. `let effects` then goes, as `screen open:` replaces it.

## 5. Enums, `.member` and completion

[UI.Effect.kind](../core/ui.kdl) is `Index.String`, with its options only in a comment, so nothing can list or check them.

- **Index:** an enum is a ref whose slots are its members, e.g. `UI.Effect.Kind` with `window`, `open`, `close`, `copy`, `resize`. A slot linking it holds one.
- **Syntax:** `kind .window`, as Swift's, read against the slot's enum. Boot checks it.
- **Browser:** the editor completes `.` with the members, so typing shows what exists.

Completion is for messages too. After a receiver, e.g. `UI.Toast `, it lists the messages it takes, its code slots, e.g. `message:`, each with its comment. Inside a send, e.g. `UI.Toast message: "Saved" `, it lists the inputs still to give, e.g. `delay:`, with its type, whether it's optional and its default. It's read from the index, the code slot's `input`, so a message declared anywhere completes, and a renderer's editor only shows the list it's answered.

- **Index:** `Index.Code.completions` for a line and a column, answering each with its name, its kind, its comment and what it inserts.
- **Renderer:** a completion list under the cursor in the `code` part, as a popover, its choice inserting what it's given.

## 6. The launcher opens a project in place

Choosing a project from the browser's switcher opens a new browser, because the switcher is its own window, the launcher's, and its `opening` is the home's: `window` then `close`. The goal is for the project to open in the browser it was chosen from.

- **Index:** the switcher is a layer in the browser, not a window, with its own `opening`, answering `open` with the project's program.
- **Renderer:** `open` replaces the window's screen, of its program or another's. On the Mac it's `window` today. On the web it ignores `program`.

This one is written by hand, to learn the path through it. Steps 2, 3 and 5 make that easier, so it comes last.
