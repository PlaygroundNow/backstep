import { parse } from "@bgotink/kdl"
import type { Node } from "@bgotink/kdl"

import { typesHeld } from "./builtins.ts"
import type { Builtin } from "./builtins.ts"
import { evaluate, fromData, textOf, toData } from "./code.ts"
import { parseNodes } from "./parse.ts"
import { dirname, relativePath, resolvePath } from "./paths.ts"
import type { At, Context, Data, Frame, Host, HostCall, Sent } from "./code.ts"
import { leadsTo, lookup, resolve } from "./lookup.ts"
import type { Packages } from "./lookup.ts"
import { inline, read, readNode, write } from "./read.ts"
import type { Slot, Value } from "./read.ts"

/**
 * Links each typed value in a slot, and the slots in it, to its type, and
 * checks it. A value read by its annotation, e.g. due=(date-time)"…", gets
 * the type with that annotation, e.g. Index.Time. A value read by its type's
 * path, e.g. (Index.Time)"…", gets the annotation. Answers the problems, e.g.
 * an annotation no type has, or a time that isn't one.
 */
export const bindTypes = (
  slot: Slot,
  types: Record<string, string>,
  slotPath: string,
): { error: string; path: string; [key: string]: unknown }[] => {
  const problems: { error: string; path: string; [key: string]: unknown }[] = []

  for (let [name, value] of Object.entries(slot.slots)) {
    if (typeof value !== "object") continue
    const valuePath = `${slotPath}.${name}`

    if (value.value === undefined) {
      problems.push(...bindTypes(value, types, valuePath))
      continue
    }

    // e.g. date-time to Index.Time, or Index.Time to date-time
    if (value.annotation && !value.links.length) {
      const type = types[value.annotation]
      if (!type) {
        problems.push({
          error: "Errors.TypeNotFound",
          path: valuePath,
          annotation: value.annotation,
        })
        continue
      }
      value.links = [type]
    }
    value.annotation ??= Object.keys(types).find(
      (annotation) => types[annotation] === value.links[0],
    )

    try {
      typesHeld[value.links[0] ?? ""]?.(value.value)
    } catch (error) {
      problems.push({
        error: (error as Error).message,
        path: valuePath,
        value: value.value,
      })
    }
  }
  return problems
}

/** A booted program: its packages, its dialects, and how to run commands on it. */
export type Booted = {
  packages: Packages
  // each bound dialect's ref, by annotation, e.g. code: Index.CodeDialect
  dialects: Record<string, string>
  resolve: (path: string) => Value | undefined
  // a ref or slot's path, e.g. Index.Code, or undefined for a record
  pathOf: (slot: Slot) => string | undefined
  // each type with a value annotation, by its annotation, e.g. date-time: Index.Time
  types: Record<string, string>
  // runs a command, recording or replaying host calls, tracing or stopping at a step as the options say
  run: (
    command: string,
    options?: Pick<Context, "recorded" | "replay" | "trace" | "onStep"> & {
      // names the command can read, e.g. text for Run.Failure read text=$text
      names?: Record<string, Value | undefined>
    },
  ) => Promise<Value | undefined>
  // dispatches an event, e.g. a Scheduled.Scheduled, as code: event dispatch. It runs each
  // event slot that answers it, and answers their answers
  dispatch: (
    event: Slot,
    options?: Pick<Context, "recorded" | "replay" | "trace" | "onStep">,
  ) => Promise<Value[]>
}

// the dialects the kernel implements, by annotation. The index names them as
// refs linking Index.Dialect, and boot binds each to its implementation here.
// A dialect with a syntax of its own, e.g. ui, is read by code in the index
// instead, e.g. UI.Screens, and needs none.
const kernel: Record<string, unknown> = {
  index: read,
  code: evaluate,
  parse: parseNodes,
}

/**
 * Where boot reads packages from, so the runtime needs no Node. It has a
 * function that reads a file's text, or undefined if there's none, the core's
 * folder, for @indexes/core/<name>, and the folder a relative entry is from.
 * Node's is in runtime/node.ts.
 */
