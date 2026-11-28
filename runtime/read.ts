import { format, getLocation, parse } from "@bgotink/kdl"
import type { Node } from "@bgotink/kdl"

/** A slot's value: a string, number or boolean, or a slot of its own, never a list. */
export type Value = string | number | boolean | Slot

/** A ref or slot: its comment, its links in order, and its own slots. */
export type Slot = {
  comment?: string
  links: string[]
  slots: Record<string, Value>
  // a node in another dialect, e.g. (code)source, kept as KDL until it's run
  dialect?: { annotation: string; node: Node }
  // the line it was read from, e.g. for a stacktrace
  line?: number
  // where its node is in its package's text, from its start to its end, e.g. for the browser to
  // edit, and where its comment above it starts, if it has one, so it's moved or removed with it
  span?: { start: number; end: number; doc?: number }
  // a typed value's text, e.g. a time's "2026-11-16T09:00:00Z", the slot linking its type, e.g. Index.Time
  value?: string | number | boolean
  // a typed value's annotation, e.g. date-time, which names its type until boot links it
  annotation?: string
  // a Kdl.Node record's node, e.g. an on-tap's, which Kdl.Node run runs as code
  node?: Node
}

/** A package file read: its name, the modules it links, and its refs. */
export type Package = {
  name: string
  module: string
  // the text it was read from, e.g. for a failure file to embed
  text: string
  // where it was read from, e.g. a file, for the host to write it back to on a commit
  file?: string
  comment?: string
  links: string[]
  refs: Record<string, Slot>
}

/**
 * A node's comment: the KDL comment just above it, // lines or a block comment, with no blank line
 * between, as markdown, e.g. // Blue clubs above blue Index.Number. Lines that wrap are joined,
 * as markdown reads them, so a comment written over many lines reads as one, but a blank line, a
 * list's item, a heading, a quote or code stays on a line of its own. A slashdash, /-, is code
 * commented out, never a comment. It answers the comment and how many characters before the node
 * it starts, or nothing.
 */
