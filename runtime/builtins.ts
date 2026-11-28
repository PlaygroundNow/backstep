import { format as formatKdl, getLocation, parse as parseKdlText } from "@bgotink/kdl"
import type { Node as KdlNode } from "@bgotink/kdl"

import type { Context } from "./code.ts"
import { fromData, toData } from "./code.ts"
import type { Data } from "./code.ts"
import { evaluate } from "./code.ts"
import { nodeValue } from "./parse.ts"
import { field, leadsTo, lookup, resolve } from "./lookup.ts"
import type { Packages } from "./lookup.ts"
import { commentLines, docOf, readNode, write } from "./read.ts"
import type { Slot, Value } from "./read.ts"
import { sha256 } from "./sha256.ts"
import { kdlTokens } from "./tokens.ts"

/**
 * A built-in function. It's a code slot with no source that the runtime
 * implements itself, by the path where it's declared, e.g. Index.Ref.linkedBy.
 * Unlike a host function, it answers the same every time, so replay doesn't
 * record it.
 */
export type Builtin = (call: {
  self: Value | undefined
  input: Slot
  context: Context
}) => Value | undefined | Promise<Value | undefined>

// a list of values, e.g. refs, as numbered slots from 1
const listOf = (items: Value[]): Slot => ({
  links: ["Index.List"],
  slots: Object.fromEntries(
    items.map((item, index) => [String(index + 1), item]),
  ),
})

// self as a ref or slot, or an error naming the message, e.g. linkedBy sent to a number
const slotOf = (self: Value | undefined, selector: string): Slot => {
  if (typeof self !== "object") {
    throw new Error("Errors.MessageNotUnderstood", {
      cause: { receiver: typeof self, selector },
    })
  }
  return self
}

/** A typed value: a slot linking its type, holding its text, e.g. a time. */
export const typed = (
  type: string,
  value: string | number | boolean,
  types?: Record<string, string>,
): Slot => {
  // its type's annotation, e.g. date-time for Index.Time, so it's written that way
  const annotation = Object.keys(types ?? {}).find(
    (name) => types![name] === type,
  )
  return annotation
    ? { links: [type], slots: {}, value, annotation }
    : { links: [type], slots: {}, value }
}

// a time's milliseconds, from a time or a time's text, e.g. "2026-11-16T09:00:00Z"
// whether two values are the same: the same value, the same typed value's text, the same
// slot, or slots linking the same and holding the same, e.g. two records of the same todo
const same = (a: Value | undefined, b: Value | undefined): boolean => {
  if (typeof a !== "object" || typeof b !== "object") return a === b
  if (a === b) return true
  if (a.value !== undefined || b.value !== undefined) return a.value === b.value
  return (
    a.links.join() === b.links.join() &&
    JSON.stringify(toData(a)) === JSON.stringify(toData(b))
  )
}

// a text as a KDL string holds it: without the newlines it ends with, and a line of only
// spaces empty
export const kdlText = (text: string) =>
  text
    .replace(/\n+$/, "")
    .split("\n")
    .map((line) => (line.trim() ? line : ""))
    .join("\n")

// a list's items in order
const itemsOf = (list: Slot): Value[] =>
  Object.keys(list.slots)
    .sort((a, b) => Number(a) - Number(b))
    .map((key) => list.slots[key]!)

// where a line starts, e.g. a node's, before its indentation
const lineStartOf = (text: string, at: number) =>
  text.lastIndexOf("\n", at - 1) + 1

// a package's text with a node's comment, the // lines above it, as given, from where its
// comment starts, if it has one, to its node, or taken off, for an empty one, e.g. a slot's
// comment edited in the browser
const commented = (text: string, start: number, doc: number | undefined, comment: string) => {
  const from = doc ?? start
  const lines = comment.trim() ? commentLines(comment.trim(), indentOf(text, start)) : ""
  // its first line written from where the node's line starts, so each takes the node's indent
  const lineStart = lineStartOf(text, from)
  return text.slice(0, lineStart) + lines + text.slice(lineStartOf(text, start))
}

// the spaces a node's line starts with, e.g. two for a ref's slot
const indentOf = (text: string, at: number) => {
  const start = lineStartOf(text, at)
  const indent = text.slice(start, at)
  return indent.trim() ? "" : indent
}

// a ref's or slot's package and where its node is in its package's text
// a name or path as KDL: bare, e.g. Browser.Theme, or quoted if it can't be, e.g. "1"
const kdlName = (name: string) =>
  /^[A-Za-z_][\w.\-]*$/.test(name) && !["true", "false", "null", "inf", "nan"].includes(name)
    ? name
    : JSON.stringify(name)

// a text with a node added in the block of the node between start and end, on a line of its
// own before its closing brace, indented as its block's are, or in a block given it
const insertNode = (text: string, start: number, end: number, added: string) => {
  const indent = indentOf(text, start)
  const inner = `${indent}  `
  const lines = added
    .split("\n")
    .map((line) => (line ? inner + line : line))
    .join("\n")
  // a block of its own, even an empty one, e.g. Todo.Note Index.Ref { }, takes it inside
  const node = parseKdlText(text.slice(start, end)).nodes[0]
  if (!node?.children) {
    return text.slice(0, end) + ` {\n${lines}\n${indent}}` + text.slice(end)
  }
  // before the line its closing brace is on, or before the brace when it shares a line
  const close = end - 1
  const closeLine = lineStartOf(text, close)
  if (!text.slice(closeLine, close).trim()) {
    return text.slice(0, closeLine) + `${lines}\n` + text.slice(closeLine)
  }
  return text.slice(0, close) + `\n${lines}\n${indent}` + text.slice(close)
}

// the fragment a node of the ui dialect draws, by its path: an include's, e.g. include
// Browser.Browser.toolbar, or one named by its path, e.g. Wavechi.Order.card, or none
const fragmentPath = (name: string, first: unknown): string | undefined =>
  name === "include" ? String(first ?? "") : name.includes(".") ? name : undefined

// a node's text, as Kdl.Node reads scans it: what its parts bind, outside its handlers, and its
// handlers', each with that of each fragment it includes, however deep, kept for each node
type ReadTexts = { bound: string; handlers: string; uses: Map<string, "whole" | Set<string> | null> }
const readTextsOf = new WeakMap<object, ReadTexts>()
const readTexts = (node: KdlNode, packages: Packages, inside = new Set<string>()): ReadTexts => {
  const kept = readTextsOf.get(node)
  if (kept) return kept
  const bound: string[] = []
  const handlers: string[] = []
  const walk = (current: KdlNode) => {
    if (current.getName().startsWith("on-")) {
      handlers.push(JSON.stringify(current))
      return
    }
    bound.push(
      JSON.stringify([
        current.getArguments(),
        current.getPropertyEntries().map((entry) => [entry.getName(), entry.getValue()]),
      ]),
    )
    const path = fragmentPath(current.getName(), current.getArguments()[0])
    if (path !== undefined) {
      const fragment = inside.has(path) ? undefined : resolve(packages, path)
      if (typeof fragment === "object" && fragment.dialect) {
        inside.add(path)
        const texts = readTexts(fragment.dialect.node, packages, inside)
        inside.delete(path)
        bound.push(texts.bound)
        handlers.push(texts.handlers)
      }
    }
    for (let child of current.children?.nodes ?? []) walk(child)
  }
  walk(node)
  const texts = { bound: bound.join("\n"), handlers: handlers.join("\n"), uses: new Map() }
  readTextsOf.set(node, texts)
  return texts
}

