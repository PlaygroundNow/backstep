# Plan

Backstep is a one-person prototype. It builds what has to be seen working, deeply, and leaves what a larger team would build. The [README](../README.md) says what Backstep is, and [style.md](style.md) how its code is written.

## Decisions so far

### Packages and dialects

A package is one KDL file, like [core/index.kdl](../core/index.kdl). Its first node, `package`, names it and the packages it links, e.g. `@indexes/core/sql` for `core/sql.kdl`, or `./billing` beside it.

A dialect reads every node, the way Rebol's dialects read blocks. A node's type annotation names its dialect, and each dialect is a ref linking `Index.Dialect`:

- `index`, the default, reads refs and slots: a node's values are its links, its properties its values, and its children its slots. The `//` comment just above a node is its comment, as markdown.
- `code` is Smalltalk's message syntax on KDL's lines. [syntax/3-decided.kdl](../syntax/3-decided.kdl) has its rules, with examples.
- `ui` lays out parts bound to values, which a renderer draws.
- `parse` matches nodes against rules. Every other dialect's syntax is written in it.
- `menu`, the launcher's, lays out a tray's menu.

Dialects nest. A node with an annotation is read by its dialect wherever it is, and a dialect can read some of its own nodes in another. A layout's `on-tap { … }` is code, and a code source can build a part of a view with `(ui)row { … }`.

### Code

A code slot links `Index.Code`, and its `(code)source` holds what it runs. It declares its `input` and `output`. Left out, `input` takes nothing and `output` answers anything.

A code slot with no source is a built-in or the host's. The runtime runs the built-ins by their path, e.g. `Index.Ref.linkedBy`, and replay doesn't record them, since they answer the same every time. The host runs the rest, e.g. `Sql.Database.exec`, and replay records each call.

A slot linking another code slot is that code with its input bound:

```kdl
open Todo.Todo.findMany {
  input order_by=due {
    not done=#true
  }
}
```

Every message is declared in the index, even the ones that take a block: `if:`, `for:`, `collect:`, `select:` and `try:` on `Index.Code`, `and:` and `or:` on `Index.Boolean`, and `ifAbsent:` on `Index.Ref` and `Index.Nothing`. The interpreter finds each by lookup, so a ref can declare its own.

The interpreter is stackless. Frames are plain data, never JavaScript's call stack, so a run can be traced, stopped at a step and replayed. Each line runs as a generator that asks the run for each message's answer.

### The index and the host

Every protocol is in the index, and JavaScript only carries and draws. What a renderer and the runtime say to each other, what a drawn part is, when a screen redraws, what a commit is: each is a ref, an event or code. The kernel reads, looks up and runs. A host provides capabilities and carries events, over HTTP for `bs serve` and in-process in the Mac app. A renderer draws parts.

A package asks the host only for what it truly needs. `Sql.Database.exec` runs a statement, and everything built on it, like `Sql.DurableTable`'s `find`, `findMany`, `create` and `update`, is code in the index. So it can be copied, overridden or mixed in like any code.

Each renderer declares what its platform can do, like opening a window, keyboard shortcuts or a context menu. A part asks for one by name, e.g. `opens="window"`, so it's plain where a screen depends on one platform.

Reflection goes through a mirror, as in Self. You ask `Index.Mirror` what a ref holds and links, e.g. `Mirror links of: slot`, not the ref itself, since a ref's own slots would hide the messages.

### Values

Values are strings, numbers, booleans and slots, never lists. A record is a slot linking its ref, like a todo linking `Todo.Todo`. A list is a slot linking `Index.List`, with numbered slots.

A record reads the way a row does. Its own slots, and its ref's values and code, read through. A slot its ref only declares, like `due Sql.Timestamp`, is nothing on a record that doesn't set it.

Values are typed, and names aren't, as in Red. A type is a ref linking `Index.Type`, so types are values too:

- Strings, numbers and booleans find their messages in `Index.String`, `Index.Number` and `Index.Boolean`. Nothing finds its own in `Index.Nothing`, like Red's `none!`.
- Any other type's value is a slot linking it and holding its text, like a time linking `Index.Time`.
- A type annotation is a literal: `(date-time)"2026-11-16T09:00:00Z"` is a time. Boot checks each typed value in a package, so a time that isn't one fails boot.
- A column's declaration types the host's data. A todo's `due` is declared `Sql.Timestamp`, which links `Index.Time`, so it reads as a time.

Typesets are links. `List` and `String` link `Index.Series`, where `has:` and `isEmpty` are declared once. `Time` and `Duration` link `Index.Scalar`.

## Editing and publishing

### Live commits

Each change is committed on its own, as it's made, and it's live at once. A live system has no branches to build changes up in.

A commit replaces one package's text. It carries `base`, the hash of the text it was edited from, and the program takes it only if `base` still matches. Otherwise someone committed first, and the editor merges the three texts before trying again.

To change something others use without breaking them, copy it by linking: a new ref links the original and overrides what changes. Later, move the overrides into the original and delete the copy.

History is the host's, if it keeps one. An editor's host might commit each change to git.

### Publishing shared packages

A shared package is edited live on its own instance, but its dependents only see a version once it's published. Publishing freezes the text as a semantic version, like `@ryan/twilio@1.2.0`, which never changes. A dependent loads the latest version on its next load, and a link can pin a major version: `"@ryan/twilio@1"`. The core is published the same way, as `@indexes/core/<name>`.

## The runtime

TypeScript that Node runs directly, in [runtime/](../runtime/):