export type Files = {
  read: (file: string) => Promise<string | undefined>
  core: string
  cwd: string
}

/**
 * Boots a package file. It reads the file and every package it links, binds
 * the dialects the index declares to the kernel's, and validates the links.
 * Given texts, e.g. a failure file's packages, it reads each module from them
 * instead of from files, and entry is a module, e.g. example/todo.kdl.
 */
export const boot = async (
  entry: string,
  {
    files,
    host = {},
    texts,
    overrides,
  }: {
    files?: Files
    host?: Host
    texts?: Map<string, string>
    // texts in place of some files', by file, e.g. a commit's, to boot it before writing it
    overrides?: Map<string, string>
  } = {},
): Promise<Booted> => {
  const packages: Packages = new Map()
  const loaded = new Set<string>()

  // built-ins bound to this program, since they need it and its files: Run.Failure replay, a
  // failure file run again, read from its file. Built in, not the host's, so every host has it and
  // a replay never records it
  let booted: Booted | undefined
  const programBuiltins: Record<string, Builtin> = {
    "Run.Failure.replay": async ({ input }) => {
      const file = input.slots.file as string | undefined
      const step = input.slots.step as number | undefined
      // values set by hand, each before a step, in a frame, e.g. ownerPath "Todo.Todo"
      const sets = (toData(input.slots.sets) ?? []) as SetByHand[]
      if (
        !file ||
        !/[\\/]\.backstep[\\/]failures[\\/][^\\/]+\.kdl$/.test(file)
      ) {
        throw new Error("Run.FailureNotFound", { cause: { file: file ?? "" } })
      }
      const text = await files?.read(file)
      if (text === undefined) {
        throw new Error("Run.FailureNotFound", { cause: { file } })
      }
      const replayed = await replayFailure(booted!, text, {
        stopAt: step || undefined,
        sets,
        file,
        files,
      })
      // the error it recorded, e.g. to show while stopped before a step
      const header = await booted!.run("Run.Failure header text: text", {
        names: { text },
      })
      // the error it recorded, and its cause, e.g. receiver and selector
      const { error: recorded, cause } =
        typeof header === "object" ? header.slots : {}
      const answered = fromData({
        ...(replayData(replayed) as Record<string, Data>),
        ...(recorded === undefined ? {} : { recorded: toData(recorded)! }),
        ...(cause === undefined ? {} : { recordedCause: toData(cause)! }),
      }) as Slot
      // its answer as it is, not as data, so an action's screen keeps its effects' links
      if (replayed.answer !== undefined) answered.slots.answer = replayed.answer
      return answered
    },
  }

  // a module's file, e.g. @indexes/core/index at core/index.kdl, and ./billing
  // beside the file linking it. From texts, a module is itself.
  const locate = (module: string, from: string) => {
    if (texts) return module
    if (!files) throw new Error("Errors.FilesMissing", { cause: { module } })
    if (module.startsWith("@indexes/core/")) {
      return resolvePath(
        files.core,
        `${module.slice("@indexes/core/".length)}.kdl`,
      )
    }
    if (module.startsWith("./") || module.startsWith("../")) {
      const file = resolvePath(dirname(from), module)
      return file.endsWith(".kdl") ? file : `${file}.kdl`
    }
    throw new Error("Errors.ModuleNotFound", { cause: { module, from } })
  }

  // 1-3. read the file, then every module it links, and theirs
  const load = async (file: string, module: string) => {
    if (loaded.has(file)) return
    loaded.add(file)

    const text = texts
      ? texts.get(file)
      : (overrides?.get(file) ?? (await files?.read(file)))
    if (text === undefined) {
      throw new Error("Errors.ModuleNotFound", { cause: { module, file } })
    }
    const pkg = read(text, module)
    pkg.file = file

    if (packages.has(pkg.name)) {
      throw new Error("Errors.PackageDuplicated", {
        cause: { package: pkg.name, module },
      })
    }
    packages.set(pkg.name, pkg)

    for (let link of pkg.links) {
      await load(locate(link, file), link)
    }
  }

  const cwd = files?.cwd ?? "/"
  const entryFile = texts ? entry : resolvePath(cwd, entry)
  await load(entryFile, texts ? entry : relativePath(cwd, entryFile))

  if (!packages.has("Index")) {
    throw new Error("Errors.PackageNotFound", {
      cause: { package: "Index", hint: "link @indexes/core/index" },
    })
  }

  // 4. bind every ref linking Index.Dialect to the kernel's dialect for its annotation
  const dialectRef = resolve(packages, "Index.Dialect")
  const dialects: Record<string, string> = {}

  for (let pkg of packages.values()) {
    for (let [refName, ref] of Object.entries(pkg.refs)) {
      if (ref === dialectRef || !leadsTo(packages, ref, "Index.Dialect"))
        continue

      const refPath = `${pkg.name}.${refName}`
      const annotation = lookup(packages, ref, "annotation")

      if (typeof annotation !== "string") {
        throw new Error("Errors.DialectAnnotationMissing", {
          cause: { dialect: refPath },
        })
      }
      if (!(annotation in kernel) && !lookup(packages, ref, "syntax")) {
        throw new Error("Errors.DialectMissing", {
          cause: { dialect: refPath, annotation },
        })
      }
      dialects[annotation] = refPath
    }
  }

  // the index dialect read every file so far, so the index must declare it
  if (!dialects.index) {
    throw new Error("Errors.DialectMissing", {
      cause: { annotation: "index", hint: "Index.IndexDialect" },
    })
  }

  // each type with a value annotation, by its annotation, e.g. date-time: Index.Time
  const typeRef = resolve(packages, "Index.Type")
  const types: Record<string, string> = {}

  for (let pkg of packages.values()) {
    for (let [refName, ref] of Object.entries(pkg.refs)) {
      if (ref === typeRef || !leadsTo(packages, ref, "Index.Type")) continue

      // its own, so a type linking it, e.g. Sql.Timestamp linking Index.Time, doesn't take it over
      const annotation = ref.slots.annotation
      if (typeof annotation === "string") {
        types[annotation] = `${pkg.name}.${refName}`
      }
    }
  }

  // 5. every typed value linked to its type and checked, e.g. a time that isn't one
  const problems: { error: string; path: string; [key: string]: unknown }[] = []

  for (let pkg of packages.values()) {
    for (let [refName, ref] of Object.entries(pkg.refs)) {
      problems.push(...bindTypes(ref, types, `${pkg.name}.${refName}`))
    }
  }

  if (problems.length) {
    throw new Error("Errors.Invalid", { cause: problems })
  }

  // each ref and slot's path, e.g. Index.Code, for errors and host functions
  const paths = new Map<Slot, string>()

  const walk = (slot: Slot, slotPath: string) => {
    paths.set(slot, slotPath)
    for (let [name, value] of Object.entries(slot.slots)) {
      if (typeof value === "object") walk(value, `${slotPath}.${name}`)
    }
  }

  for (let pkg of packages.values()) {
    for (let [refName, ref] of Object.entries(pkg.refs)) {
      walk(ref, `${pkg.name}.${refName}`)
    }
  }

  // the program's own validation, as code: Index.Program validate, e.g. every link leads to a
  // ref or slot, and every slot in a dialect is in one a ref declares
  if (typeof resolve(packages, "Index.Program.validate") === "object") {
    const validated = await evaluate(
      { packages, paths, host, types, builtins: programBuiltins },
      { lines: parse("Index.Program validate").nodes },
    )
    const found = toData(validated)
    if (Array.isArray(found) && found.length) {
      throw new Error("Errors.Invalid", { cause: found })
    }
  }

  // every slot in a dialect with a syntax, e.g. a (code) source by Index.CodeDialect.syntax, or
  // a (ui) screen by UI.UiDialect.syntax, must match its parse rules, so a line or part
  // that isn't one fails here, at its line, not when it runs
  const syntaxes: Record<string, { path: string; rules: Node[] }> = {}

  for (let [annotation, dialectPath] of Object.entries(dialects)) {
    const syntax = resolve(packages, `${dialectPath}.syntax`)
    const source =
      typeof syntax === "object"
        ? lookup(packages, syntax, "source")
        : undefined
    const rules =
      typeof source === "object"
        ? source.dialect?.node.children?.nodes
        : undefined
    if (rules) syntaxes[annotation] = { path: `${dialectPath}.syntax`, rules }
  }

  const syntaxProblems: Record<string, unknown>[] = []

  const checkSyntax = async (slot: Slot, slotPath: string) => {
    const syntax = slot.dialect && syntaxes[slot.dialect.annotation]
    if (syntax) {
      try {
        await parseNodes(
          { packages, paths, host, types, builtins: programBuiltins },
          syntax.path,
          syntax.rules,
          slot,
          undefined,
          {},
        )
      } catch (error) {
        const { message, cause } = error as Error
        const { node, line } = (cause ?? {}) as { node?: string; line?: number }
        syntaxProblems.push({ error: message, path: slotPath, node, line })
      }
    }
    for (let [name, value] of Object.entries(slot.slots)) {
      if (typeof value === "object")
        await checkSyntax(value, `${slotPath}.${name}`)
    }
  }

  for (let pkg of packages.values()) {
    for (let [refName, ref] of Object.entries(pkg.refs)) {
      await checkSyntax(ref, `${pkg.name}.${refName}`)
    }
  }
  if (syntaxProblems.length) {
    throw new Error("Errors.Invalid", { cause: syntaxProblems })
  }

  // 6. a command is a line of the code dialect, e.g. Index.CodeDialect annotation, or Todo.Todo toggle id=1
  const run: Booted["run"] = (command, { names, ...options } = {}) =>
    evaluate(
      { packages, paths, host, types, builtins: programBuiltins, ...options },
      { lines: parse(command).nodes, variables: { ...names } },
    )

  // 7. an event is dispatched as code, Events.Event.dispatch, from a run of its own
  const dispatch: Booted["dispatch"] = async (event, options) => {
    const answers = await evaluate(
      { packages, paths, host, types, builtins: programBuiltins, ...options },
      { lines: parse("event dispatch").nodes, variables: { event } },
    )
    return typeof answers === "object"
      ? Object.keys(answers.slots)
          .sort((a, b) => Number(a) - Number(b))
          .map((key) => answers.slots[key]!)
      : []
  }

  booted = {
    packages,
    dialects,
    resolve: (target) => resolve(packages, target),
    pathOf: (slot) => paths.get(slot),
    types,
    run,
    dispatch,
  }
  return booted
}