// how a node's text uses a name: not at all, whole, or only some of its slots, e.g. name and path
// of row, worked out once for each node, text and name
const usesOf = (texts: ReadTexts, text: string, name: string, pattern: (name: string) => RegExp) => {
  const key = `${text === texts.bound ? "bound" : "handlers"} ${name}`
  if (texts.uses.has(key)) return texts.uses.get(key)!
  const matches = [...text.matchAll(pattern(name))]
  const uses = !matches.length
    ? null
    : matches.some((match) => match[1] === undefined)
      ? "whole"
      : new Set(matches.map((match) => match[1]!))
  texts.uses.set(key, uses)
  return uses
}

// each booted program's cache, by its packages, emptied past what it keeps
const caches = new WeakMap<object, Map<string, Value>>()
const cacheOf = (packages: Packages) => {
  let cache = caches.get(packages)
  if (!cache) caches.set(packages, (cache = new Map()))
  return cache
}

// a node's text as names are found in it, with that of each fragment it includes, however deep.
// It's kept for each node, since a booted program's nodes never change. Only a fragment including
// itself, through others or not, is left out where it recurs
const mentionTexts = new WeakMap<object, string>()
const mentionable = (node: KdlNode, packages: Packages, inside = new Set<string>()): string => {
  const kept = mentionTexts.get(node)
  if (kept !== undefined) return kept
  const texts = [JSON.stringify(node)]
  const find = (current: KdlNode) => {
    const path = fragmentPath(current.getName(), current.getArguments()[0])
    if (path !== undefined) texts.push(included(path, packages, inside))
    for (let child of current.children?.nodes ?? []) find(child)
  }
  find(node)
  const text = texts.join("\n")
  mentionTexts.set(node, text)
  return text
}

// the text of the fragment an include names, e.g. Browser.Browser.toolbar, all of it, or nothing
// for one it's already inside, e.g. one including itself, so a fragment's text kept is whole
const included = (path: string, packages: Packages, inside = new Set<string>()): string => {
  if (inside.has(path)) return ""
  const fragment = resolve(packages, path)
  if (typeof fragment !== "object" || !fragment.dialect) return ""
  inside.add(path)
  const text = mentionable(fragment.dialect.node, packages, inside)
  inside.delete(path)
  return text
}

const spanOf = (
  packages: Packages,
  paths: Map<Slot, string>,
  of: Value | undefined,
  code: string,
) => {
  const slot = slotOf(of, code)
  const pkg = packages.get(paths.get(slot)?.split(".")[0] ?? "")
  if (!pkg || !slot.span) {
    throw new Error("Errors.NodeNotFound", {
      cause: { path: paths.get(slot) ?? "" },
    })
  }
  return { pkg, ...slot.span }
}

const millisecondsOf = (time: Value | undefined): number => {
  const text = typeof time === "object" ? time.value : time
  const milliseconds = new Date(String(text)).getTime()
  if (Number.isNaN(milliseconds)) {
    throw new Error("Errors.TimeInvalid", { cause: { time: String(text) } })
  }
  return milliseconds
}

// a duration's milliseconds, from its ISO 8601 text, e.g. PT1H, or P1DT12H
const durationOf = (text: string): number => {
  const match =
    /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(text)
  if (!match || text === "P" || text.endsWith("T")) {
    throw new Error("Errors.DurationInvalid", { cause: { duration: text } })
  }
  const [, days = 0, hours = 0, minutes = 0, seconds = 0] = match
  return (
    ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60_000 +
    Number(seconds) * 1000
  )
}

/**
 * The types whose values are slots holding their text, by path. Each has a
 * check that a text is one, e.g. Index.Time's check that
 * "2026-11-16T09:00:00Z" is a time.
 */
export const typesHeld: Record<
  string,
  (text: string | number | boolean) => void
> = {
  "Index.Time": (text) => millisecondsOf(String(text)),
  "Index.Duration": (text) => durationOf(String(text)),
}

// the types a declared slot can be, most specific first: a union, a list, then the scalars
const declaredTypes = [
  "Index.OneOf",
  "Index.List",
  "Index.Time",
  "Index.Duration",
  "Index.String",
  "Index.Number",
  "Index.Boolean",
]

/** A declared slot's type, e.g. Index.Time for one declared Sql.Timestamp, or its first link. */
export const typeName = (packages: Packages, declared: Slot): string =>
  declaredTypes.find((type) => leadsTo(packages, declared, type)) ?? declared.links[0] ?? "Index.Ref"

/** A value's type, as Mirror type answers it, e.g. Index.String, Index.Time or Todo.Todo. */
export const valueType = (value: Value | undefined): string => {
  if (value === undefined) return "Index.Nothing"
  if (typeof value === "string") return "Index.String"
  if (typeof value === "number") return "Index.Number"
  if (typeof value === "boolean") return "Index.Boolean"
  return value.links[0] ?? "Index.Ref"
}

/** The built-in functions, by the path where each is declared. */
// the node whose children are a slot's body: its own dialect's, e.g. a (ui) fragment, or its
// source's, e.g. a code slot's (code)source, or its layout's, e.g. a screen's (ui)layout. It also
// answers where its braces' insides are in its package's text, the line the braces open on, and
// the column its node starts at
const bodyOf = (slot: Slot, packages: Packages, paths: Map<Slot, string>) => {
  const { source, layout } = slot.slots
  const node =
    slot.dialect?.node ??
    (typeof source === "object" ? source.dialect?.node : undefined) ??
    (typeof layout === "object" ? layout.dialect?.node : undefined)
  const pkg = packages.get(paths.get(slot)?.split(".")[0] ?? "")
  const braces = node?.children && getLocation(node.children)
  const at = node && getLocation(node)
  if (!pkg || !braces || !at) return undefined
  return {
    pkg,
    // a document's location is inside its braces
    inner: { start: braces.start.offset, end: braces.end.offset },
    line: braces.start.line,
    column: at.start.column,
  }
}

