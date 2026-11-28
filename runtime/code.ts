import { getLocation } from "@bgotink/kdl"
import type { Node, Primitive } from "@bgotink/kdl"

import { builtins, typeName, typed, typesHeld, valueType } from "./builtins.ts"
import type { Builtin } from "./builtins.ts"
import { parseNodes } from "./parse.ts"
import { field, leadsTo, lookup, resolve } from "./lookup.ts"
import type { Packages } from "./lookup.ts"
import { inline } from "./read.ts"
import type { Slot, Value } from "./read.ts"

/** Plain data, as host functions take and answer it, e.g. { id: 1, title: "Call Ana" }. */
export type Data =
  | string
  | number
  | boolean
  | null
  | undefined
  | Data[]
  | { [key: string]: Data }

/**
 * What the host provides: a function for each code slot with no source of its
 * own, by the path where it's declared, e.g. Sql.DurableTable.find. It gets
 * the path of the ref it's called on as self, e.g. Todo.Todo, and its input.
 */
export type Host = Record<
  string,
  (call: { self: string; input: Data }) => Data | Promise<Data>
>

/** A call to a host function: its code, the ref it was called on, its input, and its answer or error. Run.HostCall in the index. */
export type HostCall = {
  code: string
  self: string
  input: Data
  answer?: Data
  error?: { message: string; cause?: Data }
}

/** A line run, for a trace: its step, how deep it ran, where, the line with its input filled in, and its answer or error. Run.Step in the index. */
export type Sent = {
  step: number
  depth: number
  code: string
  line?: number
  text: string
  answer?: Value
  error?: string
}

/** A frame in a stacktrace, innermost first: its code and its place, e.g. example/todo.kdl:91, or host. Run.At in the index. */
export type At = {
  code: string
  at: string
  // its line in the slot's body, as the browser numbers it, e.g. 18
  line?: number
}

/** An error with the stacktrace of where it happened. */
export type Failure = Error & { stacktrace: At[] }

/**
 * What the code dialect runs with: the loaded packages, each ref and slot's
 * path, and the host, plus what to record or replay.
 */
export type Context = {
  packages: Packages
  paths: Map<Slot, string>
  host: Host
  // every host call, as it's made, e.g. for a failure file's replay
  recorded?: HostCall[]
  // answers to give in place of the host's, in order, e.g. a failure file's replay
  replay?: HostCall[]
  // every line run, in order, e.g. for bs replay to print
  trace?: Sent[]
  // called before each line runs, e.g. to stop at a step
  // skip to leave the line unrun, e.g. one a replay's debugger skips past by hand
  onStep?: (step: number, stack: Frame[]) => void | "skip"
  // a run inside another, e.g. an event dispatched from code, shares its step count, and traces deeper
  counter?: { step: number }
  depth?: number
  // each type's path by its value annotation, e.g. date-time: Index.Time
  types?: Record<string, string>
  // built-ins bound to one program, e.g. Run.Failure replay, which needs it and its files
  builtins?: Record<string, Builtin>
}

/**
 * A run's place in one code slot, or in a block inside it: the lines it runs, the next one,
 * its variables, and the last line's answer. Run.Frame in the index.
 */
export type Frame = {
  // the code slot it runs, e.g. Todo.Todo.toggle, or command for a command
  code: string
  // a block, e.g. then:'s, shares its code slot's variables, and return leaves it too
  block: boolean
  lines: Node[]
  line: number
  // where the line it's running starts, since a line takes the keyword lines below it too
  at?: number
  self?: Value
  variables: Record<string, Value | undefined>
  last?: Value
  // a screen's handler: its state's names, which state reads as one record and sets
  state?: string[]
  // the line it's running, waiting for a message's answer or a block's
  running?: Generator<Request, Done, Resume>
  // the trace entry of the line it's running
  traced?: number
  // a for:'s, collect:'s or select:'s block, which next and break leave, and whether they did
  loop?: boolean
  skipped?: boolean
  broken?: boolean
  // a try:'s block, which an error leaves for its catch:
  catching?: boolean
}

// what a line asks of the run: a message sent, or a block run in its frame's variables
type Request =
  | {
      send: {
        receiver: Value | undefined
        selector: string
        input: Slot
        block: Node[]
        positional?: { value: Value | undefined }
      }
    }
  | { block: Node[]; loop?: boolean; catching?: boolean }

// what the run answers a line with: a message's or block's answer, whether next or break left
// a loop's block, or the error a try:'s block failed with
type Resume = {
  answer?: Value
  skipped?: boolean
  broken?: boolean
  error?: Value
}

// a line's answer, and whether it leaves: return its code slot, next or break its loop's block
type Done = { value?: Value; leave?: "return" | "next" | "break" }

type Run<T> = Generator<Request, T, Resume>

// a word of a line, by how it's written: a value, a bare one a name or a message by where it
// is, a keyword, e.g. at:, an operator, a setter's name, e.g. done in done=#true, a block, or
// the ; of a cascade
type Word =
  | { kind: "value"; value: Primitive; tag?: string; bare: boolean }
  | { kind: "keyword"; name: string }
  | { kind: "op"; name: string }
  | { kind: "setter"; name: string }
  | { kind: "block"; nodes: Node[] }
  | { kind: "cascade" }

// the messages between values, e.g. count + 1 or kind is "code"
const operators = new Set(["+", "-", "*", "%", "<", ">", "is", "isNot", "over"])

// the messages to the code, each its inputs, those that name a variable, not read one, e.g. part
// in for: part in: parts, and whether a block after its last value is its own
const control: Record<string, { inputs: string[]; names: string[] }> = {
  if: { inputs: ["if", "then", "else"], names: [] },
  not: { inputs: ["not"], names: [] },
  unless: { inputs: ["unless", "then", "else"], names: [] },
  for: { inputs: ["for", "at", "in", "do"], names: ["for", "at"] },
  collect: { inputs: ["collect", "at", "in", "do"], names: ["collect", "at"] },
  select: { inputs: ["select", "at", "in", "do"], names: ["select", "at"] },
  try: { inputs: ["try", "catch"], names: ["catch"] },
}