/**
 * A value set by hand in a replay, before a step, in a frame, from 1, the innermost, as the
 * browser's debugger shows them, e.g. step=14 frame=1 kdl="ownerPath \"Todo.Todo\"", or the
 * step's line skipped, e.g. one that fails, so the run goes on past it.
 */
export type SetByHand = {
  step: number
  frame?: number
  kdl?: string
  skip?: boolean
}

/**
 * A variable as KDL read back, its name and value: a node with one value and nothing else is
 * that value, e.g. ownerPath "Todo.Todo", or #null for nothing, and any other a record, as
 * read.ts's write writes one, e.g. todo Todo.Todo id=1 done=#false.
 */
const variableOf = (kdl: string): { name: string; value?: Value } => {
  const [node] = parse(kdl).nodes
  if (!node) throw new Error("Run.SetInvalid", { cause: { kdl } })
  const name = node.getName()
  const values = node.getArguments()
  if (
    values.length === 1 &&
    !node.getPropertyEntries().length &&
    !node.children?.nodes.length
  ) {
    const [value] = values
    return { name, value: value === null ? undefined : (value as Value) }
  }
  return { name, value: readNode(node, name) }
}

/**
 * The frames a stopped run shows, innermost first: a block's stands for the frame it's in,
 * whose variables it shares, so that frame is left out
 */