export const docOf = (node: Node): { text: string; length: number } | undefined => {
  const leading = node.leading ?? ""
  // the lines before it, the last the node's own indent
  const lines = leading.split("\n")
  let end = lines.length - 1
  if (lines[end]!.trim() !== "") return undefined
  let start = end
  const raw: string[] = []
  if (lines[end - 1]?.trim().endsWith("*/")) {
    // a block comment: back to its opening line
    let at = end - 1
    while (at >= 0 && !lines[at]!.includes("/*")) at--
    if (at < 0 || lines[at]!.trim().startsWith("/-")) return undefined
    const block = lines.slice(at, end).join("\n").trim()
    raw.push(...block.replace(/^\/\*+/, "").replace(/\*+\/$/, "").split("\n"))
    start = at
  } else {
    while (start > 0 && /^\s*\/\/(?!-)/.test(lines[start - 1]!)) {
      start--
    }
    if (start === end) return undefined
    for (let at = start; at < end; at++) raw.push(lines[at]!.replace(/^\s*\/\/ ?/, ""))
  }
  // each line without the indent they share, a block's first, after its opening, by itself,
  // then the lines that wrap joined
  if (raw.length) raw[0] = raw[0]!.trimStart()
  const indent = Math.min(
    ...raw
      .slice(1)
      .filter((line) => line.trim())
      .map((line) => line.length - line.trimStart().length),
  )
  const plain = raw.map((line) => line.slice(Number.isFinite(indent) ? indent : 0).trimEnd())
  while (plain.length && !plain[0]) plain.shift()
  while (plain.length && !plain.at(-1)) plain.pop()
  if (!plain.length) return undefined
  const ownLine = (line: string) => /^(\s*[-*+>#|]|\s*\d+[.)]\s|\s{4}|\s*```)/.test(line)
  const joined: string[] = []
  let fenced = false
  for (const line of plain) {
    const previous = joined.at(-1)
    if (line.trimStart().startsWith("```")) fenced = !fenced
    if (!fenced && line && previous && !ownLine(line) && !previous.trimStart().startsWith("```"))
      joined[joined.length - 1] = `${previous} ${line.trim()}`
    else joined.push(line)
  }
  // from the start of its first line, its indent left before it
  const length = lines.slice(start, end).join("\n").length + 1 + lines[end]!.length
    - (lines[start]!.length - lines[start]!.trimStart().length)
  return { text: joined.join("\n"), length }
}

/**
 * Reads one node in the index dialect as a ref or slot, e.g. a package's ref,
 * or an event in a failure file. Its values are links, its properties are its
 * comment and value slots, and its children are slots. A node with a type
 * annotation, e.g. (code)source, keeps its KDL for that dialect to read.
 */
export const readNode = (node: Node, path: string, module = ""): Slot => {
  const annotation = node.getTag()
  const location = getLocation(node)
  const line = location?.start.line
  // its comment, the KDL comment above it
  const doc = docOf(node)
  const span = location && {
    start: location.start.offset,
    end: location.end.offset,
    ...(doc ? { doc: location.start.offset - doc.length } : {}),
  }
  const where = { module, path, node: node.getName() }

  if (annotation) {
    return { links: [], slots: {}, dialect: { annotation, node }, line, span, ...(doc ? { comment: doc.text } : {}) }
  }

  const slot: Slot = { links: [], slots: {}, line, span, ...(doc ? { comment: doc.text } : {}) }

  for (let link of node.getArguments()) {
    if (typeof link !== "string") {
      throw new Error("Errors.LinkNotAPath", { cause: { ...where, link } })
    }
    slot.links.push(link)
  }

  for (let entry of node.getPropertyEntries()) {
    const key = entry.getName() ?? ""
    const value = entry.getValue()
    const type = entry.getTag()

    if (value === null) {
      throw new Error("Errors.ValueNull", { cause: { ...where, slot: key } })
    }

    // a typed value, by its type's annotation, e.g. due=(date-time)"2026-11-16T09:00:00Z",
    // which boot links to its type, or by its path, e.g. (Index.Time)"…"
    slot.slots[key] = !type
      ? value
      : type.includes(".")
        ? { links: [type], slots: {}, value }
        : { links: [], slots: {}, value, annotation: type }
  }

  for (let child of node.children?.nodes ?? []) {
    const childName = child.getName()

    // its own slots only, not an object's built-in names, e.g. valueOf or constructor
    if (Object.hasOwn(slot.slots, childName)) {
      throw new Error("Errors.SlotDuplicated", {
        cause: { ...where, slot: childName },
      })
    }
    slot.slots[childName] = readNode(child, `${path}.${childName}`, module)
  }

  return slot
}

/**
 * A package's text parsed as KDL, or Errors.Invalid with its problem, e.g. a node with two
 * blocks, at its module, line and column, as boot's other problems are.
 */
const parsePackage = (text: string, module: string) => {
  try {
    return parse(text, { storeLocations: true })
  } catch (error) {
    const { message, start } = error as Error & {
      start?: { line: number; column: number }
    }
    throw new Error("Errors.Invalid", {
      cause: [
        {
          error: "Errors.KdlInvalid",
          path: module,
          ...(start ? { line: start.line, column: start.column } : {}),
          // e.g. A node can only have one children block, its place given above
          message: message.replace(/ at (\d+:\d+|end of input)$/, ""),
        },
      ],
    })
  }
}

/**
 * Reads a package's KDL text in the index dialect, the one the kernel has
 * built in. A node is a ref or slot, its values are its links, its properties
 * are its comment and value slots, and its children are its slots. A node with
 * a type annotation, e.g. (code)source, is a slot in that dialect.
 */
export const read = (text: string, module: string): Package => {
  const document = parsePackage(text, module)
  const [header, ...nodes] = document.nodes

  // the first node names the package and the modules it links,
  // e.g. package Todo "@indexes/core/index"
  if (!header || header.getName() !== "package") {
    throw new Error("Errors.PackageHeaderMissing", { cause: { module } })
  }

  const [name, ...links] = header.getArguments()

  if (typeof name !== "string") {
    throw new Error("Errors.PackageNameMissing", { cause: { module } })
  }

  const refs: Record<string, Slot> = {}

  for (let node of nodes) {
    const refName = node.getName()

    if (refName in refs) {
      throw new Error("Errors.RefDuplicated", {
        cause: { module, ref: refName },
      })
    }
    refs[refName] = readNode(node, `${name}.${refName}`, module)
  }

  const comment = docOf(header)?.text

  return {
    name,
    module,
    text,
    comment: comment === undefined ? undefined : String(comment),
    links: links.map(String),
    refs,
  }
}

/**
 * A comment as // lines, each indented, wrapped at 100 columns, ending in a newline, e.g. for a
 * node written with one above it. A line of markdown of its own, e.g. a list's item, stays one.
 */
export const commentLines = (comment: string, indent = ""): string => {
  const width = Math.max(40, 100 - indent.length - 3)
  const out: string[] = []
  for (const line of comment.split("\n")) {
    if (!line.trim() || /^\s{4}|^\s*```/.test(line)) {
      out.push(line.trimEnd())
      continue
    }
    let current = ""
    for (const word of line.split(" ")) {
      if (current && current.length + 1 + word.length > width) {
        out.push(current)
        current = word
      } else current = current ? `${current} ${word}` : word
    }
    out.push(current)
  }
  return out.map((line) => (line ? `${indent}// ${line}` : `${indent}//`)).join("\n") + "\n"
}

/**
 * Writes a slot back as KDL in the index dialect, under a name, e.g.
 * CodeDialect Index.Dialect annotation=code comment="…". A node in another
 * dialect, e.g. (code)source, is written as it was read.
 */
export const write = (name: string, slot: Slot, indent = ""): string => {
  if (slot.dialect) {
    return format(slot.dialect.node)
      .trim()
      .split("\n")
      .map((line) => indent + line.trimStart())
      .join("\n")
  }

  // a path bare, e.g. Index.Ref, any other string quoted, e.g. "1" or "true", and #true or #false
  const kdl = (value: string | number | boolean) => {
    if (typeof value === "boolean") return value ? "#true" : "#false"
    if (typeof value === "number") return String(value)
    const bare =
      /^[A-Za-z_][\w.\-]*$/.test(value) &&
      !["true", "false", "null", "inf", "nan"].includes(value)
    return bare ? value : JSON.stringify(value)
  }

  // e.g. CodeDialect Index.Dialect annotation=code comment="…", and a list's items quoted, e.g. "1"
  const parts = [name === "-" ? name : kdl(name), ...slot.links.map(kdl)]
  const children: string[] = []

  for (let [slotName, value] of Object.entries(slot.slots)) {
    // a typed value as a property with its type's annotation, e.g. at=(date-time)"2026-11-16T09:00:00Z",
    // or its path if it has none
    if (typeof value === "object" && value.value !== undefined) {
      parts.push(
        `${kdl(slotName)}=(${value.annotation ?? value.links[0]})${JSON.stringify(value.value)}`,
      )
    } else if (typeof value === "object") {
      children.push(write(slotName, value, `${indent}  `))
    } else {
      parts.push(`${kdl(slotName)}=${kdl(value)}`)
    }
  }
  // its comment as // lines above it
  const above = slot.comment === undefined ? "" : commentLines(slot.comment, indent)
  const head = above + indent + parts.join(" ")
  if (!children.length) return head

  return `${head} {\n${children.join("\n")}\n${indent}}`
}

/**
 * A value on one line, e.g. for a trace: a ref or slot by its path, a record
 * as KDL without its name, e.g. Todo.Todo id=1 done=#false, and nothing as nothing.
 */
export const inline = (
  value: Value | undefined,
  pathOf: (slot: Slot) => string | undefined,
): string => {
  if (value === undefined) return "nothing"
  if (typeof value === "boolean") return value ? "#true" : "#false"
  if (typeof value === "number") return String(value)
  if (typeof value === "string") return JSON.stringify(value)

  // a typed value with its type's annotation, e.g. (date-time)"2026-11-16T09:00:00Z", or its path
  if (value.value !== undefined) {
    return `(${value.annotation ?? value.links[0]})${JSON.stringify(value.value)}`
  }

  const path = pathOf(value)
  if (path) return path

  // a list by its length, e.g. Index.List (2), and a record as KDL without its - name
  if (value.links.includes("Index.List"))
    return `Index.List (${Object.keys(value.slots).length})`
  const text = write("-", value)
  if (text.includes("\n")) return `${value.links[0] ?? "-"} {…}`
  return text.slice(2) || "{}"
}
