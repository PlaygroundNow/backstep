# Style

How code and docs in this repo are written.

## Formatting

Prettier formats the runtime: 2 spaces, no semicolons, double quotes, trailing commas. Run `npm run format`.

Imports come in three groups, with a blank line between: platform (`node:*`), packages (`@bgotink/kdl`), then relative files. Use `import type` for anything that's only a type.

## TypeScript that Node runs as it is

Node runs the runtime's `.ts` files directly by stripping their types, so write only TypeScript whose types erase cleanly. `npm run check` type-checks it.

- No `enum`, `namespace` or constructor parameter properties.
- Import relative files with their extension: `import { read } from "./read.ts"`.

## Inline the logic

Write a function's steps in order, inside its body. Don't split the work into small helpers above it. If a step needs a name, give it a `const` inside the function, like `walk` in [lookup.ts](../runtime/lookup.ts).

Leave early for the cases that leave early, then write the main path:

```ts
if (!header || header.getName() !== "package") {
  throw new Error("Errors.PackageHeaderMissing", { cause: { module } })
}
```

Top-level functions are for code used from several places, like `read` and `write`, or `lookup` and `resolve`.

Destructure to name parts: `const [header, ...nodes] = document.nodes`. Use `for (let x of xs)` for work with side effects, and `map` or `flatMap` for transforms.

## Errors

Throw an error by its ref path, with its details in `cause`:

```ts
throw new Error("Errors.LinkNotFound", { cause: { path, link } })
```

## Comments

In a package, a ref's or slot's comment is the `//` comment just above its node, with no blank line between. It's the guide to that node, shown in the browser as markdown, so write it as documentation prose. Set a section's comment apart with a blank line, so it's no node's.

- Name the thing, then say what it does. Start with a noun phrase for what it is, then a full sentence. "The startup code for the [Launcher](Launcher) package, which registers events for starting programs, committing edits and triggering scheduled events." Not "What the launcher does when the host starts it: serve, ring and run every project".
- Don't open with What, How, Whether or Where, and don't make the comment a bare list after a colon.
- Link the refs, slots and packages it mentions by their path: `[Order](Wavechi.Order)`, `[cards](Wavechi.Order.cards)`. Write code, names and values in backticks: `` `default=0` ``. Backticks are code, never a link.
- Keep a slot's comment to a sentence. A ref, a package or a slot that does a lot gets paragraphs, and can end with a list of its key slots, each linked, with a few words on each.
- Keep the examples, e.g. `e.g. 110 a size up`: they say the most. Don't state what the node's links already say.
- Wrap at 100 columns.