const shownFrames = (stack: Frame[]): Frame[] => {
  const shown: Frame[] = []
  let inBlock = false
  for (let frame of [...stack].reverse()) {
    if (!inBlock) shown.push(frame)
    inBlock = frame.block
  }
  return shown
}

/** A failure run again: its program as it was, each line it ran, and how it ended. */
export type Replayed = {
  booted: Booted
  trace: Sent[]
  // what it answered, if it ran to its end: a command's answer, or each answer to its event,
  // e.g. an action's screen, with its effects
  answer?: Value
  // the step it stopped before, if it was asked to, and each frame then, outermost first
  stopAt?: number
  stopped?: Frame[]
  error?: Error & { stacktrace?: At[] }
  // e.g. example/todo.kdl:70 for Todo.Todo.toggle at line 70
  placeOf: (code: string, line?: number) => string
}

/**
 * Runs a failure file again, as code. Reader's Run.Failure read reads its
 * text. It boots the program from its entry file, beside the file's
 * .backstep/ folder, as it is now. It answers each host call from the file's
 * replay, traces each line, and stops before a step, if one's given. A
 * package changed since, e.g. to try a fix, runs its new text. A file written
 * before hashes boots the packages' text it holds instead. Each value set by
 * hand is set before its step, so the run goes on with it, e.g. to see what a
 * fix would do; a host call it then makes that wasn't recorded diverges.
 */
