# Backstep

Backstep's program is its index: packages of refs and slots in KDL, in `core/`, `launcher/` and `example/`, booted and run by a small runtime in `runtime/` (TypeScript) and drawn by renderers in `web/` (a `<bs-view>` any page can include) and `swift/` (macOS). [docs/plan.md](docs/plan.md) is the plan, [docs/browser.md](docs/browser.md) the browser's, and [docs/style.md](docs/style.md) how code and docs are written.

## Runtime or index: always say why

Whenever you write or change code, say where it lives and why, in your reply and briefly in a comment where it isn't obvious. The index is the default: behavior written in KDL is browsable, editable in the browser, committed and replayed like everything else, and a program can override it. Code belongs in the runtime only when it can't be in the index:

- **The kernel**: reading KDL, booting, the code dialect's evaluator, the parse dialect, lookups. What the index is made of can't be written in it.
- **Built-ins** an `Index.Code` slot marks `Built in.`: primitives the code dialect can't express, or that would be far too slow in it, e.g. hashing, KDL tokens, editing a package's text by its spans.
- **Host functions**, which an `Index.Code` slot marks `The host provides it.`: I/O and the platform, e.g. files, SQLite, HTTP, windows, the clipboard.
- **Renderers**: drawing parts natively and the platform's events. What a part means, its state, its actions and what a gesture does stay in the index, e.g. `UI.Screens`; a renderer only draws what it's answered and does the effects it's given.

Renderers and hosts are the boundary, and they should change rarely, only to expose a new behavior of their platform. So they expose generic primitives, e.g. hover, click with the keys held, scroll, a layer over another part, a style's sub-states, which the UI index makes conform to its semantic protocol. Application-level ideas, e.g. inspecting a part, a browser, a theme's particular looks, are written in the index on top of those primitives, never named in a renderer, since a change to them would otherwise have to be made in every host.

Even then, declare it in the index: a built-in or host function is an `Index.Code` slot with its input, output and comment, and what a renderer does is described on `UI.Renderer` and the parts in `Parts`. Prefer moving logic out of the runtime into KDL when a change touches it.

## Checking a change

- `npm run check` typechecks the runtime; `node runtime/bs.ts check <file.kdl>` boots a program, e.g. `example/todo.kdl` and `launcher/launcher.kdl`.
- `swift build` in `swift/` builds the renderer; the Mac app runs a bundled copy of core and the runtime, refreshed by `npm run bundle`.
- A run that fails writes a failure file to `.backstep/failures/` beside its program; delete any your own checks write.