| File | Does |
| --- | --- |
| [read.ts](../runtime/read.ts) | reads KDL text into a package, and writes a slot back as KDL |
| [lookup.ts](../runtime/lookup.ts) | looks up slots through links |
| [boot.ts](../runtime/boot.ts) | loads a program, binds its dialects, validates it, and runs commands and replays |
| [code.ts](../runtime/code.ts) | runs the code dialect, and calls built-ins and the host |
| [builtins.ts](../runtime/builtins.ts) | the built-in functions |
| [parse.ts](../runtime/parse.ts) | runs the parse dialect, and makes KDL nodes into `Kdl.Node` values |
| [tokens.ts](../runtime/tokens.ts) | KDL's tokens, for highlighting code alike in every editor |
| [host.ts](../runtime/host.ts) | the CLI's host: SQLite under `.backstep/`, and texts printed |
| [node.ts](../runtime/node.ts) | reads packages from files under Node |
| [embed.ts](../runtime/embed.ts) | the runtime for a host that embeds it, like [swift/](../swift/), bundled by `npm run bundle` |
| [client.ts](../runtime/client.ts) | a copy of a program in a web page, which runs a view's actions where it's drawn |
| [bs.ts](../runtime/bs.ts) | the CLI |

The web renderer is [web/](../web/): `<bs-view>`, which any page can include from `backstep.js`. A program serves it at `/ui/<screen>`, and [example/embed.html](../example/embed.html) shows one on another site's page.

## Milestones

1. **Done: read and look up.** `bs core/index.kdl 'Index.CodeDialect annotation'` prints `code`.
2. **Done: bind dialects.** `bs check` lists a program's dialects, and boot fails on one the kernel lacks.
3. **Done: run code.** [example/todo.kdl](../example/todo.kdl) boots, and `bs example/todo.kdl 'Todo.Todo toggle id: 1'` answers the toggled todo.
4. **Done: failure files.** A run that fails writes `.backstep/failures/<time>.kdl` beside its program: the error, where it failed, what started it, and every host call with its answer. `bs replay <file>` runs it again without the host and prints each line it ran. `bs replay <file> <step>` stops before a step and shows each frame. A failure that repeats the same way, its error and stacktrace, replaces the last file of it, counted, so it's one file, not one each time. `Run.Failure save` does that as code; a host only keeps the files, by `Run.Failures`' list, read, write and remove.
5. **Done: events.** An event slot links an event type and a code slot, like `evt_scheduled Scheduled.Scheduled Todo.Todo.remind`. Dispatching an event runs the code of each slot that matches it. `bs serve` answers HTTP requests as `Events.HTTP` events.
6. **Done: Scheduled in code.** When the host's alarm rings, `Scheduled.Scheduler.tick` finds the records that came due and dispatches `Scheduled.Scheduled` for each. `bs tick` rings the alarm.
7. **Done: series, nothing and types.** `Index.Series`, `Index.Nothing`, `Index.Type`, `Index.Time` and `Index.Duration`.
8. **Done: the parse dialect.** [core/kdl.kdl](../core/kdl.kdl) declares it, built in like Red's `parse`. [example/outline.kdl](../example/outline.kdl) uses it to list a screen's parts. Boot checks every code source and layout against its dialect's rules.
9. **Done: the ui dialect.** A screen is a slot linking `UI.View`, with its `state` and its `(ui)layout`. Handlers are code that sets the state by name.
10. **Done: Sql in code.** `Sql.DurableTable` is code over one host function, `Sql.Database.exec`.
11. **Done: dispatch and validation in code.** `Events.Event.dispatch` and `Index.Program validate` are code.
12. **Done: the UI protocol, in the index.** `UI.Opened` and `UI.Acted` are events, answered by `UI.Screens`. A failing action writes a failure file and replays.
13. **Done: drawing screens and failure files in code.** `UI.Screens` draws a screen and runs its actions, and `Run.Failure` writes and reads failure files.
14. **Done: commits and live redraws.** `Index.Program commit` checks the new text boots, keeps it, and reloads the program. Screens redraw where they're drawn, without losing what's typed.
15. **Done: the browser.** [core/browser.kdl](../core/browser.kdl), like Smalltalk's System Browser, is a screen in Miller columns. [browser.md](browser.md) is its plan.
16. **Done: developer mode.** Holding option outlines the part under the pointer and shows its source. Option-click opens the browser at it.
17. **Done: the new code dialect.** Smalltalk's message syntax, in [syntax/3-decided.kdl](../syntax/3-decided.kdl), with every package converted.
18. **The run log.** Every run recorded, not only failures, and screens for browsing them.
19. **Started: the launcher.** Backstep without a terminal: [launcher.md](launcher.md).
20. **The campaign.** `Sql.PostgresTable` and `SendCampaign` as code. Done: Twilio as code, over `Host.Http fetch`, with its credentials from `Host.Secrets`.
21. **Then:** column defaults applied on `create`, e.g. `default Sql.Now`, which nothing fills in yet.

## Later, or for a larger team

- capabilities worked out from a program's links, and checked against its host before it runs
- a remote instance: packages kept in SQLite and edited live, running in a Durable Object
- mixins, e.g. a view's data filled in only when it's served over HTTP
- the editor's three-way merge, and git history kept by its host
- the package service and publishing versions, syncing data, and a faster runtime

## Open questions

- A renderer sends the whole state back with each action, and a screen reloads whole lists, like `let todos = self open`. That's fine for a todo list; a long list would want only what changed.
- An event slot's code gets the whole event as its input. A `POST /toggle` with `{"id":1}` finds its id at `input.body.id`, not `input.id`. Should an event slot map the event into its code's input?
- A failure in one dispatched event fails the whole run that dispatched it. One todo's failing `remind` stops the rest from firing. Should `dispatch` record the failure and go on?
- A comment isn't a slot, so code can't read it. Should it be readable?