export const replayFailure = async (
  reader: Booted,
  text: string,
  {
    stopAt,
    sets = [],
    file,
    files,
  }: {
    stopAt?: number
    sets?: SetByHand[]
    // the failure file, e.g. /me/example/.backstep/failures/2026-11-16T09-00-02-000.kdl
    file: string
    files?: Files
  },
): Promise<Replayed> => {
  const read = await reader.run("Run.Failure read text: text", {
    names: { text },
  })
  const failure = typeof read === "object" ? read.slots : {}
  const failurePackages = (toData(failure.packages) ?? []) as {
    name?: string
    module?: string
    hash?: string
    text?: string
  }[]
  // its program as it is now, by its entry file, e.g. todo.kdl beside .backstep/, or the
  // packages' text a file written before hashes holds
  const entry = typeof failure.entry === "string" ? failure.entry : undefined
  const held = failurePackages.every(
    (pkg) => pkg.module !== undefined && pkg.text !== undefined,
  )
  let replayed: Booted
  if (entry) {
    replayed = await boot(resolvePath(dirname(file), "../..", entry), { files })
  } else if (held && failurePackages.length) {
    const texts = new Map(
      failurePackages.map(({ module, text }) => [module!, text!]),
    )
    replayed = await boot(failurePackages[0]!.module!, { texts })
  } else {
    throw new Error("Run.FailureNotFound", { cause: { file, entry: "" } })
  }

  // its long texts, each a Run.Text: from its texts by its number, or a package's own by its
  // name, as it is now
  const known = new Map<string, string>()
  const kept = (toData(failure.texts) ?? []) as { id: string; text: string }[]
  for (let { id, text } of kept) known.set(id, text)
  for (let { name, text } of replayed.packages.values()) known.set(name, text)
  const resolveTexts = (value: Value | undefined): Value | undefined => {
    if (typeof value !== "object") return value
    if (value.value !== undefined) {
      if (value.annotation !== "text" && value.links[0] !== "Run.Text")
        return value
      const text = known.get(String(value.value))
      if (text === undefined) {
        // e.g. a package's text by its hash, in a file written before they were numbered
        throw new Error("Run.TextNotFound", { cause: { hash: value.value } })
      }
      return text
    }
    const slots: Slot["slots"] = {}
    for (let [name, item] of Object.entries(value.slots)) {
      const resolved = resolveTexts(item)
      if (resolved !== undefined) slots[name] = resolved
    }
    return { ...value, slots }
  }

  const replay = (toData(resolveTexts(failure.replay)) ?? []) as HostCall[]
  const event = resolveTexts(failure.event)
  const start: { command: string } | { event: Slot } =
    typeof event === "object"
      ? { event }
      : { command: String(failure.command) }

  const trace: Sent[] = []
  let stopped: Frame[] | undefined
  let error: Replayed["error"]
  let answer: Value | undefined
  const options = {
    replay,
    trace,
    onStep: (step: number, stack: Frame[]) => {
      // each value set by hand before this step, in its frame, so stopping here shows it
      let skip = false
      for (let set of sets) {
        if (set.step !== step) continue
        if (set.skip) skip = true
        const frame = shownFrames(stack)[(set.frame ?? 1) - 1]
        if (!frame || set.kdl === undefined) continue
        const { name, value } = variableOf(set.kdl)
        frame.variables[name] = value
      }
      // stopped here, its line hasn't run yet, so it's shown, skipped or not
      if (step !== stopAt) return skip ? "skip" : undefined
      stopped = [...stack]
      throw new Error("Paused")
    },
  }
  try {
    if ("command" in start) answer = await replayed.run(start.command, options)
    else {
      const answers = await replayed.dispatch(start.event, options)
      answer = fromData([]) as Slot
      answers.forEach((item, i) => ((answer as Slot).slots[String(i + 1)] = item))
    }
  } catch (thrown) {
    if (!stopped) error = thrown as Replayed["error"]
  }

  return {
    booted: replayed,
    trace,
    answer,
    stopAt: stopped ? stopAt : undefined,
    stopped,
    error,
    placeOf: (code, line) => {
      const module = replayed.packages.get(code.split(".")[0] ?? "")?.module
      return module && line ? `${module}:${line}` : ""
    },
  }
}