Write it the way [Finch's documentation](https://finch.stuffwithstuff.com/) reads: plain, friendly and exact. It says what a thing is in a sentence, compares it to something the reader knows, then says what happens when you use it, and why.

> Finch is a simple bytecode interpreted, purely object-oriented, prototype-based, dynamically-typed programming language.

> Fields are like variables that are in scope within all methods of an object.

> The prototype's job is to be the parent that all instances of this type inherit from.

> When you send a message to an object, invoking the method with that name is how it responds.

> When you create a block, the code inside it isn't immediately executed.

> When executed, a sequence evaluates each of its expressions in order, and then returns the result of the last one.

> Because of this, all operators have the same precedence and associativity (left to right).

The same way, in a package:

```kdl
// A ref is like an object in Self: a bundle of slots that inherits the slots of every ref it
// links. Lookup finds its own slots first, then each link's, left to right, and the first match
// wins.
Ref {
```

In code, write short, lowercase `//` comments above the step they explain. An example value often says it best: `// e.g. @indexes/core/index at core/index.kdl`.

Use a JSDoc block only on exported functions and types. Mark stubs with `// TODO: <what>`. Don't comment what the code already says.

## Naming

| Kind | Case | e.g. |
| --- | --- | --- |
| Packages, refs | PascalCase | `Index`, `CodeDialect` |
| Code slots | camelCase | `findMany`, `toggle` |
| Data slots | snake_case | `remind_to`, `created_at` |
| Event slots | `evt_` + type | `evt_scheduled`, `evt_http_get` |
| TypeScript variables and functions | camelCase | `entryFile`, `leadsTo` |
| TypeScript types | PascalCase | `Slot`, `Package` |

## The code dialect

The dialect's rules are in [syntax/3-decided.kdl](../syntax/3-decided.kdl). These are the choices it leaves to you.

Write `let` with `=` when the value is a message, and without when it's a plain value:

```kdl
let todo = self find id: input.id
let opens #true
```

Group a run of variables in a `let` block, with a comment saying what they're for.

Give a setter a plain value or an operator's. If the value comes from a message, `let` it first:

```kdl
let effects = self openProjectSwitcher
state effects=effects
```

Put a record's slots on its line while they fit. When they don't, give them a block below, one per line. Write a slot by its name alone when a variable has that name: `own` for `own own`.

Put a long message's inputs on lines of their own below it, indented.

Open a block on its message's line and close it on a line of its own. Keep a block on one line only when it's short, like `then: { next }`. KDL allows one block per line, so when `and:` takes a block on the `if:` line, start `then:` on the next.

Use a cascade for several messages to one receiver: `columns add: tree; add: editor`.

A dot reads a slot, and a space sends a message: `row.path`, but `parts isEmpty` and `lineText toNumber`. Write `not:` before a value, as it's read, and in a condition prefer `unless:` or a positive word:

```kdl
let theming = not: theming
unless: included isEmpty then: { … }
if: prompt.in is at and: { not: isRefPrompt }
```

A layout's condition can send one message to a name's value, e.g. `if: confirm exists then: { … }`. Its other values are names, so a property still reads a message by a dot, e.g. `enabled=row.from.exists`, until they can be code.

Show a part when something holds with `if:`, not a list of one. Keep a boolean in the state and draw by it, and loop with `for:`:

```kdl
if: commenting then: {
  field comment { on-cancel { let commenting #false } }
}
else: {
  text about.comment format="markdown"
}
list gap=4 empty="No projects yet" {
  for: project in: projects { entry project.name }
}
```

A keyword after a message's last input goes to that input's value, so `value: state get: name` reads `state`'s slot. To send a keyword to a message's answer, `let` the answer first:

```kdl
let parts = path split: ":"
let line = parts at: 2
```

Name a message by what it answers or does, and its inputs by their roles: `self promptFor: "slot" in: path`, not `self asking in: path kind: "slot"`.

Don't name a variable after a message to the code, like `next` or `break`.

## Writing

This is for the README, the docs and anything else people read as prose. Bob Nystrom's [Finch docs](https://finch.stuffwithstuff.com/expressions.html) are the model: plain, active and conversational.

Say who does what, in the active voice:

- "You create an object by defining these things."
- "Programmers use the browser to read the index and commit changes to data, code or UI slots."

Keep one idea to a sentence. Short sentences that build on each other beat one long one held together by colons and commas:

- "Finch doesn't have any built-in operators: they're all just message sends. Because of this, all operators have the same precedence and associativity (left to right)."

Show, then explain. An example or a picture is worth more than a list of its parts, so don't describe what it already shows:

- "Then we can send it a message like so:", followed by the code.

Say what matters plainly, even when it's surprising:

- "It's important to realize that blocks really are just objects."

Avoid chains of descriptive clauses. Instead of "Code is edited in the browser, while the program runs: its packages on the left, a ref's slots, each with its kind and what it links, then the slot itself", write the one thing the reader needs: "Programmers use the browser to read the index and commit changes to data, code or UI slots."

## Scope

- Don't write tests unless asked. To check your work, run a throwaway script from outside the repo.
- Change only what the task needs. Leave unrelated stubs and TODOs alone.
- Ask before deciding function interfaces, where files go, or new refs, slots and links.