// a value as a word: quoted, or not a string, it's itself; bare, a name, a keyword or an operator
const wordOf = (
  value: Primitive,
  representation: string | undefined,
  tag: string | null,
): Word => {
  const quoted = representation !== undefined && /^[#"]/.test(representation)
  if (typeof value !== "string" || quoted || tag)
    return { kind: "value", value, tag: tag ?? undefined, bare: false }
  if (value.length > 1 && value.endsWith(":"))
    return { kind: "keyword", name: value.slice(0, -1) }
  if (operators.has(value)) return { kind: "op", name: value }
  return { kind: "value", value, bare: true }
}

// a node's name as a word, e.g. self, if:, or "ref" in a list's block
const nameWord = (node: Node) =>
  wordOf(node.getName(), node.name.representation, node.getTag())

// a node's values and properties as words, in order, and its children as a block
const wordsOf = (node: Node): Word[] => {
  const words: Word[] = []
  for (let entry of node.entries) {
    const word = wordOf(
      entry.getValue(),
      entry.value.representation,
      entry.getTag(),
    )
    if (entry.isProperty()) {
      words.push({ kind: "setter", name: entry.getName() ?? "" })
      // a setter's value is a value, its first word, even one that looks like a keyword
      words.push(
        word.kind === "value"
          ? word
          : { kind: "value", value: entry.getValue(), bare: true },
      )
    } else words.push(word)
  }
  if (node.children) words.push({ kind: "block", nodes: node.children.nodes })
  return words
}

// a node that goes on with the line above it: a keyword the code doesn't answer, e.g. else: or
// to:, a cascade's next message after a ;
const continues = (node: Node) => {
  const name = node.getName()
  return (
    name.length > 1 &&
    name.endsWith(":") &&
    !/^[#"]/.test(node.name.representation ?? "") &&
    !(name.slice(0, -1) in control)
  )
}

// the lines below a line that go on with it, as words, and where the next line starts
const gather = (lines: Node[], at: number) => {
  const words: Word[] = []
  let next = at + 1
  while (lines[next] && continues(lines[next]!)) {
    if (lines[next - 1]!.trailing?.includes(";")) words.push({ kind: "cascade" })
    words.push(nameWord(lines[next]!), ...wordsOf(lines[next]!))
    next++
  }
  return { words, next }
}

// a line, as its kind and words: let, a let block, return, next, break, or a message's words
type Line =
  | { kind: "let"; name: string; words: Word[] }
  | { kind: "letBlock"; nodes: Node[] }
  | { kind: "return"; words: Word[] }
  | { kind: "next" }
  | { kind: "break" }
  | { kind: "expression"; words: Word[] }

const lineOf = (lines: Node[], at: number): { line: Line; next: number } => {
  const node = lines[at]!
  const name = node.getName()
  const bare = !/^[#"]/.test(node.name.representation ?? "")
  const { words: below, next } = gather(lines, at)

  if (bare && name === "let") {
    // let { … }: a variable a line, e.g. tree self tree
    if (!node.entries.length && node.children) {
      return { line: { kind: "letBlock", nodes: node.children.nodes }, next }
    }
    // let todo = …, KDL's property named todo, or let opens #true
    const [first, ...rest] = node.entries
    if (first?.isProperty()) {
      // its value's first word as any word, e.g. collect: in let rows = collect: row in: …
      const words = [
        wordOf(first.getValue(), first.value.representation, first.getTag()),
        ...wordsOf(node).slice(2),
      ]
      return {
        line: { kind: "let", name: first.getName() ?? "", words: [...words, ...below] },
        next,
      }
    }
    if (first && typeof first.getValue() === "string") {
      const words = wordsOf(node).slice(1)
      return {
        line: { kind: "let", name: String(first.getValue()), words: [...words, ...below] },
        next,
      }
    }
    throw new Error("Errors.LetNameMissing")
  }
  if (bare && name === "return") {
    return { line: { kind: "return", words: [...wordsOf(node), ...below] }, next }
  }
  if (bare && (name === "next" || name === "break") && !node.entries.length) {
    return { line: { kind: name }, next }
  }
  return {
    line: { kind: "expression", words: [nameWord(node), ...wordsOf(node), ...below] },
    next,
  }
}

/** A line as it's written, for a trace or a frame's next line, e.g. let todo = self find id: 1. */
export const textOf = (node: Node) =>
  [
    node.getName(),
    ...node.entries.map(
      (entry) =>
        `${entry.isProperty() ? `${entry.getName()}${entry.equals ?? "="}` : ""}${entry.value.representation ?? String(entry.getValue())}`,
    ),
  ].join(" ")


// values as a list, numbered from 1
const listOf = (items: (Value | undefined)[]): Slot => ({
  links: ["Index.List"],
  slots: Object.fromEntries(
    items.flatMap((item, index) =>
      item === undefined ? [] : [[String(index + 1), item]],
    ),
  ),
})

/** Plain data as values, e.g. from the host: an object a record linking the ref it came from, if given, and an array a list. */
export const fromData = (data: Data, link?: string): Value | undefined => {
  if (data === null || data === undefined) return undefined
  if (Array.isArray(data)) {
    const items = data.map((item, index) => [
      String(index + 1),
      fromData(item, link),
    ])
    return {
      links: ["Index.List"],
      slots: Object.fromEntries(items.filter(([, item]) => item !== undefined)),
    }
  }
  if (typeof data === "object") {
    const slots = Object.entries(data).map(([key, item]) => [
      key,
      fromData(item),
    ])
    return {
      links: link ? [link] : [],
      slots: Object.fromEntries(slots.filter(([, item]) => item !== undefined)),
    }
  }
  return data
}

/** Values as plain data, e.g. for the host or a response: a typed value its text, a list an array, and any other slot an object of its slots. */
export const toData = (value: Value | undefined): Data => {
  if (typeof value !== "object") return value
  if (value.value !== undefined) return value.value
  if (value.links.includes("Index.List"))
    return Object.values(value.slots).map(toData)
  return Object.fromEntries(
    Object.entries(value.slots).map(([key, item]) => [key, toData(item)]),
  )
}

/**
 * Runs lines of the code dialect, e.g. a command, an event's dispatch, or a
 * parse's do, with a self and names. Answers the last line's answer, or what a
 * return answers. A line is Smalltalk's message syntax over KDL's words. The
 * code slots it calls push frames, never JavaScript's call stack. Each line
 * runs as a generator. It asks the run for each message's answer and each
 * block's, and waits in its frame while a frame above it runs.
 */
export const evaluate = async (
  context: Context,
  start: {
    lines: Node[]
    self?: Value
    variables?: Record<string, Value | undefined>
    // the code slot the lines are, for traces, e.g. Outline.Outline.parts, or command
    code?: string
    // a screen's handler's state names, e.g. path and back, read and set as one by state
    state?: string[]
  },
): Promise<Value | undefined> => {
  const { packages, paths, host, trace } = context
  const stack: Frame[] = [
    {
      code: start.code ?? "command",
      block: false,
      lines: start.lines,
      line: 0,
      self: start.self,
      variables: start.variables ?? {},
      state: start.state,
    },
  ]
  const counter = context.counter ?? { step: 0 }
  const base = context.depth ?? 0

  // a ref by its path, or a short name: in the code's own package, then in Index, e.g. List
  const refOf = (frame: Frame, name: string) => {
    const own = frame.code.split(".")[0]
    return (
      resolve(packages, name) ??
      (own ? resolve(packages, `${own}.${name}`) : undefined) ??
      resolve(packages, `Index.${name}`)
    )
  }

  // a handler's state as one record: each of its names as it is now, e.g. path and back
  const stateOf = (frame: Frame): Slot => ({
    links: [],
    slots: Object.fromEntries(
      frame.state!.flatMap((name) =>
        frame.variables[name] === undefined
          ? []
          : [[name, frame.variables[name]!]],
      ),
    ) as Slot["slots"],
  })

  const isState = (frame: Frame) =>
    frame.state !== undefined && !("state" in frame.variables)

  // a name's value, as a string fills it in: a variable, self or state, a path through it, its
  // slots only, or a ref
  const get = (frame: Frame, name: string): Value | undefined => {
    const [first = "", ...steps] = name.split(".")
    let current: Value | undefined
    if (first === "self") current = frame.self
    else if (first === "state" && isState(frame)) current = stateOf(frame)
    else if (first in frame.variables) current = frame.variables[first]
    else if (/^[A-Z]/.test(first)) return refOf(frame, name)
    else return undefined

    for (let step of steps) {
      if (typeof current !== "object") return undefined
      current = field(packages, paths, current, step)
    }
    return current
  }

  // let keeps an answer, and a handler's let state = … each of the state's names it has, e.g.
  // let state = self go: state to: path, the rest of its names as they were
  const keep = (frame: Frame, variable: string, answer: Value | undefined) => {
    if (variable === "state" && isState(frame)) {
      if (typeof answer !== "object") {
        throw new Error("Errors.StateNotRecord", {
          cause: { answer: toData(answer) },
        })
      }
      for (let name of frame.state!) {
        if (name in answer.slots) frame.variables[name] = answer.slots[name]
      }
      return
    }
    frame.variables[variable] = answer
  }

  // a record's slot set, e.g. let order.created_at = Time new: order.placed. The name gets a copy
  // of its record with the slot changed, each record on the path copied too, so what else holds
  // the record, e.g. the list it came from, stays as it was. A slot the record's ref declares
  // with a type checks the value is one, by the type's accepts, the index's, so a mismatch fails
  // as Errors.TypeMismatch, whose fixes convert it or widen the slot. Nothing, #null, clears it
  function* setSlot(frame: Frame, variable: string, answer: Value | undefined): Run<void> {
    const [name = "", ...path] = variable.split(".")
    const last = path.pop()!
    const copy = (held: Value | undefined, at: string): Slot => {
      if (typeof held !== "object" || held.value !== undefined) {
        throw new Error("Errors.NotRecord", { cause: { name: at, answer: toData(held) } })
      }
      return { ...held, slots: { ...held.slots } }
    }
    const top = copy(frame.variables[name], name)
    let record = top
    let at = name
    for (let step of path) {
      at = `${at}.${step}`
      const inner = copy(record.slots[step], at)
      record.slots[step] = inner
      record = inner
    }

    if (answer === undefined) delete record.slots[last]
    else {
      const owner = record.links[0] ? resolve(context.packages, record.links[0]) : undefined
      const declared = typeof owner === "object" ? lookup(context.packages, owner, last) : undefined
      if (typeof declared === "object" && lookup(context.packages, declared, "accepts") !== undefined) {
        const accepted = yield* ask(declared, "accepts", { links: [], slots: { value: answer } })
        if (accepted !== true) {
          throw new Error("Errors.TypeMismatch", {
            cause: {
              slot: context.paths.get(declared) ?? `${record.links[0]}.${last}`,
              accepts: typeName(context.packages, declared),
              got: valueType(answer),
            },
          })
        }
      }
      record.slots[last] = answer
    }
    keep(frame, name, top)
  }

  // a value written in a line, quoted or not a string: {x} in a string fills x in, and a value
  // with a type annotation is of that type, e.g. (date-time)"2026-11-16T09:00:00Z"
  const valueOf = (
    frame: Frame,
    value: Primitive,
    annotation?: string | null,
  ): Value | undefined => {
    if (value === null) return undefined

    // the type by its annotation, e.g. date-time, or its path, e.g. Index.Time
    if (annotation) {
      const type =
        context.types?.[annotation] ??
        (annotation.includes(".") ? annotation : undefined)
      const check = type ? typesHeld[type] : undefined
      if (!type || !check) {
        throw new Error("Errors.TypeNotFound", { cause: { annotation } })
      }
      // its text filled in first, e.g. (date-time)"{failure.at}"
      const filled = valueOf(frame, value)
      const text = (typeof filled === "object" ? filled.value : filled) ?? ""
      check(text)
      return typed(type, text, context.types)
    }

    if (typeof value !== "string") return value
    return value.replace(/\{([\w.]+)\}/g, (_, name: string) => {
      const filled = get(frame, name)
      if (typeof filled !== "object") return String(filled ?? "")
      return String(filled.value ?? paths.get(filled) ?? "")
    })
  }

  // calls a code slot on self: its (code) source pushes a frame, a slot linking
  // other code calls that with its input bound, and anything else is a host function
  const call = async (
    code: Slot,
    self: Value | undefined,
    input: Slot,
  ): Promise<{ answer?: Value } | { frame: Frame }> => {
    const codePath = paths.get(code) ?? "code"
    // a slot with no source of its own linking other code is that code with its input bound,
    // e.g. open Todo.Todo.findMany { input order_by: due }: findMany with order_by: due, then the caller's
    for (let link of "source" in code.slots ? [] : code.links) {
      const linked = resolve(packages, link)
      if (
        link === "Index.Code" ||
        typeof linked !== "object" ||
        !leadsTo(packages, linked, "Index.Code")
      )
        continue

      const bound = code.slots.input
      const boundSlots = typeof bound === "object" ? bound.slots : {}
      return call(linked, self, {
        links: input.links,
        slots: { ...boundSlots, ...input.slots },
      })
    }

    const source = lookup(packages, code, "source")

    if (typeof source === "object" && source.dialect?.annotation === "code") {
      const lines = source.dialect.node.children?.nodes ?? []
      return {
        frame: {
          code: codePath,
          block: false,
          lines,
          line: 0,
          self,
          variables: { input },
        },
      }
    }

    // a (parse) source matches its input's nodes, e.g. a layout's, its do and keep running deeper in this run
    if (typeof source === "object" && source.dialect?.annotation === "parse") {
      const rules = source.dialect.node.children?.nodes ?? []
      const inner = { ...context, counter, depth: base + stack.length }
      return {
        answer: await parseNodes(
          inner,
          codePath,
          rules,
          input.slots.nodes,
          self,
          { input },
        ),
      }
    }

    // a built-in function, e.g. Index.Ref.linkedBy, runs here and isn't recorded;
    // a run inside it, e.g. an event it dispatches, shares this run's step count and goes deeper
    const builtin = context.builtins?.[codePath] ?? builtins[codePath]
    if (builtin) {
      const inner = { ...context, counter, depth: base + stack.length }
      return { answer: await builtin({ self, input, context: inner }) }
    }

    // e.g. Todo.Todo for the table, or the ref a record links
    const selfPath =
      typeof self === "object" ? (paths.get(self) ?? self.links[0] ?? "") : ""
    const hostCall: HostCall = {
      code: codePath,
      self: selfPath,
      input: toData(input),
    }
    context.recorded?.push(hostCall)

    // replaying, the host isn't called: the next recorded call answers, if it's the same call
    if (context.replay) {
      // data as JSON with its keys sorted, so the same input compares the same in any order
      const canonical = (data: Data): string =>
        JSON.stringify(data, (_, value) =>
          value && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(
                Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
              )
            : value,
        )

      // the replay is shared with any run inside this one, so each takes the next call
      const expected = context.replay.shift()
      const same =
        expected?.code === codePath &&
        expected.self === selfPath &&
        canonical(expected.input) === canonical(hostCall.input)

      if (!expected || !same) {
        throw new Error("Errors.ReplayDiverged", {
          cause: {
            called: { code: codePath, self: selfPath, input: hostCall.input },
            expected: expected && {
              code: expected.code,
              self: expected.self,
              input: expected.input,
            },
          },
        })
      }
      if (expected.error) {
        hostCall.error = expected.error
        throw new Error(expected.error.message, {
          cause: { ...(expected.error.cause as object), host: codePath },
        })
      }
      hostCall.answer = expected.answer
      return {
        answer: fromData(expected.answer),
      }
    }

    const hostFunction = host[codePath]
    if (!hostFunction) {
      throw new Error("Errors.HostFunctionMissing", {
        cause: { code: codePath },
      })
    }

    try {
      hostCall.answer = await hostFunction({
        self: selfPath,
        input: hostCall.input,
      })
    } catch (error) {
      // the host's error, marked as the host's, for the stacktrace
      const { message, cause } = error as Error
      // a list of details, e.g. a boot's problems, kept as problems
      const details = Array.isArray(cause) ? { problems: cause } : cause
      hostCall.error = { message, cause: details as Data }
      throw new Error(message, {
        cause: { ...(details as object), host: codePath },
      })
    }
    return {
      answer: fromData(hostCall.answer),
    }
  }

  // where a value's messages are: a ref's or record's in itself, and nothing's, a string's, a
  // number's or a boolean's in its type, e.g. Index.String, and then in Index.Ref, which every
  // value is, e.g. is and in:, but nothing
  const messageOf = (receiver: Value | undefined, selector: string) => {
    const type =
      receiver === undefined
        ? "Index.Nothing"
        : typeof receiver === "string"
          ? "Index.String"
          : typeof receiver === "number"
            ? "Index.Number"
            : typeof receiver === "boolean"
              ? "Index.Boolean"
              : undefined
    const holder = type ? resolve(packages, type) : receiver
    const indexRef = resolve(packages, "Index.Ref")
    const found =
      typeof holder === "object" ? lookup(packages, holder, selector) : undefined
    if (found !== undefined || receiver === undefined) return { found, type }
    return {
      found:
        typeof indexRef === "object"
          ? lookup(packages, indexRef, selector)
          : undefined,
      type,
    }
  }

  // the input a code slot declares: its own, or for a slot linking other code with its input
  // bound, e.g. open Todo.Todo.findMany { input order_by: due }, that code's; never Index.Code's
  const declaredInput = (code: Slot): Value | undefined => {
    for (let link of code.links) {
      const linked = resolve(packages, link)
      if (
        link !== "Index.Code" &&
        typeof linked === "object" &&
        leadsTo(packages, linked, "Index.Code")
      )
        return declaredInput(linked)
    }
    return code.slots.input
  }

  // the names of a message's inputs, as its code declares them, e.g. to and back for go, none
  // for code with no input, e.g. first, or nothing for code that takes any, e.g. new
  const inputsOf = (receiver: Value | undefined, selector: string) => {
    const { found } = messageOf(receiver, selector)
    if (typeof found !== "object" || !leadsTo(packages, found, "Index.Code"))
      return []
    const declared = declaredInput(found)
    if (typeof declared !== "object") return []
    // an input that links a type, or names none, holds any slots, e.g. new's, or update's id and
    // the columns to change
    if (declared.links.length) return undefined
    const names = Object.keys(declared.slots)
    return names.length ? names : undefined
  }

  // the built-in messages that take a block after their values, e.g. Try run { … }
  const takesBlock = (receiver: Value | undefined, selector: string) => {
    const { found } = messageOf(receiver, selector)
    return typeof found === "object" && paths.get(found) === "Index.Try.run"
  }

  // sends a message to a receiver: a ref or record looks the selector up, and so does a
  // string, number or boolean, in Index.String, Number or Boolean
  const send = async (
    frame: Frame,
    receiver: Value | undefined,
    selector: string,
    input: Slot,
    block: Node[],
    // a value for the code's first input, e.g. "kdl" in extension endsWith: "kdl"
    positional?: { value: Value | undefined },
  ): Promise<{ answer?: Value } | { frame: Frame }> => {
    const { found, type } = messageOf(receiver, selector)

    if (found === undefined) {
      if (typeof receiver === "object") {
        throw new Error("Errors.SlotNotFound", {
          cause: {
            receiver: paths.get(receiver) ?? receiver.links[0],
            selector,
          },
        })
      }
      throw new Error("Errors.MessageNotUnderstood", {
        cause: { receiver: type, selector },
      })
    }

    // a value for the first input is the code's first declared input, e.g. other for is, so it
    // needs code with one, and isn't also given by name
    if (positional) {
      const declared =
        typeof found === "object" && leadsTo(packages, found, "Index.Code")
          ? declaredInput(found)
          : undefined
      const first =
        typeof declared === "object"
          ? Object.keys(declared.slots)[0]
          : undefined
      if (first === undefined) {
        throw new Error("Errors.NoFirstInput", {
          cause: { code: paths.get(found as Slot) ?? selector, selector },
        })
      }
      if (first in input.slots) {
        throw new Error("Errors.InputGivenTwice", {
          cause: { selector, input: first },
        })
      }
      if (positional.value !== undefined) input.slots[first] = positional.value
    }

    // a value, or nothing for a record that doesn't set it
    if (typeof found !== "object" || !leadsTo(packages, found, "Index.Code")) {
      return {
        answer:
          typeof receiver === "object"
            ? field(packages, paths, receiver, selector)
            : found,
      }
    }

    const codePath = paths.get(found) ?? ""

    // e.g. let failure = Try run { … }: its block run, and nothing if it didn't fail, or else
    // what it failed with, its error and cause, e.g. a commit's problems, instead of failing
    if (codePath === "Index.Try.run") {
      try {
        await evaluate(
          { ...context, counter, depth: base + stack.length },
          {
            lines: block,
            self: frame.self,
            variables: frame.variables,
            code: frame.code,
            state: frame.state,
          },
        )
        return { answer: undefined }
      } catch (error) {
        const { message, cause } = error as Error
        if (message === "Errors.HostFunctionMissing") throw error
        return {
          answer: {
            links: ["Index.Try"],
            slots: {
              error: message,
              ...(cause === undefined
                ? {}
                : { cause: fromData(cause as Data)! }),
            },
          },
        }
      }
    }

    // e.g. record send selector: name id: 1: the message named, the rest of the input its own
    if (codePath === "Index.Ref.send") {
      const { selector: named, ...rest } = input.slots
      return send(frame, receiver, String(named), { links: [], slots: rest }, block)
    }

    // e.g. code call on: ref input: event: the code, run on the ref, as sending it would
    if (codePath === "Index.Code.call") {
      if (typeof receiver !== "object") {
        throw new Error("Errors.NotCode", { cause: { selector } })
      }
      const { on, input: given } = input.slots
      const callInput: Slot =
        typeof given === "object" ? given : { links: [], slots: {} }
      return call(receiver, on, callInput)
    }

    return call(found, receiver, input)
  }

  // a message's answer, asked of the run, e.g. a code slot's, which runs in a frame of its own
  function* ask(
    receiver: Value | undefined,
    selector: string,
    input: Slot,
    block: Node[] = [],
    positional?: { value: Value | undefined },
  ): Run<Value | undefined> {
    const resumed = yield { send: { receiver, selector, input, block, positional } }
    return resumed.answer
  }

  // a block's answer, run in its frame's variables
  function* runBlock(nodes: Node[]): Run<Value | undefined> {
    return (yield { block: nodes }).answer
  }

  // a path's next step: a slot's own slot, or a message that takes nothing, e.g. todos.length,
  // parts.first or row.from.exists; through nothing, nothing, but its own
  function* stepOf(current: Value | undefined, step: string): Run<Value | undefined> {
    // whether it's a value, of any value, even a type's ref, e.g. Index.Nothing, whose own
    // isNothing is its values'
    if (step === "exists") return current !== undefined
    if (step === "isNothing") return current === undefined
    if (current === undefined) {
      const nothing = resolve(packages, "Index.Nothing")
      if (typeof nothing !== "object" || !Object.hasOwn(nothing.slots, step)) return undefined
      return yield* ask(undefined, step, { links: [], slots: {} })
    }
    // its own slot, e.g. Todo.Todo.remind or todo.title, or else code it inherits, sent, e.g.
    // target.isNothing, or a value a ref inherits, e.g. a column's type
    if (typeof current === "object") {
      if (Object.hasOwn(current.slots, step)) return current.slots[step]
      const found = field(packages, paths, current, step)
      if (typeof found !== "object" || !leadsTo(packages, found, "Index.Code"))
        return found
    }
    return yield* ask(current, step, { links: [], slots: {} })
  }

  // a value word's value: written, or a name, by its first part: self, state, a variable, or
  // else a ref if it's capitalized, then each step after it, e.g. todo.done
  function* primary(frame: Frame, word: Word | undefined): Run<Value | undefined> {
    if (word?.kind !== "value") {
      throw new Error("Errors.ValueMissing", { cause: { found: word?.kind } })
    }
    // a string's {x} filled in as any path reads, its messages sent, e.g. {todos.length}
    if (!word.bare && typeof word.value === "string" && !word.tag && word.value.includes("{")) {
      return yield* fill(frame, word.value)
    }
    if (!word.bare) return valueOf(frame, word.value, word.tag)

    const name = String(word.value)
    const [first = "", ...steps] = name.split(".")
    let current: Value | undefined
    if (first === "self") current = frame.self
    else if (first === "state" && isState(frame)) current = stateOf(frame)
    else if (first in frame.variables) current = frame.variables[first]
    else if (/^[A-Z]/.test(first)) {
      const ref = refOf(frame, name)
      if (ref === undefined) {
        throw new Error("Errors.NameNotFound", { cause: { name } })
      }
      return ref
    }
    // a name not set is nothing, its steps through nothing, e.g. hovered.exists #false

    for (let step of steps) current = yield* stepOf(current, step)
    return current
  }

  // a string with each {path} in it read as a path anywhere reads, as text, e.g. "{todos.length} left"
  function* fill(frame: Frame, text: string): Run<string> {
    let filled = ""
    let last = 0
    for (let match of text.matchAll(/\{([\w.]+)\}/g)) {
      filled += text.slice(last, match.index)
      const value = yield* primary(frame, { kind: "value", value: match[1]!, bare: true })
      filled +=
        typeof value !== "object"
          ? String(value ?? "")
          : String(value.value ?? paths.get(value) ?? "")
      last = match.index + match[0].length
    }
    return filled + text.slice(last)
  }

  // a value and the operators after it, left to right, e.g. item.price * item.qty
  function* binary(frame: Frame, words: Word[], at: { i: number }): Run<Value | undefined> {
    let left = yield* primary(frame, words[at.i++])
    while (words[at.i]?.kind === "op") {
      const op = (words[at.i++] as { name: string }).name
      const right = yield* primary(frame, words[at.i++])
      left = yield* ask(left, op, { links: [], slots: {} }, [], { value: right })
    }
    return left
  }

  // a record's slots from a block, a line each, as JSON in KDL writes an object's: a name and
  // its value, a name alone a variable's of that name, and a name with a block a record
  function* slotsOf(frame: Frame, target: Value | undefined, nodes: Node[]): Run<Value | undefined> {
    if (typeof target !== "object") {
      throw new Error("Errors.NotRecord", { cause: { value: toData(target) } })
    }
    for (let at = 0; at < nodes.length; ) {
      const node = nodes[at]!
      const { words: below, next } = gather(nodes, at)
      at = next
      const name = node.getName()
      const words = [...wordsOf(node), ...below]
      let value: Value | undefined
      if (!words.length) value = frame.variables[name]
      else if (words.length === 1 && words[0]!.kind === "block") {
        value = yield* slotsOf(frame, { links: [], slots: {} }, words[0]!.nodes)
      } else value = yield* expression(frame, words)
      if (value === undefined) delete target.slots[name]
      else target.slots[name] = value
    }
    return target
  }

  // a list from a block, a line each, as Smalltalk's {…}, e.g. List of: { "ref" … }
  function* itemsOf(frame: Frame, nodes: Node[]): Run<Slot> {
    const items: (Value | undefined)[] = []
    for (let at = 0; at < nodes.length; ) {
      const { words: below, next } = gather(nodes, at)
      items.push(yield* expression(frame, [nameWord(nodes[at]!), ...wordsOf(nodes[at]!), ...below]))
      at = next
    }
    return listOf(items)
  }

  // a series' items, in order: a list's, or a string's characters
  const seriesOf = (value: Value | undefined): Value[] =>
    typeof value === "string"
      ? [...value]
      : typeof value === "object"
        ? Object.keys(value.slots)
            .sort((a, b) => Number(a) - Number(b))
            .map((key) => value.slots[key]!)
        : []

  // a message being read: what it's sent to, or the code, its selector, its inputs, the input
  // being read, the blocks its keywords take, and the block after its values, if it takes one
  type Message = {
    receiver: Value | undefined
    code: boolean
    selector: string
    keyword: boolean
    inputs: Record<string, Value | undefined>
    blocks: Record<string, Node[]>
    open?: string
    // its inputs' names, or nothing for code that takes any, e.g. new
    declared?: string[]
    trailing?: Node[]
  }

  // a message to the code: if:, unless:, not:, for:, collect:, select: or try:
  function* controlOf(frame: Frame, message: Message): Run<Value | undefined> {
    const { selector, inputs, blocks } = message

    // the other boolean, written first, as a person reads it, e.g. not: ready; nothing counts as
    // false, as it does for if:
    if (selector === "not") {
      const value = inputs.not === undefined ? false : inputs.not
      if (typeof value !== "boolean") {
        throw new Error("Errors.NotBoolean", { cause: { answer: toData(value) } })
      }
      return !value
    }

    if (selector === "if" || selector === "unless") {
      // nothing counts as false, so unless: order.created_at runs when there's none; any other
      // that isn't a boolean, e.g. "" or 0, is a mistake, not false
      const condition = inputs[selector] === undefined ? false : inputs[selector]
      if (typeof condition !== "boolean") {
        throw new Error("Errors.NotBoolean", {
          cause: { answer: toData(condition) },
        })
      }
      const runs = selector === "if" ? condition : !condition
      const nodes = runs ? blocks.then : blocks.else
      if (nodes) return yield* runBlock(nodes)
      return runs ? inputs.then : inputs.else
    }

    if (selector === "for" || selector === "collect" || selector === "select") {
      const name = String(inputs[selector] ?? "")
      const place = inputs.at === undefined ? undefined : String(inputs.at)
      const nodes = message.trailing ?? blocks.do ?? []
      const items = seriesOf(inputs.in)
      const kept: (Value | undefined)[] = []
      for (let index = 0; index < items.length; index++) {
        frame.variables[name] = items[index]
        if (place) frame.variables[place] = index + 1
        const ran = yield { block: nodes, loop: true }
        if (ran.broken) break
        if (ran.skipped) continue
        if (selector === "collect") kept.push(ran.answer)
        if (selector === "select") {
          if (typeof ran.answer !== "boolean") {
            throw new Error("Errors.NotBoolean", {
              cause: { answer: toData(ran.answer) },
            })
          }
          if (ran.answer) kept.push(items[index])
        }
      }
      return selector === "for" ? inputs.in : listOf(kept)
    }

    if (selector === "try") {
      const ran = yield { block: blocks.try ?? [], catching: true }
      if (!("error" in ran)) return ran.answer
      const name = inputs.catch === undefined ? undefined : String(inputs.catch)
      if (name) frame.variables[name] = ran.error
      const nodes = blocks.catch ?? message.trailing
      return nodes ? yield* runBlock(nodes) : undefined
    }

    throw new Error("Errors.MessageNotUnderstood", {
      cause: { receiver: "code", selector },
    })
  }

  // a message's answer: the code's, a built-in's that takes a block only if it's needed, e.g.
  // and: and ifAbsent:, or the run's
  function* answerOf(frame: Frame, message: Message): Run<Value | undefined> {
    if (message.code) return yield* controlOf(frame, message)
    const { receiver, selector, inputs, blocks, keyword } = message
    if (!keyword && selector === "exists") return receiver !== undefined
    if (!keyword && selector === "isNothing") return receiver === undefined
    const { found } = messageOf(receiver, selector)
    const codePath = typeof found === "object" ? paths.get(found) : undefined
    const given = blocks[selector]

    if (codePath === "Index.Boolean.and" || codePath === "Index.Boolean.or") {
      if (typeof receiver !== "boolean") {
        throw new Error("Errors.NotBoolean", { cause: { answer: toData(receiver) } })
      }
      if (codePath.endsWith("and") ? !receiver : receiver) return receiver
      const other = given ? yield* runBlock(given) : inputs[selector]
      if (typeof other !== "boolean") {
        throw new Error("Errors.NotBoolean", { cause: { answer: toData(other) } })
      }
      return other
    }
    if (codePath === "Index.Ref.ifAbsent" || codePath === "Index.Nothing.ifAbsent") {
      if (receiver !== undefined) return receiver
      return given ? yield* runBlock(given) : inputs[selector]
    }

    // its inputs: the first keyword's its first, the rest by name, and a block a list of items
    const input: Slot = { links: [], slots: {} }
    for (let [name, value] of Object.entries(inputs)) {
      if (keyword && name === selector) continue
      if (value !== undefined) input.slots[name] = value
    }
    for (let [name, nodes] of Object.entries(blocks)) {
      if (keyword && name === selector) continue
      input.slots[name] = yield* itemsOf(frame, nodes)
    }
    const first = !keyword
      ? undefined
      : given
        ? { value: yield* itemsOf(frame, given) }
        : { value: inputs[selector] }
    return yield* ask(receiver, selector, input, message.trailing ?? [], first)
  }

  // a line's words as one expression: a message to the code, or a value, a message to it, its
  // keywords each taken by the innermost message that declares it, setters, and a block
  function* expression(frame: Frame, words: Word[]): Run<Value | undefined> {
    const at = { i: 0 }
    const open: Message[] = []
    let value: Value | undefined
    // state alone before setters sets the handler's state, e.g. state effects=effects
    let settingState = false

    const begin = (
      receiver: Value | undefined,
      selector: string,
      keyword: boolean,
      code = false,
    ) => {
      const message: Message = {
        receiver,
        code,
        selector,
        keyword,
        inputs: {},
        blocks: {},
        declared: code
          ? (control[selector]?.inputs ?? [])
          : inputsOf(receiver, selector),
      }
      if (keyword) message.open = selector
      open.push(message)
      return message
    }

    // the innermost message finished, its answer its outer one's open input's
    function* finish(): Run<Value | undefined> {
      const message = open.pop()!
      const answer = yield* answerOf(frame, message)
      const outer = open.at(-1)
      if (outer?.open) outer.inputs[outer.open] = answer
      return answer
    }

    // a keyword's value: a block, a variable's name, or values, more than one a list, or a
    // value and a message to it, e.g. in: Mirror entries of: target
    function* valueFor(message: Message, name: string): Run<void> {
      const word = words[at.i]
      if (word?.kind === "block") {
        message.blocks[name] = word.nodes
        at.i++
        return
      }
      const names = message.code ? (control[message.selector]?.names ?? []) : []
      if (names.includes(name)) {
        if (word?.kind !== "value" || !word.bare) {
          throw new Error("Errors.NameMissing", { cause: { input: name } })
        }
        message.inputs[name] = String(word.value)
        at.i++
        return
      }
      const items: (Value | undefined)[] = []
      while (words[at.i]?.kind === "value") {
        const item = yield* binary(frame, words, at)
        const after = words[at.i]
        if (after?.kind === "value" && after.bare && !items.length) {
          at.i++
          begin(item, String(after.value), false)
          return
        }
        items.push(item)
      }
      message.inputs[name] = items.length > 1 ? listOf(items) : items[0]
    }

    // the start: a message to the code, e.g. if:, or a value, and a message to it
    const first = words[0]
    if (first?.kind === "keyword") {
      at.i++
      yield* valueFor(begin(undefined, first.name, true, true), first.name)
    } else {
      settingState =
        first?.kind === "value" &&
        first.bare &&
        first.value === "state" &&
        isState(frame) &&
        words[1]?.kind === "setter"
      value = yield* binary(frame, words, at)
      const after = words[at.i]
      // values alone, more than one, are a list, e.g. tags "new" "web"
      if (after?.kind === "value" && !after.bare) {
        const items = [value]
        while (words[at.i]?.kind === "value") items.push(yield* binary(frame, words, at))
        value = listOf(items)
      } else if (after?.kind === "value" && after.bare) {
        at.i++
        begin(value, String(after.value), false)
      }
    }

    while (at.i < words.length) {
      const word = words[at.i]!

      if (word.kind === "keyword") {
        at.i++
        // the innermost message that declares it, or else that takes any, e.g. new, the ones
        // inside it finished first
        let level = open.findLastIndex((message) =>
          message.declared?.includes(word.name),
        )
        if (level < 0) {
          level = open.findLastIndex(
            (message) => !message.code && message.declared === undefined,
          )
        }
        if (level >= 0) {
          while (open.length - 1 > level) yield* finish()
          open[level]!.open = word.name
          yield* valueFor(open[level]!, word.name)
          continue
        }
        // or else a message to all before it in the value it's in: the outermost message's open
        // input's, e.g. endsWith: in if: file endsWith: ".kdl", or get: in value: state get: name,
        // or else the line's so far, e.g. ifAbsent: in links first ifAbsent: ""
        while (open.length > 1) yield* finish()
        const outer = open[0]
        if (outer?.open) {
          yield* valueFor(begin(outer.inputs[outer.open], word.name, true), word.name)
          continue
        }
        if (outer) value = yield* finish()
        yield* valueFor(begin(value, word.name, true), word.name)
        continue
      }

      if (word.kind === "block") {
        at.i++
        // the innermost message that takes one after its values, e.g. for: in for: x in: Mirror
        // slots of: ref { … }, the ones inside it finished first
        const taker = open.findLastIndex(
          (message) =>
            (message.code && ["for", "collect", "select", "try"].includes(message.selector)) ||
            takesBlock(message.receiver, message.selector),
        )
        if (taker >= 0) {
          while (open.length - 1 > taker) yield* finish()
          open[taker]!.trailing = word.nodes
          continue
        }
        // or else the slots of what it answers, e.g. Ref new { name row.name }
        while (open.length) value = yield* finish()
        value = yield* slotsOf(frame, value, word.nodes)
        continue
      }

      if (word.kind === "setter") {
        at.i++
        while (open.length) value = yield* finish()
        // its value, up to the next setter or a block
        let end = at.i
        while (
          end < words.length &&
          words[end]!.kind !== "setter" &&
          words[end]!.kind !== "block" &&
          words[end]!.kind !== "cascade"
        )
          end++
        const set = yield* expression(frame, words.slice(at.i, end))
        at.i = end
        if (settingState) {
          frame.variables[word.name] = set
          value = stateOf(frame)
          continue
        }
        if (typeof value !== "object") {
          throw new Error("Errors.NotRecord", {
            cause: { setting: word.name, value: toData(value) },
          })
        }
        if (set === undefined) delete value.slots[word.name]
        else value.slots[word.name] = set
        continue
      }

      if (word.kind === "cascade") {
        at.i++
        // the next message to the same receiver, e.g. add: editor after columns add: tree;
        while (open.length > 1) yield* finish()
        const receiver = open[0] ? open[0].receiver : value
        if (open.length) value = yield* finish()
        const next = words[at.i]
        if (next?.kind !== "keyword") {
          throw new Error("Errors.CascadeMessageMissing")
        }
        at.i++
        yield* valueFor(begin(receiver, next.name, true), next.name)
        continue
      }

      const inner = open.at(-1)

      // an operator after a message that took nothing applies to its answer, e.g.
      // self linksIn is "app", as Smalltalk's unary messages bind tighter than its binary ones
      if (word.kind === "op" && inner && !inner.open && !inner.code) {
        let left = yield* finish()
        while (words[at.i]?.kind === "op") {
          const op = (words[at.i++] as { name: string }).name
          const right = yield* primary(frame, words[at.i++])
          left = yield* ask(left, op, { links: [], slots: {} }, [], { value: right })
        }
        const outer = open.at(-1)
        if (outer?.open) outer.inputs[outer.open] = left
        else value = left
        continue
      }

      // a bare word after a message that took nothing is a message to its answer, as
      // Smalltalk's unary messages chain, e.g. Desktop.Tray linkedBy first
      if (word.kind === "value" && word.bare && inner && !inner.open && !inner.code) {
        at.i++
        const answer = yield* finish()
        if (!open.length) value = answer
        begin(answer, String(word.value), false)
        continue
      }

      throw new Error("Errors.UnexpectedWord", {
        cause: {
          word: word.kind === "value" ? String(word.value) : word.kind,
        },
      })
    }

    while (open.length) value = yield* finish()
    return value
  }

  // a line run: let, a let block, return, next, break, or a message
  function* runLine(frame: Frame, line: Line): Run<Done> {
    if (line.kind === "let") {
      const value = yield* expression(frame, line.words)
      if (line.name.includes(".")) yield* setSlot(frame, line.name, value)
      else keep(frame, line.name, value)
      return { value }
    }
    if (line.kind === "letBlock") {
      let value: Value | undefined
      for (let at = 0; at < line.nodes.length; ) {
        const node = line.nodes[at]!
        const { words: below, next } = gather(line.nodes, at)
        at = next
        const words = [...wordsOf(node), ...below]
        if (!words.length) {
          throw new Error("Errors.LetValueMissing", { cause: { name: node.getName() } })
        }
        value = yield* expression(frame, words)
        keep(frame, node.getName(), value)
      }
      return { value }
    }
    if (line.kind === "return") {
      const value = line.words.length
        ? yield* expression(frame, line.words)
        : undefined
      return { value, leave: "return" }
    }
    if (line.kind === "next" || line.kind === "break") {
      return { leave: line.kind }
    }
    return { value: yield* expression(frame, line.words) }
  }

  // where each frame is, innermost first, e.g. Todo.Todo.toggle at example/todo.kdl:71.
  // A block's frame stands for the frame it's in, so that frame is left out.
  const stacktrace = (): At[] => {
    const frames: At[] = []
    let inBlock = false

    for (let frame of [...stack].reverse()) {
      if (!inBlock) {
        const node = frame.lines[frame.at ?? frame.line - 1]
        const line = node ? getLocation(node)?.start.line : undefined
        const module = packages.get(frame.code.split(".")[0] ?? "")?.module
        // its line in the body the browser shows: a code slot's source, or a screen's layout,
        // whose first line is the one after the node that holds it
        const slot = resolve(packages, frame.code)
        const body = typeof slot === "object"
          ? [slot.slots.source, slot.slots.layout].find(
              (part): part is Slot => typeof part === "object" && part.dialect !== undefined,
            )
          : undefined
        const start = body?.dialect ? getLocation(body.dialect.node)?.start.line : undefined
        frames.push({
          code: frame.code,
          at: module && line ? `${module}:${line}` : frame.code,
          ...(line && start ? { line: line - start } : {}),
        })
      }
      inBlock = frame.block
    }
    return frames
  }

  // an error as a failure with where it happened, innermost first, a host function's place the host
  const failure = (error: unknown, traced?: number): Failure => {
    const { message, cause } = error as Error
    if (traced !== undefined) trace![traced]!.error = message

    const { host: hostCode, ...rest } = (cause ?? {}) as { host?: string }
    const at = stacktrace()
    if (hostCode) at.unshift({ code: hostCode, at: "host" })

    // a failure in a run inside this one, e.g. a dispatched event's, keeps its frames, innermost first
    const inner = (error as Partial<Failure>).stacktrace
    if (inner)
      return Object.assign(error as Error, { stacktrace: [...inner, ...at] })

    const failed = new Error(message, {
      cause: Object.keys(rest).length ? rest : undefined,
    })
    return Object.assign(failed, { stacktrace: at })
  }

  // a block runs in its frame's variables
  const blockFrame = (frame: Frame, nodes: Node[]): Frame => ({
    code: frame.code,
    block: true,
    lines: nodes,
    line: 0,
    self: frame.self,
    variables: frame.variables,
    state: frame.state,
  })

  // what the run does next: a frame's line going on with an answer, if one's waiting
  let resume: { frame: Frame; with: Resume } | undefined
  // what the run answers, once its first frame's done
  let finished: { value: Value | undefined } | undefined

  // a frame's line run until it waits for a frame above it, or it's done: a message sent and its
  // answer given back, or a block's frame pushed; done, the line's answer kept, or it leaves
  const drive = async (frame: Frame, first: IteratorResult<Request, Done>) => {
    let result = first
    while (!result.done) {
      const request = result.value
      if ("send" in request) {
        const { receiver, selector, input, block, positional } = request.send
        const sent = await send(frame, receiver, selector, input, block, positional)
        if ("frame" in sent) {
          stack.push(sent.frame)
          return
        }
        result = frame.running!.next({ answer: sent.answer })
        continue
      }
      stack.push({
        ...blockFrame(frame, request.block),
        loop: request.loop,
        catching: request.catching,
      })
      return
    }

    const { value, leave } = result.value
    frame.running = undefined
    if (trace && frame.traced !== undefined) trace[frame.traced]!.answer = value
    frame.traced = undefined

    // return leaves its code slot, and any blocks it's in, and answers to the frame below
    if (leave === "return") {
      while (stack.at(-1)!.block) stack.pop()
      stack.pop()
      const below = stack.at(-1)
      if (!below) finished = { value }
      else resume = { frame: below, with: { answer: value } }
      return
    }

    // next and break leave the blocks inside their loop's, and its block, for the next item, or none
    if (leave === "next" || leave === "break") {
      while (stack.at(-1)!.block && !stack.at(-1)!.loop) stack.pop()
      const loop = stack.at(-1)!
      if (!loop.loop) {
        throw new Error(leave === "next" ? "Errors.NextOutsideLoop" : "Errors.BreakOutsideLoop")
      }
      loop.line = loop.lines.length
      loop.running = undefined
      loop.traced = undefined
      if (leave === "next") loop.skipped = true
      else loop.broken = true
      return
    }

    frame.last = value
  }

  while (true) {
    const frame = stack.at(-1)!
    const node = resume || finished ? undefined : frame.lines[frame.line]

    // a line's step, before it runs, e.g. to stop at
    if (node) {
      counter.step++
      if (context.onStep?.(counter.step, stack) === "skip") {
        // traced as skipped, so its step still has its place among the lines run
        trace?.push({
          step: counter.step,
          depth: base + stack.length - 1,
          code: frame.code,
          line: getLocation(node)?.start.line,
          text: textOf(node),
          error: "Run.Skipped",
        })
        frame.line = lineOf(frame.lines, frame.line).next
        continue
      }
    }

    try {
      if (finished) return finished.value

      // a line waiting for an answer goes on
      if (resume) {
        const { frame: waiting, with: given } = resume
        resume = undefined
        await drive(waiting, waiting.running!.next(given))
        continue
      }

      // past its last line: the frame answers its last line's answer, to the line waiting
      if (!node) {
        stack.pop()
        const below = stack.at(-1)
        if (!below) return frame.last
        resume = {
          frame: below,
          with: { answer: frame.last, skipped: frame.skipped, broken: frame.broken },
        }
        continue
      }

      // the line, with the keyword lines below it that go on with it
      frame.at = frame.line
      const { line, next } = lineOf(frame.lines, frame.line)
      frame.line = next
      frame.traced = trace
        ? trace.push({
            step: counter.step,
            depth: base + stack.length - 1,
            code: frame.code,
            line: getLocation(node)?.start.line,
            text: textOf(node),
          }) - 1
        : undefined
      frame.running = runLine(frame, line)
      await drive(frame, frame.running.next(undefined as unknown as Resume))
    } catch (error) {
      // a try:'s block that failed: the frames above it left, and its catch: given the error. A
      // host function this host lacks isn't the code's failure, so it isn't caught: a client's
      // copy, which has none, fails, and its client sends the action to the program
      const catching = stack.findLastIndex((frame) => frame.catching)
      const uncaught = ["Paused", "Errors.HostFunctionMissing"]
      if (catching > 0 && !uncaught.includes((error as Error).message)) {
        const { message, cause } = error as Error
        const traced = stack.at(-1)?.traced
        if (traced !== undefined) trace![traced]!.error = message
        stack.length = catching
        resume = {
          frame: stack.at(-1)!,
          with: {
            error: {
              links: ["Index.Error"],
              slots: {
                message,
                ...(cause === undefined ? {} : { cause: fromData(cause as Data)! }),
              },
            },
          },
        }
        continue
      }
      throw failure(error, stack.at(-1)?.traced)
    }
  }
}