// how long a string is before a failure file keeps it once, numbered, or by its package's name
const longText = 1024

// a variable as KDL, to view or set by hand: a record or list whole, else its name and value
const kdlOf = (name: string, value: Value | undefined, pathOf?: (slot: Slot) => string | undefined) =>
  typeof value === "object" ? write(name, value) : `${name} ${inline(value, pathOf ?? (() => undefined))}`

// how deep and how many rows a variable's tree goes, so a long list doesn't swamp a replay
const deepest = 8
const mostRows = 400

/**
 * A variable's rows as a tree, depth first: each name, its value on a line, its path, e.g.
 * orders.1.title, its parent's, how deep it is, and whether it holds others. A ref or slot of
 * the index is its path, not opened, nor a typed value, e.g. a time.
 */
const rowsOf = (
  rows: Data[],
  variable: string,
  name: string,
  value: Value | undefined,
  kdl: string,
  path: string,
  parent: string,
  depth: number,
  pathOf: (slot: Slot) => string | undefined = () => undefined,
) => {
  if (rows.length >= mostRows) return
  const holds =
    typeof value === "object" &&
    value.value === undefined &&
    !pathOf(value) &&
    Object.keys(value.slots).length > 0
  // its variable's KDL on its first row alone, which those under it share
  rows.push({ variable, ...(depth ? {} : { kdl }), name, value: inline(value, pathOf), path, parent, depth, holds })
  if (!holds || depth >= deepest) return
  for (let [key, item] of Object.entries((value as Slot).slots)) {
    rowsOf(rows, variable, key, item, kdl, `${path}.${key}`, path, depth + 1, pathOf)
  }
}

/**
 * A replay as Run.Replay's data. It holds each step before the one it stopped
 * at, its answer as one line, each frame then, innermost first, with the line
 * it runs next and its names, and its error, if it failed.
 */