export const builtins: Record<string, Builtin> = {
  // e.g. Todo.Todo for Scheduled.Table: every ref whose links lead to it
  "Index.Ref.linkedBy": ({ self, context: { packages, paths } }) => {
    const target = paths.get(slotOf(self, "linkedBy"))
    if (!target) return listOf([])

    const refs: Slot[] = []
    for (let pkg of packages.values()) {
      for (let ref of Object.values(pkg.refs)) {
        if (ref !== self && leadsTo(packages, ref, target)) refs.push(ref)
      }
    }
    return listOf(refs)
  },

  // e.g. due for Todo.Todo and Scheduled.At: its first own slot whose links lead to a path
  "Index.Ref.slotLinking": ({ self, input, context: { packages } }) => {
    const target = String(input.slots.path)
    const found = Object.entries(slotOf(self, "slotLinking").slots).find(
      ([, slot]) => typeof slot === "object" && leadsTo(packages, slot, target),
    )
    return found?.[0]
  },

  // e.g. record get due: a slot by a name in a variable, the way a line reads it
  "Index.Ref.get": ({ self, input, context: { packages, paths } }) =>
    field(packages, paths, slotOf(self, "get"), String(input.slots.name)),

  // e.g. Todo.Todo
  "Index.Ref.path": ({ self, context: { paths } }) =>
    paths.get(slotOf(self, "path")),

  // e.g. Scheduled.Scheduled new ref: Todo.Todo makes a record linking it, its input as its slots,
  // from's first, e.g. self new from: data id: 1, each typed as it declares, e.g. due, a time
  "Index.Ref.new": ({ self, input, context }) => {
    const { packages, paths, types } = context
    const ref = slotOf(self, "new")
    const path = paths.get(ref)

    const { from, ...rest } = input.slots
    const slots: Record<string, Value> = {
      ...(typeof from === "object" ? from.slots : {}),
      ...rest,
    }

    // e.g. a todo's due, declared Sql.Timestamp, which links Index.Time, or for a slot that's
    // one of many types, the first of its options whose text it is, e.g. a time's
    for (let [name, value] of Object.entries(slots)) {
      const declared = lookup(packages, ref, name)
      if (typeof value === "object" || typeof declared !== "object") continue
      const options = leadsTo(packages, declared, "Index.OneOf")
        ? Object.values(declared.slots).filter((option): option is Slot => typeof option === "object")
        : [declared]
      for (let option of options) {
        const type = Object.keys(typesHeld).find((held) => leadsTo(packages, option, held))
        if (!type) continue
        try {
          typesHeld[type]!(value)
        } catch {
          continue
        }
        slots[name] = typed(type, value, types)
        break
      }
    }
    return { links: path ? [path] : [], slots }
  },

  // whether a value is of a type: a scalar's by what it is, a time's or a duration's a slot
  // linking it, a list's a list, and any other type's a record that links it. A slot declared
  // with a type answers for its type, e.g. Wavechi.Order.created_at for a Sql.Timestamp's
  "Index.Type.accepts": ({ self, input, context: { packages } }) => {
    const type = slotOf(self, "accepts")
    const value = input.slots.value
    const name = typeName(packages, type)
    if (name === "Index.String") return typeof value === "string"
    if (name === "Index.Number") return typeof value === "number"
    if (name === "Index.Boolean") return typeof value === "boolean"
    if (typeof value !== "object") return false
    if (name === "Index.List") return value.links.includes("Index.List")
    if (name in typesHeld) return value.value !== undefined && leadsTo(packages, value, name)
    return leadsTo(packages, value, name)
  },

  // a value of a type made from another, e.g. Time new: "2026-11-16T09:00:00Z", Number new:
  // "17" or String new: 17, or Errors.NotConvertible. With no new:, a record, as Ref's new makes
  "Index.Type.new": (call) => {
    const { self, input, context } = call
    if (!("new" in input.slots)) return builtins["Index.Ref.new"]!(call)
    const type = context.paths.get(slotOf(self, "new")) ?? ""
    const given = input.slots.new
    const text = typeof given === "object" ? given.value : given
    const fail = () => {
      throw new Error("Errors.NotConvertible", { cause: { type, value: toData(given) } })
    }
    if (type === "Index.String") return text === undefined ? fail() : String(text)
    if (type === "Index.Number") {
      const number = typeof text === "number" ? text : Number(text)
      return text === "" || text === undefined || Number.isNaN(number) ? fail() : number
    }
    if (type === "Index.Boolean") {
      if (typeof text === "boolean") return text
      return text === "true" ? true : text === "false" ? false : fail()
    }
    const check = typesHeld[type]
    if (!check || text === undefined) return fail()
    try {
      check(text)
    } catch {
      fail()
    }
    return typed(type, text, context.types)
  },

  // e.g. Sql.RecordNotFound raise table: Todo.Todo id: 9 fails the run with it. Its input is the details
  "Index.Ref.raise": ({ self, input, context: { paths } }) => {
    throw new Error(paths.get(slotOf(self, "raise")) ?? "Errors.Raised", {
      cause: toData(input),
    })
  },

  // e.g. at Todo.Todo.remind "example/todo.kdl:105": it in the index dialect, named. Its
  // values are its links but Index.Ref, which every slot links. It's indented if asked
  "Index.Ref.toKdl": ({ self, input }) => {
    const name = String(input.slots.name ?? "-")
    const indent = String(input.slots.indent ?? "")
    if (typeof self !== "object") {
      return `${indent}${name} ${write("-", { links: [], slots: { v: self ?? "" } }).slice(4)}`
    }
    const strip = (slot: Slot): Slot => ({
      ...slot,
      links: slot.links.filter((link) => link !== "Index.Ref"),
      slots: Object.fromEntries(
        Object.entries(slot.slots).map(([key, value]) => [
          key,
          typeof value === "object" && value.value === undefined
            ? strip(value)
            : value,
        ]),
      ),
    })
    return write(name, strip(self), indent)
  },

  // e.g. { "done": true }, for the host or a database
  "Index.Ref.toJson": ({ self }) => JSON.stringify(toData(self) ?? null),

  // e.g. "{\"done\":true}" parseJson makes objects slots and arrays lists
  "Index.String.parseJson": ({ self }) => fromData(JSON.parse(String(self))),

  "Index.Boolean.not": ({ self }) => !self,

  // e.g. an on-tap's node run self: owner names: state runs its children as code, on self, with its
  // names the slot's, which the code's let x = … sets
  // e.g. an event's node, read in the index dialect. Its values are links, its properties and
  // children are slots, and its typed values link their types
  "Kdl.Node.value": ({ self, context: { types = {} } }) => {
    const node = slotOf(self, "value").node
    if (!node) throw new Error("Errors.NodeMissing")
    const slot = readNode(node, "value")
    const link = (current: Slot) => {
      for (let value of Object.values(current.slots)) {
        if (typeof value !== "object") continue
        if (
          value.annotation &&
          !value.links.length &&
          types[value.annotation]
        ) {
          value.links = [types[value.annotation]!]
        }
        link(value)
      }
    }
    link(slot)
    return slot
  },

  // e.g. an on-tap's node closing names: closed answers only the names it mentions, e.g. row but not a
  // whole column, so an action carries what it reads and not everything in scope
  "Kdl.Node.closing": ({ self, input }) => {
    const node = slotOf(self, "closing").node
    if (!node) throw new Error("Errors.NodeMissing")
    const names = input.slots.names
    if (typeof names !== "object") return { links: [], slots: {} }
    const text = JSON.stringify(node)
    const slots: Slot["slots"] = {}
    for (let [name, value] of Object.entries(names.slots)) {
      // each place it's named, with the slot it reads of it if any, e.g. row.name
      const uses = [
        ...text.matchAll(
          new RegExp(`(^|[^\\w.])${name}(\\.(\\w+))?(?!\\w)`, "g"),
        ),
      ]
      if (!uses.length) continue
      if (
        typeof value !== "object" ||
        uses.some((use) => use[3] === undefined)
      ) {
        slots[name] = value
        continue
      }
      // only reads slots of it, e.g. column.path, so what it doesn't, e.g. a column's rows, stays
      const read = new Set(uses.map((use) => use[3]))
      slots[name] = {
        ...value,
        slots: Object.fromEntries(
          Object.entries(value.slots).filter(([key]) => read.has(key)),
        ),
      }
    }
    return { links: [], slots }
  },

  // e.g. {"row":{"name":"go","path":"Browser.Browser.go"}}: the values a node in the ui dialect
  // reads, as text, so a part drawn can be kept until one changes. They're each name its parts bind,
  // bare or as {x}, outside its handlers, and each closed name its handlers close over. Each holds
  // only the slots read, e.g. row.name, in the node's text or an included fragment's. Built in for
  // its speed, since it runs for every part drawn. What each node reads is worked out once and kept
  "Kdl.Node.reads": ({ self, input, context: { packages } }) => {
    const record = slotOf(self, "reads")
    const names = input.slots.names
    const closed = input.slots.closed
    const node = record.node
    // a node made as a record, e.g. a screen's inspecting's include, read whole
    if (!node) return JSON.stringify(toData(record))
    const texts = readTexts(node, packages)
    // how each name's used, by a binding or a handler or both, its slots read merged
    const used = new Map<string, { value: Value; uses: "whole" | Set<string> }>()
    const take = (from: Value | undefined, text: string, pattern: (name: string) => RegExp) => {
      if (typeof from !== "object") return
      for (let [name, value] of Object.entries(from.slots)) {
        const uses = usesOf(texts, text, name, pattern)
        if (!uses) continue
        const had = used.get(name)?.uses
        const merged =
          uses === "whole" || had === "whole" ? "whole" : new Set([...(had ?? []), ...uses])
        used.set(name, { value, uses: merged })
      }
    }
    // a binding names it bare, e.g. text todo.title, or fills it in, e.g. "{todos.length} left"
    take(names, texts.bound, (name) => new RegExp(`(?:^|[^\\w.$])${name}(?:\\.(\\w+))?(?!\\w)`, "g"))
    take(closed, texts.handlers, (name) => new RegExp(`(?:^|[^\\w.])${name}(?:\\.(\\w+))?(?!\\w)`, "g"))
    // only the slots of each read, e.g. row.name, so its other slots changing keeps it
    const read: Record<string, Data> = {}
    for (let [name, { value, uses }] of used) {
      // a step that isn't a slot of its own, e.g. todos.length or rows.isEmpty, is worked out from
      // the whole value, so it's read whole
      read[name] =
        uses === "whole" ||
        typeof value !== "object" ||
        value.value !== undefined ||
        [...uses].some((key) => !Object.hasOwn(value.slots, key))
          ? (toData(value) ?? null)
          : (toData({
              ...value,
              slots: Object.fromEntries(
                [...uses].filter((key) => value.slots[key] !== undefined).map((key) => [key, value.slots[key]!]),
              ),
            }) ?? null)
    }
    return JSON.stringify(read)
  },

  // e.g. inspected for a node that draws inspected: the names it mentions, of those given,
  // in its own text or that of a fragment it includes, however deep, e.g. include
  // Browser.Browser.column's, so a screen can draw again only what reads a name that changed.
  // A text scan, as closing's, built in for its speed, since it runs on every action
  "Kdl.Node.mentions": ({ self, input, context: { packages } }) => {
    const record = slotOf(self, "mentions")
    const names = input.slots.names
    if (typeof names !== "object") return listOf([])
    // a node read from text, with every fragment it includes, or one made as a record, e.g. a
    // screen's inspecting's include
    const text = record.node
      ? mentionable(record.node, packages)
      : [
          JSON.stringify(toData(record)),
          ...(record.slots.name === "include" && typeof record.slots.arguments === "object"
            ? [included(String(record.slots.arguments.slots["1"] ?? ""), packages)]
            : []),
        ].join("\n")

    return listOf(
      Object.keys(names.slots).filter((name) =>
        new RegExp(`(^|[^\\w.])${name}(?!\\w)`).test(text),
      ),
    )
  },

  // e.g. a part drawn, by what it read: kept in the running program, emptied when it boots again
  "Index.Cache.at": ({ input, context: { packages } }) =>
    cacheOf(packages).get(String(input.slots.key)),
  "Index.Cache.keep": ({ input, context: { packages } }) => {
    const cache = cacheOf(packages)
    // past what it keeps, emptied, since what's kept is quickly kept again
    if (cache.size > 50000) cache.clear()
    cache.set(String(input.slots.key), input.slots.value!)
    return input.slots.value
  },

  "Kdl.Node.run": async ({ self, input, context }) => {
    const node = slotOf(self, "run").node
    if (!node) throw new Error("Errors.NodeMissing")
    const names = input.slots.names
    return evaluate(context, {
      lines: node.children?.nodes ?? [],
      self: input.slots.self,
      variables: typeof names === "object" ? names.slots : {},
      code: String(input.slots.code ?? "node"),
      // a screen's handler: its state's names, read and set as one by state
      state:
        input.slots.state === undefined
          ? undefined
          : (toData(input.slots.state) as string[]),
    })
  },

  // reflection, through Index.Mirror, of input's of: e.g. title, done and due for Todo.Todo
  "Index.Mirror.slots": ({ input }) =>
    listOf(Object.keys(slotOf(input.slots.of, "slots").slots)),

  // e.g. method and path for an HTTP event slot: its own values, typed values among them
  "Index.Mirror.values": ({ input }) =>
    listOf(
      Object.entries(slotOf(input.slots.of, "values").slots)
        .filter(
          ([, value]) => typeof value !== "object" || value.value !== undefined,
        )
        .map(([name]) => name),
    ),

  // its own slots that are slots, not values or typed values
  "Index.Mirror.children": ({ input }) =>
    listOf(
      Object.values(slotOf(input.slots.of, "children").slots).filter(
        (value): value is Slot =>
          typeof value === "object" && value.value === undefined,
      ),
    ),

  "Index.Mirror.links": ({ input }) =>
    listOf([...slotOf(input.slots.of, "links").links]),

  // e.g. Todo.Todo for Todo.Todo.remind, by its path
  "Index.Mirror.owner": ({ input, context: { packages, paths } }) => {
    const path = paths.get(slotOf(input.slots.of, "owner"))
    const owner = path?.split(".").slice(0, -1).join(".")
    if (!owner || !owner.includes(".")) return undefined
    const found = resolve(packages, owner)
    return typeof found === "object" ? found : undefined
  },

  "Index.Mirror.path": ({ input, context: { paths } }) =>
    typeof input.slots.of === "object" ? paths.get(input.slots.of) : undefined,

  // a value leads nowhere
  "Index.Mirror.leadsTo": ({ input, context: { packages } }) =>
    typeof input.slots.of === "object" &&
    leadsTo(packages, input.slots.of, String(input.slots.path)),

  // e.g. Todo.Todo.remind for evt_scheduled Scheduled.Scheduled Todo.Todo.remind and Index.Code
  "Index.Mirror.linked": ({ input, context: { packages } }) => {
    const path = String(input.slots.path)
    for (let link of slotOf(input.slots.of, "linked").links) {
      if (link === path) continue
      const target = resolve(packages, link)
      if (typeof target === "object" && leadsTo(packages, target, path))
        return target
    }
    return undefined
  },

  // e.g. Index.String for "Add", Index.Time for a time, Todo.Todo for a todo, or Index.Nothing
  "Index.Mirror.type": ({ input }) => {
    const { of } = input.slots
    if (of === undefined) return "Index.Nothing"
    if (typeof of === "string") return "Index.String"
    if (typeof of === "number") return "Index.Number"
    if (typeof of === "boolean") return "Index.Boolean"
    return of.links[0] ?? "Index.Ref"
  },

  // e.g. path: "todo.title" names: names reads the first name's value in names, or else a path in
  // the index. Each step after it is read as a line reads it, and a built-in with no input, e.g.
  // length, answers for itself
  "Index.Mirror.read": ({ input, context }) => {
    const { packages, paths } = context
    const { names } = input.slots
    const [first = "", ...steps] = String(input.slots.path).split(".")
    const held = typeof names === "object" ? names.slots : {}
    if (!(first in held)) return resolve(packages, String(input.slots.path))

    let current: Value | undefined = held[first]
    for (let step of steps) {
      if (typeof current !== "object") return undefined
      const found: Value | undefined = field(packages, paths, current, step)
      const builtin =
        typeof found === "object" && leadsTo(packages, found, "Index.Code")
          ? builtins[paths.get(found) ?? ""]
          : undefined
      current = builtin
        ? ((builtin({
            self: current,
            input: { links: [], slots: {} },
            context,
          }) as Value | undefined) ?? undefined)
        : found
    }
    return current
  },

  // e.g. Todo.Todo.view.layout's (ui) node, as a Kdl.Node, or nothing for a slot in no dialect
  "Index.Mirror.node": ({ input, context: { types = {} } }) => {
    const { of } = input.slots
    if (typeof of !== "object" || !of.dialect) return undefined
    return nodeValue(of.dialect.node, types, true)
  },

  // e.g. in: state name: key value: given sets a slot's own slot by a name in a variable
  "Index.Mirror.put": ({ input }) => {
    const slot = slotOf(input.slots.in, "put")
    const { value } = input.slots
    const name = String(input.slots.name)
    if (value === undefined) delete slot.slots[name]
    else slot.slots[name] = value
    return slot
  },

  // e.g. links: values from: cause makes a slot linking those, e.g. the values of a KDL node. Its
  // slots are a copy of from's
  "Index.Mirror.make": ({ input }) => {
    const { links, from } = input.slots
    return {
      links: typeof links === "object" ? itemsOf(links).map(String) : [],
      slots: typeof from === "object" ? { ...from.slots } : {},
    }
  },

  // a slot like it, its own slots a copy, e.g. a screen's names for one of a list's items
  // e.g. draft=…: each of its slots' values as text, by name. A value changed since, even in
  // place, e.g. a list added to, compares different, as a screen finds the names that changed
  "Index.Mirror.fingerprints": ({ input }) => {
    const slot = slotOf(input.slots.of, "fingerprints")
    return {
      links: [],
      slots: Object.fromEntries(
        Object.entries(slot.slots).map(([name, value]) => [
          name,
          JSON.stringify(toData(value)) ?? "",
        ]),
      ),
    }
  },

  "Index.Mirror.copy": ({ input }) => {
    const slot = slotOf(input.slots.of, "copy")
    return { links: [...slot.links], slots: { ...slot.slots } }
  },

  // e.g. 70 for Todo.Todo.toggle: the line its node starts on in its package's text
  "Index.Mirror.line": ({ input }) =>
    typeof input.slots.of === "object" ? input.slots.of.line : undefined,

  "Index.Mirror.comment": ({ input }) =>
    typeof input.slots.of === "object" ? input.slots.of.comment : undefined,

  // e.g. example/todo.kdl for Todo.Todo.toggle: the module of the package it's in
  "Index.Mirror.module": ({ input, context: { packages, paths } }) => {
    const path = paths.get(slotOf(input.slots.of, "module"))
    return path ? packages.get(path.split(".")[0] ?? "")?.module : undefined
  },

  // its node's text, as its package's text has it, e.g. toggle Index.Code … { … }
  "Index.Mirror.source": ({ input, context: { packages, paths } }) => {
    const slot = slotOf(input.slots.of, "source")
    const pkg = packages.get(paths.get(slot)?.split(".")[0] ?? "")
    if (!pkg || !slot.span) return undefined
    return pkg.text.slice(slot.span.start, slot.span.end)
  },

  // e.g. Todo.Todo.toggle's code, its (code)source's lines without their indent, and the line
  // the first is on in its package: the body of its own dialect's node, e.g. a (ui) fragment, or
  // of its source's or layout's, e.g. a code slot's or a screen's, or nothing for one with
  // neither, e.g. a built-in
  "Index.Mirror.body": ({ input, context: { packages, paths } }) => {
    const found = bodyOf(slotOf(input.slots.of, "body"), packages, paths)
    if (!found) return undefined
    const { pkg, inner, line } = found
    const lines = pkg.text.slice(inner.start, inner.end).split("\n")
    // the lines inside the braces, the first and last blank ones left out
    if (lines[0]!.trim() === "") lines.shift()
    if (lines.length && lines.at(-1)!.trim() === "") lines.pop()
    const indent = Math.min(
      ...lines.filter((text) => text.trim()).map((text) => text.length - text.trimStart().length),
    )
    const text = lines.map((text) => text.slice(Number.isFinite(indent) ? indent : 0)).join("\n")
    return { links: [], slots: { text, line: line + 1 } }
  },

  // its package's text with its body replaced, e.g. a code slot's edited lines, indented to sit
  // inside its braces, the rest as it's written
  "Index.Mirror.replaceBody": ({ input, context: { packages, paths } }) => {
    const found = bodyOf(slotOf(input.slots.of, "replaceBody"), packages, paths)
    if (!found) return undefined
    const { pkg, inner, column } = found
    const indent = " ".repeat(column - 1)
    const lines = String(input.slots.text).replace(/\s+$/, "").split("\n")
    const body = lines.map((text) => (text.trim() ? `${indent}  ${text}` : "")).join("\n")
    return `${pkg.text.slice(0, inner.start)}\n${body}\n${indent}${pkg.text.slice(inner.end)}`
  },

  // its package's text with its node's text replaced, e.g. to commit an edit of one slot
  "Index.Mirror.replace": ({ input, context: { packages, paths } }) => {
    const slot = slotOf(input.slots.of, "replace")
    const pkg = packages.get(paths.get(slot)?.split(".")[0] ?? "")
    if (!pkg || !slot.span) return undefined
    const { start, end } = slot.span
    return (
      pkg.text.slice(0, start) + String(input.slots.text) + pkg.text.slice(end)
    )
  },

  // e.g. remind_to="+18085550100" on Todo.Todo: its package's text, one property of its node set,
  // or taken off for no value, the rest as it's written, comments and spacing too
  "Index.Mirror.set": ({ input, context: { packages, paths } }) => {
    const slot = slotOf(input.slots.of, "set")
    const pkg = packages.get(paths.get(slot)?.split(".")[0] ?? "")
    if (!pkg || !slot.span) return undefined
    const { start, end } = slot.span
    const document = parseKdlText(pkg.text.slice(start, end))
    const node = document.nodes[0]
    if (!node) return undefined
    const name = String(input.slots.name)
    const { value, links } = input.slots
    // given links: the value made a slot of its own linking them, e.g. theme Browser.Theme
    if (typeof links === "object") {
      node.deleteProperty(name)
      const set = pkg.text.slice(0, start) + formatKdl(document)
      const linked = Object.values(links.slots).map(String)
      const added = [name, ...linked].map((part) => kdlName(part)).join(" ")
      return insertNode(set + pkg.text.slice(end), start, set.length, added)
    }
    // a comment, the // lines above its node
    if (name === "comment") {
      const plain = pkg.text.slice(0, start) + formatKdl(document) + pkg.text.slice(end)
      const text = typeof value === "object" ? String(value.value ?? "") : String(value ?? "")
      return commented(plain, start, slot.span.doc, text)
    }
    if (value === undefined) node.deleteProperty(name)
    else
      node.setProperty(
        name,
        typeof value === "object" ? String(value.value ?? "") : value,
      )
    return pkg.text.slice(0, start) + formatKdl(document) + pkg.text.slice(end)
  },

  // e.g. a new slot in Todo.Todo: its package's text with a node added in its block, on a line of
  // its own before its closing brace, indented as its block's are, or in a block given it
  "Index.Mirror.insert": ({ input, context: { packages, paths } }) => {
    const { pkg, start, end } = spanOf(
      packages,
      paths,
      input.slots.in,
      "insert",
    )
    return insertNode(pkg.text, start, end, String(input.slots.text))
  },

  // e.g. Todo.Todo.title: its package's text without its node, and its line if it's alone there
  "Index.Mirror.remove": ({ input, context: { packages, paths } }) => {
    const { pkg, start: nodeStart, end, doc } = spanOf(
      packages,
      paths,
      input.slots.of,
      "remove",
    )
    // its comment above it too
    const start = doc ?? nodeStart
    const text = pkg.text
    const lineStart = lineStartOf(text, start)
    const alone = !text.slice(lineStart, start).trim()
    let from = alone ? lineStart : start
    const to = alone && text[end] === "\n" ? end + 1 : end
    // the blank line it was set apart by, too, when another follows it or nothing does
    const blankBefore = alone && text.slice(0, from).endsWith("\n\n")
    const blankAfter = to >= text.length || text[to] === "\n"
    if (blankBefore && blankAfter) from -= 1
    return text.slice(0, from) + text.slice(to)
  },

  // e.g. Todo.Todo.title to heading: its package's text with its node's name changed
  "Index.Mirror.rename": ({ input, context: { packages, paths } }) => {
    const { pkg, start, end } = spanOf(
      packages,
      paths,
      input.slots.of,
      "rename",
    )
    const document = parseKdlText(pkg.text.slice(start, end))
    const node = document.nodes[0]!
    // or one of its properties, e.g. a value, at its node's end
    const property = input.slots.property
    if (property !== undefined) {
      const value = node.getProperty(String(property))
      node.deleteProperty(String(property))
      node.setProperty(String(input.slots.name), value ?? "")
    } else node.setName(String(input.slots.name))
    return pkg.text.slice(0, start) + formatKdl(document) + pkg.text.slice(end)
  },

  // e.g. Todo.Todo's links: its package's text with its node's values, its links, these
  "Index.Mirror.relink": ({ input, context: { packages, paths } }) => {
    const { pkg, start, end } = spanOf(
      packages,
      paths,
      input.slots.of,
      "relink",
    )
    const document = parseKdlText(pkg.text.slice(start, end))
    const node = document.nodes[0]!
    while (node.getArgumentEntries().length) node.removeArgument(0)
    // the links first, right after its name, then its properties as they were
    const kept = [...node.entries]
    node.entries.length = 0
    const links = input.slots.links
    if (typeof links === "object") {
      for (let link of itemsOf(links)) node.addArgument(String(link))
    }
    node.entries.push(...kept)
    return pkg.text.slice(0, start) + formatKdl(document) + pkg.text.slice(end)
  },

  // e.g. a new ref: a package's text with a node at its end, after a blank line
  "Index.Program.append": ({ input, context: { packages } }) => {
    const pkg = [...packages.values()].find(
      (each) => each.name === String(input.slots.package),
    )
    if (!pkg) {
      throw new Error("Errors.PackageNotFound", {
        cause: { package: String(input.slots.package) },
      })
    }
    return `${pkg.text.trimEnd()}\n\n${String(input.slots.text)}\n`
  },

  // its own slots, each with its name, path, links and the value it holds, if any, for the browser
  "Index.Mirror.outline": ({ input, context: { paths } }) => {
    const slot = slotOf(input.slots.of, "outline")
    const path = paths.get(slot) ?? ""
    return listOf(
      Object.entries(slot.slots).map(([name, value]) => {
        const held = typeof value !== "object" || value.value !== undefined
        const row: Record<string, Value> = { name, path: `${path}.${name}` }
        if (typeof value === "object" && value.links.length) {
          row.links = listOf(value.links)
        }
        if (held)
          row.value =
            typeof value === "object" ? String(value.value) : String(value)
        return { links: [], slots: row }
      }),
    )
  },

  // e.g. for the browser's columns: its slots, its own first, then each link's, depth-first,
  // each once, the first of a name winning, as lookup finds them, then ordered by kind
  "Index.Mirror.entries": ({ input, context: { packages, paths } }) => {
    const of = slotOf(input.slots.of, "entries")
    // e.g. code, linking Index.Code; event, linking an event type; view, linking UI.View, or a
    // (ui) fragment; menu, linking Desktop.MenuView; source for (code); value, holding one; or slot
    const kindOf = (value: Value): string => {
      if (typeof value !== "object" || value.value !== undefined) return "value"
      if (leadsTo(packages, value, "UI.View")) return "view"
      if (leadsTo(packages, value, "Desktop.MenuView")) return "menu"
      const dialect = value.dialect?.annotation
      if (dialect) return { ui: "view", menu: "menu" }[dialect] ?? "source"
      if (leadsTo(packages, value, "Events.Event")) return "event"
      if (leadsTo(packages, value, "Index.Code")) return "code"
      return "slot"
    }

    const rows: Slot[] = []
    const added = new Set<string>()
    const seen = new Set<Slot>()
    const walk = (current: Slot, via?: string) => {
      if (seen.has(current)) return
      seen.add(current)
      for (let [name, value] of Object.entries(current.slots)) {
        if (added.has(name)) continue
        added.add(name)
        const kind = kindOf(value)
        const row: Record<string, Value> = {
          name,
          kind,
          path: `${paths.get(current) ?? ""}.${name}`,
        }
        if (current !== of) {
          row.from = paths.get(current) ?? ""
          if (via) row.via = via
        }
        if (kind === "value") {
          row.value =
            typeof value === "object" ? String(value.value) : String(value)
          if (typeof value === "object") row.type = value.links[0] ?? ""
        } else if (typeof value === "object") {
          row.links = listOf(value.links)
          row.count = Object.keys(value.slots).length
          // e.g. Code for Index.Code, or Table.exec for Sql.Table.exec
          const [first] = value.links
          if (first) row.detail = first.split(".").slice(1).join(".") || first
        }
        rows.push({ links: [], slots: row })
      }
      for (let link of current.links) {
        const target = resolve(packages, link)
        if (typeof target === "object") walk(target, via ?? link)
      }
    }
    walk(of)

    // by kind, as v2's columns: values, then text in a dialect, slots, events, screens and
    // menus, then code, each kind its own first
    const order = ["value", "source", "slot", "event", "view", "menu", "code"]
    const rank = (row: Slot) => order.indexOf(String(row.slots.kind))
    return listOf(rows.sort((a, b) => rank(a) - rank(b)))
  },

  // e.g. code for a (code) source
  "Index.Mirror.dialect": ({ input }) =>
    typeof input.slots.of === "object"
      ? input.slots.of.dialect?.annotation
      : undefined,

  "Index.Ref.is": ({ self, input }) => same(self, input.slots.other),
  "Index.Ref.isNot": ({ self, input }) => !same(self, input.slots.other),
  "Index.Nothing.is": ({ input }) => input.slots.other === undefined,
  "Index.Nothing.isNot": ({ input }) => input.slots.other !== undefined,

  // whether it's a value, or nothing, e.g. row.from.exists
  "Index.Ref.exists": () => true,
  "Index.Ref.isNothing": () => false,
  "Index.Nothing.exists": () => false,
  "Index.Nothing.isNothing": () => true,

  // e.g. kind in: "code" "view" tells whether it's one of the values, as is compares them, or a
  // list's items
  "Index.Ref.in": ({ self, input }) => {
    const values = input.slots.values
    const items =
      typeof values === "object" && values.links.includes("Index.List")
        ? Object.values(values.slots)
        : [values]
    return items.some((item) => same(self, item))
  },

  // e.g. count + 1, or n % 2 for its remainder, and n over 2 for division, since KDL
  // takes / for a comment
  "Index.Number.+": ({ self, input }) => Number(self) + Number(input.slots.n),
  "Index.Number.-": ({ self, input }) => Number(self) - Number(input.slots.n),
  "Index.Number.*": ({ self, input }) => Number(self) * Number(input.slots.n),
  "Index.Number.over": ({ self, input }) => {
    if (Number(input.slots.n) === 0) throw new Error("Errors.DivisionByZero")
    return Number(self) / Number(input.slots.n)
  },
  "Index.Number.%": ({ self, input }) => {
    if (Number(input.slots.n) === 0) throw new Error("Errors.DivisionByZero")
    return Number(self) % Number(input.slots.n)
  },
  "Index.Number.<": ({ self, input }) => Number(self) < Number(input.slots.n),
  "Index.Number.>": ({ self, input }) => Number(self) > Number(input.slots.n),
  "Index.Number.atMost": ({ self, input }) => Number(self) <= Number(input.slots.n),
  "Index.Number.atLeast": ({ self, input }) => Number(self) >= Number(input.slots.n),

  // e.g. problems add: problem: the list, the item at its end, unless it's nothing
  "Index.List.add": ({ self, input }) => {
    const list = slotOf(self, "add")
    const { item } = input.slots
    if (item !== undefined) list.slots[String(itemsOf(list).length + 1)] = item
    return list
  },

  // every ref in every package, in order, or in one, e.g. package=Todo
  "Index.Program.refs": ({ input, context: { packages } }) => {
    const only = input.slots.package
    return listOf(
      [...packages.values()]
        .filter((pkg) => only === undefined || pkg.name === only)
        .flatMap((pkg) => Object.values(pkg.refs)),
    )
  },

  // e.g. Todo's text, as the program loaded it, which its refs' and slots' lines count in. A
  // built-in, since it's the kernel's own copy, not the store's, which may have moved on
  "Index.Program.text": ({ input, context: { packages } }) =>
    packages.get(String(input.slots.package ?? ""))?.text,

  // every package: its name and module, e.g. Todo and example/todo.kdl
  "Index.Program.packages": ({ context: { packages } }) =>
    listOf(
      [...packages.values()].map((pkg) => ({
        links: [],
        slots: {
          name: pkg.name,
          module: pkg.module,
          ...(pkg.comment === undefined ? {} : { comment: pkg.comment }),
        },
      })),
    ),

  // e.g. package=Todo name=comment value="…": its package's text with one property of its
  // package node set, or taken off for no value, the rest as it's written
  "Index.Program.setHeader": ({ input, context: { packages } }) => {
    const pkg = packages.get(String(input.slots.package))
    if (!pkg) return undefined
    const header = parseKdlText(pkg.text, { storeLocations: true }).nodes[0]
    const at = header && getLocation(header)
    if (!header || !at) return undefined
    const name = String(input.slots.name)
    const { value } = input.slots
    // only the node formatted, not the comment above it, which it's read with
    const doc = docOf(header)
    header.leading = undefined
    // its comment, the // lines above it
    if (name === "comment") {
      const plain =
        pkg.text.slice(0, at.start.offset) +
        formatKdl(header).replace(/\n$/, "") +
        pkg.text.slice(at.end.offset)
      const text = typeof value === "object" ? String(value.value ?? "") : String(value ?? "")
      return commented(plain, at.start.offset, doc ? at.start.offset - doc.length : undefined, text)
    }
    if (value === undefined) header.deleteProperty(name)
    else
      header.setProperty(
        name,
        typeof value === "object" ? String(value.value ?? "") : value,
      )
    return (
      pkg.text.slice(0, at.start.offset) +
      // as it's written, without the line ending a node formats with
      formatKdl(header).replace(/\n$/, "") +
      pkg.text.slice(at.end.offset)
    )
  },

  // a path's ref or slot, or nothing
  "Index.Program.resolve": ({ input, context: { packages } }) => {
    const found = resolve(packages, String(input.slots.path))
    return typeof found === "object" ? found : undefined
  },

  // e.g. Todo.Todo.evt_scheduled for Scheduled.Scheduled
  "Index.Program.slotsLeadingTo": ({ input, context: { packages } }) => {
    const path = String(input.slots.path)
    return listOf(
      [...packages.values()].flatMap((pkg) =>
        Object.values(pkg.refs).flatMap((ref) =>
          Object.values(ref.slots).filter(
            (slot): slot is Slot =>
              typeof slot === "object" &&
              slot.value === undefined &&
              leadsTo(packages, slot, path),
          ),
        ),
      ),
    )
  },

  // e.g. items at 2: an item by its place, from 1, or nothing
  "Index.List.at": ({ self, input }) => {
    const items = itemsOf(slotOf(self, "at"))
    return items[Number(input.slots.index) - 1]
  },

  // e.g. "1.2" for the list 1 and 2 joined with separator="."
  "Index.List.join": ({ self, input }) =>
    itemsOf(slotOf(self, "join"))
      .map((item) =>
        typeof item === "object" ? String(item.value ?? "") : String(item),
      )
      .join(String(input.slots.separator ?? "")),

  // e.g. sha256:9f2c…, of its text as a KDL string holds it: without the newlines it ends
  // with, and a line of only spaces empty
  "Index.String.sha256": ({ self }) =>
    `sha256:${sha256(kdlText(String(self)))}`,

  // e.g. from=0 to=7 kind=node for package: each KDL token, for highlighting code alike everywhere
  "Index.String.kdlTokens": ({ self }) =>
    fromData(kdlTokens(String(self)) as unknown as Data),

  // e.g. #"""…"""#: its text as a KDL raw string over lines, each indented, with enough #s
  // that its text can't end it
  "Index.String.kdlBlock": ({ self, input }) => {
    const indent = String(input.slots.indent ?? "")
    const body = kdlText(String(self))
    let hashes = "#"
    while (body.includes(`"""${hashes}`)) hashes += "#"
    const lines = body.split("\n").map((line) => (line ? indent + line : ""))
    return `${hashes}"""\n${lines.join("\n")}\n${indent}"""${hashes}`
  },

  // a KDL document's nodes, as Kdl.Nodes
  "Index.String.parseKdl": ({ self, context: { types = {} } }) =>
    listOf(
      parseKdlText(String(self), { storeLocations: true }).nodes.map((node) =>
        nodeValue(node, types),
      ),
    ),

  // strings: e.g. "$draft" startsWith: "$"
  "Index.String.startsWith": ({ self, input }) =>
    String(self).startsWith(String(input.slots.prefix)),

  "Index.String.endsWith": ({ self, input }) =>
    String(self).endsWith(String(input.slots.suffix)),

  // e.g. "draft" for "$draft" after: "$", or itself if it doesn't start with it
  "Index.String.after": ({ self, input }) => {
    const text = String(self)
    const prefix = String(input.slots.prefix)
    return text.startsWith(prefix) ? text.slice(prefix.length) : text
  },

  // e.g. "a%20b%26c" for "a b&c", as a query or form value
  "Index.String.urlEncoded": ({ self }) => encodeURIComponent(String(self)),

  // e.g. "YTpi" for "a:b", of its UTF-8 bytes. By hand, since JavaScriptCore has no btoa
  "Index.String.base64": ({ self }) => {
    const bytes = unescape(encodeURIComponent(String(self)))
    const digits =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
    let text = ""
    for (let i = 0; i < bytes.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((j) => bytes.charCodeAt(i + j))
      const n = (a! << 16) | ((b || 0) << 8) | (c || 0)
      text += digits[(n >> 18) & 63]! + digits[(n >> 12) & 63]!
      text += i + 1 < bytes.length ? digits[(n >> 6) & 63] : "="
      text += i + 2 < bytes.length ? digits[n & 63] : "="
    }
    return text
  },

  // e.g. ["1", "2"] for "1.2" split: "."
  "Index.String.split": ({ self, input }) =>
    listOf(String(self).split(String(input.slots.separator))),

  // e.g. "let toast" for "    let toast ", without the spaces either side, e.g. a found line's
  // indent
  "Index.String.trimmed": ({ self }) => String(self).trim(),

  // e.g. true for "self save" hasWord: "save", false for "saved": the text with no letter,
  // digit, _ or - either side, so a name isn't found inside a longer one. A built-in, since the
  // code dialect has no way to look at the characters beside a match
  "Index.String.hasWord": ({ self, input }) => {
    const text = String(self)
    const word = String(input.slots.word ?? "")
    if (!word) return false
    const part = /[\p{L}\p{N}_-]/u
    for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
      const before = text[at - 1]
      const after = text[at + word.length]
      if ((!before || !part.test(before)) && (!after || !part.test(after))) return true
    }
    return false
  },

  // e.g. 2 for "2", or nothing if it isn't a number
  "Index.String.toNumber": ({ self }) => {
    const number = Number(self)
    return String(self).trim() === "" || Number.isNaN(number)
      ? undefined
      : number
  },

  // e.g. "{todos.length} left" fill names: names reads each {path} from names, as text
  "Index.String.fill": ({ self, input, context }) =>
    String(self).replace(/\{([\w.]+)\}/g, (_, path: string) => {
      const read = builtins["Index.Mirror.read"]!({
        self: undefined,
        input: { links: [], slots: { path, names: input.slots.names! } },
        context,
      }) as Value | undefined
      if (typeof read !== "object")
        return read === undefined ? "" : String(read)
      return String(read.value ?? context.paths.get(read) ?? "")
    }),

  // e.g. the first row of rows, or nothing for none
  // e.g. input.hidden has: row.via tells whether one of its items is the item, as is compares them,
  // or for a string, whether it holds the text
  "Index.Series.has": ({ self, input }) => {
    if (typeof self === "string") return self.includes(String(input.slots.item ?? ""))
    return Object.values(slotOf(self, "has").slots).some((item) => same(item, input.slots.item))
  },

  // whether it has no items, e.g. "" or an empty list
  "Index.Series.isEmpty": ({ self }) =>
    typeof self === "string" ? self.length === 0 : !Object.keys(slotOf(self, "isEmpty").slots).length,

  // its items in the other order, e.g. a folder's files, newest first
  "Index.Series.reversed": ({ self }) => {
    if (typeof self === "string") return [...self].reverse().join("")
    const items = slotOf(self, "reversed").slots
    return listOf(
      Object.keys(items)
        .sort((a, b) => Number(b) - Number(a))
        .map((key) => items[key]!),
    )
  },

  // e.g. lines sum: "total" adds up its items' slot by that name, or the items themselves
  // without one
  "Index.List.sum": ({ self, input }) => {
    const name = input.slots.slot
    return Object.values(slotOf(self, "sum").slots).reduce<number>((total, item) => {
      const value =
        name === undefined ? item : typeof item === "object" ? item.slots[String(name)] : undefined
      return total + Number(value ?? 0)
    }, 0)
  },

  "Index.Series.first": ({ self }) => {
    if (typeof self === "string") return [...self][0]
    const items = slotOf(self, "first").slots
    const [key] = Object.keys(items).sort((a, b) => Number(a) - Number(b))
    return key === undefined ? undefined : items[key]
  },

  // e.g. 2 for a list of two todos, or 3 for "hey"
  "Index.Series.length": ({ self }) =>
    typeof self === "string"
      ? [...self].length
      : Object.keys(slotOf(self, "length").slots).length,

  // e.g. due isAfter: input.since. Every time is after nothing
  "Index.Time.isAfter": ({ self, input }) => {
    const { time } = input.slots
    if (time === undefined) return true
    return millisecondsOf(self) > millisecondsOf(time)
  },

  // e.g. Nov 16, 09:00:02, in this machine's time zone, by hand, since Node's and
  // JavaScriptCore's toLocaleString differ
  // e.g. Index.Time now: the time it is, sent to the type, e.g. for a record's placed
  "Index.Time.now": ({ context }) =>
    typed("Index.Time", new Date().toISOString(), context.types),

  "Index.Time.local": ({ self }) => {
    const time = new Date(millisecondsOf(self))
    const month = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")
    const clock = [time.getHours(), time.getMinutes(), time.getSeconds()]
      .map((part) => String(part).padStart(2, "0"))
      .join(":")
    return `${month[time.getMonth()]} ${time.getDate()}, ${clock}`
  },

  "Index.Time.isBefore": ({ self, input }) =>
    millisecondsOf(self) < millisecondsOf(input.slots.time),

  // e.g. due + (duration)"PT1H": an hour after
  "Index.Time.+": ({ self, input, context }) => {
    const by = input.slots.by
    const duration = typeof by === "object" ? by.value : by
    const time = new Date(millisecondsOf(self) + durationOf(String(duration)))
    return typed("Index.Time", time.toISOString(), context.types)
  },
}