export const replayData = ({
  booted: { pathOf },
  trace,
  stopAt,
  stopped,
  error,
  placeOf,
}: Replayed): Data => {
  const steps = trace
    .filter(({ step }) => stopAt === undefined || step < stopAt)
    .map((sent) => ({
      step: sent.step,
      depth: sent.depth,
      code: sent.code,
      ...(sent.line === undefined ? {} : { line: sent.line }),
      place: placeOf(sent.code, sent.line),
      text: sent.text,
      ...("answer" in sent ? { answer: inline(sent.answer, pathOf) } : {}),
      ...(sent.error === undefined ? {} : { error: sent.error }),
    }))

  const frames: Data[] = []
  for (let frame of shownFrames(stopped ?? [])) {
    const next = frame.lines[frame.line]
    frames.push({
      code: frame.code,
      ...(next
        ? {
            next: textOf(next),
          }
        : {}),
      // each on a line, and as KDL, e.g. a list or record whole, to view on its own
      variables: Object.entries(frame.variables).map(([name, value]) => ({
        name,
        value: inline(value, pathOf),
        kdl: kdlOf(name, value, pathOf),
      })),
      // and as a tree, each name then what it holds, however deep, as rows in order
      rows: Object.entries(frame.variables).flatMap(([name, value]) => {
        const rows: Data[] = []
        rowsOf(rows, name, name, value, kdlOf(name, value, pathOf), name, "", 0, pathOf)
        return rows
      }),
    })
  }

  return {
    steps,
    frames,
    ...(stopAt === undefined ? {} : { step: stopAt }),
    ...(error
      ? {
          error: {
            message: error.message,
            ...(error.cause === undefined
              ? {}
              : { cause: error.cause as Data }),
          },
        }
      : {}),
  }
}

/**
 * A failed run as a failure file's text, which the program's own Run.Failure
 * write writes, as code. A host, e.g. cli, calls it. The text holds the entry
 * file, the error, the command or event that started the run, the host calls
 * it recorded, and each long text they hold, once, numbered, or a package's
 * own by its name.
 */
export const failureText = async (
  booted: Booted,
  error: unknown,
  start: { command: string } | { event: Slot },
  recorded: HostCall[],
  from: string,
) => {
  const { message, cause, stacktrace } = error as Error & { stacktrace: At[] }

  // each long text as a Run.Text, e.g. a package's text read, written, and held in a screen's
  // state. A package's own is by its name, e.g. Todo, and the rest are kept once in texts,
  // numbered. They aren't hashed, which cost most of a failure, since a package changed since
  // can't be restored anyway
  const own = new Map<string, string>()
  for (let { name, text } of booted.packages.values()) own.set(text, name)
  const texts = new Map<string, string>()
  const held = (value: Value | undefined): Value | undefined => {
    if (typeof value === "string" && value.length >= longText) {
      let id = own.get(value) ?? texts.get(value)
      if (id === undefined) texts.set(value, (id = String(texts.size + 1)))
      return { links: [], slots: {}, value: id, annotation: "text" }
    }
    if (typeof value !== "object" || value.value !== undefined) return value
    const slots: Slot["slots"] = {}
    for (let [name, item] of Object.entries(value.slots)) {
      const kept = held(item)
      if (kept !== undefined) slots[name] = kept
    }
    return { ...value, slots }
  }

  const text = await booted.run(
    "Run.Failure write error: error command: command event: event replay: replay texts: texts entry: entry from: from at: at",
    {
      names: {
        error: fromData({
          message,
          cause: cause as Data,
          stacktrace: stacktrace as unknown as Data,
        }),
        command: "command" in start ? start.command : undefined,
        event: "event" in start ? held(start.event) : undefined,
        replay: held(fromData(recorded as unknown as Data)),
        texts: texts.size
          ? fromData([...texts].map(([text, id]) => ({ id, text })))
          : undefined,
        // e.g. todo.kdl, the first package's file, beside .backstep/
        entry: entryName(booted),
        from,
        at: new Date().toISOString(),
      },
    },
  )
  return String(text)
}

// the program's entry file's name, e.g. todo.kdl for /me/example/todo.kdl, its first package's
const entryName = (booted: Booted) => {
  const [first] = booted.packages.values()
  return (first?.file ?? first?.module ?? "").split("/").pop() ?? ""
}
