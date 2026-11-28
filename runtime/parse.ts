import { getLocation, parse as parseKdl } from "@bgotink/kdl"
import type { Entry, Node } from "@bgotink/kdl"

import { typed } from "./builtins.ts"
import { evaluate } from "./code.ts"
import type { Context } from "./code.ts"
import { leadsTo, resolve } from "./lookup.ts"
import type { Slot, Value } from "./read.ts"

/**
 * A KDL node as a Kdl.Node record: its name, annotation, values as a list,
 * properties, children as a list of Kdl.Nodes, and line. A value with a type
 * annotation is of that type, e.g. (date-time)"…" is a time, and #null is a
 * slot linking Kdl.Null.
 */
export const nodeValue = (
  node: Node,
  types: Record<string, string>,
  // a dialect's node, e.g. a layout's, its bare words names, e.g. todo.done, not strings
  names = false,
): Slot => {
  // e.g. "Add", (date-time)"2026-11-16T09:00:00Z", or #null, and in a dialect a bare word a
  // Kdl.Name, e.g. todos in list todos
  const valueOf = (entry: Entry): Value => {
    const value = entry.getValue()
    const annotation = entry.getTag()
    if (value === null) return { links: ["Kdl.Null"], slots: {} }
    const bare = !/^[#"]/.test(entry.value.representation ?? '"')
    if (names && !annotation && typeof value === "string" && bare) {
      return { links: ["Kdl.Name"], slots: {}, value }
    }
    if (!annotation) return value
    const type = types[annotation]
    return type
      ? typed(type, value, types)
      : { links: [], slots: {}, value, annotation }
  }
  const listOf = (items: Value[]): Slot => ({
    links: ["Index.List"],
    slots: Object.fromEntries(
      items.map((item, index) => [String(index + 1), item]),
    ),
  })

  const slots: Record<string, Value> = {
    name: node.getName(),
    arguments: listOf(
      node
        .getArgumentEntries()
        .map((entry) => valueOf(entry)),
    ),
    properties: {
      links: [],
      slots: Object.fromEntries(
        node
          .getPropertyEntries()
          .map((entry) => [entry.getName() ?? "", valueOf(entry)]),
      ),
    },
    children: listOf(
      (node.children?.nodes ?? []).map((child) => nodeValue(child, types, names)),
    ),
  }
  const annotation = node.getTag()
  if (annotation) slots.annotation = annotation
  const location = getLocation(node)
  if (location) {
    slots.line = location.start.line
    // e.g. its closing brace's line, or its own for a node on one line
    slots.end = location.end.line
  }

  return { links: ["Kdl.Node"], slots, node }
}

/**
 * Runs a (parse) source's rules against nodes, the way Red's parse matches a
 * block, and answers the values its keeps kept, as a list. The nodes are a
 * dialect's node's children, e.g. a (ui)layout's, a Kdl.Node's children, or a
 * list of Kdl.Nodes. Its do and keep run code with the parse's names, on self.
 * The rules must match all of the nodes, or it fails as Errors.ParseFailed.
 */
export const parseNodes = async (
  context: Context,
  // the code slot whose source it is, e.g. Outline.Outline.parts, for traces
  code: string,
  rules: Node[],
  input: Value | undefined,
  self: Value | undefined,
  variables: Record<string, Value | undefined>,
): Promise<Slot> => {
  const { packages, types = {} } = context

  // a list's items, in order
  const itemsOf = (list: Value | undefined): Value[] =>
    typeof list === "object"
      ? Object.keys(list.slots)
          .sort((a, b) => Number(a) - Number(b))
          .map((key) => list.slots[key]!)
      : []

  // the nodes to match, as Kdl.Nodes
  const nodesOf = (value: Value | undefined): Slot[] => {
    if (typeof value !== "object") {
      throw new Error("Errors.ParseInputMissing", {
        cause: { hint: "a dialect's node, a Kdl.Node, or a list of them" },
      })
    }
    if (value.dialect) {
      return (value.dialect.node.children?.nodes ?? []).map((node) =>
        nodeValue(node, types, true),
      )
    }
    const items = value.links.includes("Kdl.Node")
      ? itemsOf(value.slots.children)
      : itemsOf(value)
    return items.filter((item): item is Slot => typeof item === "object")
  }

  const named: Record<string, Node[]> = {}
  const kept: Value[] = []

  // the node it got furthest to without matching, for Errors.ParseFailed
  let furthest: Slot | undefined
  const missed = (node: Slot | undefined) => {
    const line = (slot?: Slot) => Number(slot?.slots.line ?? 0)
    if (node && (!furthest || line(node) >= line(furthest))) furthest = node
    return -1
  }

  // code in a do or keep, run on self with the parse's names, deeper in this run
  const run = (lines: Node[]) =>
    evaluate(context, { lines, self, variables, code })

  // e.g. Index.String: a ref linking Index.Type
  const isType = (path: string) => {
    const ref = resolve(packages, path)
    return typeof ref === "object" && leadsTo(packages, ref, "Index.Type")
  }

  // whether a value is of a type, e.g. "Add" of Index.String, or a time of Index.Time
  const ofType = (value: Value, type: string) => {
    if (typeof value === "string") return type === "Index.String"
    if (typeof value === "number") return type === "Index.Number"
    if (typeof value === "boolean") return type === "Index.Boolean"
    return leadsTo(packages, value, type)
  }

  // matches rules in order from a position in nodes, and answers the position after them, or -1
  const sequence = async (
    rules: Node[],
    nodes: Slot[],
    at: number,
  ): Promise<number> => {
    for (let rule of rules) {
      at = await one(rule, nodes, at)
      if (at < 0) return -1
    }
    return at
  }

  // tries rules, and puts back what they kept if they don't match
  const attempt = async (rules: Node[], nodes: Slot[], at: number) => {
    const keeping = kept.length
    const next = await sequence(rules, nodes, at)
    if (next < 0) kept.length = keeping
    return next
  }

  // matches one rule from a position, and answers the position after it, or -1
  const one = async (
    rule: Node,
    nodes: Slot[],
    at: number,
  ): Promise<number> => {
    const name = rule.getName()
    const inner = rule.children?.nodes ?? []

    // e.g. rule part { … }: named for use part, matching nothing itself
    if (name === "rule") {
      named[String(rule.getArgument(0))] = inner
      return at
    }
    if (name === "use") {
      const rules = named[String(rule.getArgument(0))]
      if (!rules) {
        throw new Error("Errors.ParseRuleNotFound", {
          cause: { rule: rule.getArgument(0) },
        })
      }
      return attempt(rules, nodes, at)
    }

    // some once or more, any as many times as it can, opt once if it can
    if (name === "some" || name === "any") {
      let times = 0
      while (true) {
        const next = await attempt(inner, nodes, at)
        if (next < 0 || next === at) break
        at = next
        times++
      }
      return name === "some" && times === 0 ? -1 : at
    }
    if (name === "opt") {
      const next = await attempt(inner, nodes, at)
      return next < 0 ? at : next
    }
    // group matches its rules in order, as one rule, e.g. one of one-of's
    if (name === "group") return attempt(inner, nodes, at)

    // not matches, moving nowhere, where its rules don't
    if (name === "not") {
      const keeping = kept.length
      const next = await sequence(inner, nodes, at)
      kept.length = keeping
      return next < 0 ? at : missed(nodes[at])
    }

    if (name === "one-of") {
      for (let alternative of inner) {
        const next = await attempt([alternative], nodes, at)
        if (next >= 0) return next
      }
      return -1
    }
    if (name === "end") return at === nodes.length ? at : missed(nodes[at])

    // e.g. do { … } and keep b.name, which match nothing themselves
    if (name === "do") {
      await run(inner)
      return at
    }
    if (name === "keep") {
      const [value] = rule.getArguments()
      const answer = inner.length
        ? await run(inner)
        : typeof value === "string"
          ? await run(parseKdl(value).nodes)
          : (value ?? undefined)
      if (answer !== undefined) kept.push(answer)
      return at
    }

    // a node: by its name, e.g. button, a pattern, e.g. on-* or *:, where * is any text, or any, skip
    const node = nodes[at]
    if (!node) return missed(nodes[nodes.length - 1])
    const nodeName = String(node.slots.name)
    const pattern = new RegExp(
      `^${name
        .split("*")
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*")}$`,
    )
    if (name !== "skip" && !pattern.test(nodeName)) return missed(node)

    // its values, each a type, e.g. Index.String, skip for any one, or a value to equal.
    // They're all of its values, unless the last is ..., or the rule is skip with none.
    const values = itemsOf(node.slots.arguments)
    const wantedValues = rule.getArguments()
    const more = wantedValues.at(-1) === "..."
    if (more) wantedValues.pop()

    const counted = name === "skip" && !wantedValues.length
    if (!counted && !more && values.length !== wantedValues.length) {
      return missed(node)
    }

    for (let [index, wanted] of wantedValues.entries()) {
      const value = values[index]
      if (value === undefined) return missed(node)
      if (wanted === "skip") continue

      const matches =
        typeof wanted === "string" && isType(wanted)
          ? ofType(value, wanted)
          : value === wanted
      if (!matches) return missed(node)
    }

    // properties=#false: a node with none, e.g. x: y alone, so x: n >= 2, KDL's property > on
    // a line that sends nothing, doesn't match
    const properties = node.slots.properties
    if (
      rule.getProperty("properties") === false &&
      typeof properties === "object" &&
      Object.keys(properties.slots).length
    ) {
      return missed(node)
    }

    // e.g. as=b, for the rules and code after it
    const as = rule.getProperty("as")
    if (typeof as === "string") variables[as] = node

    // its children: into matches the node's children, and do and keep run
    for (let child of inner) {
      if (child.getName() === "into") {
        const children = nodesOf(node)
        const end = await sequence(child.children?.nodes ?? [], children, 0)
        if (end !== children.length) {
          return end < 0 ? -1 : missed(children[end])
        }
      } else if (child.getName() === "do" || child.getName() === "keep") {
        await one(child, nodes, at)
      } else {
        throw new Error("Errors.ParseRuleInvalid", {
          cause: { rule: child.getName(), hint: "into, do or keep" },
        })
      }
    }
    return at + 1
  }

  const nodes = nodesOf(input)
  const end = await sequence(rules, nodes, 0)

  if (end !== nodes.length) {
    // the node it got furthest to, e.g. a line inside a block rather than the block's
    const stopped = end >= 0 ? nodes[end] : undefined
    const lineOf = (node?: Slot) => Number(node?.slots.line ?? 0)
    const failed =
      stopped && lineOf(stopped) >= lineOf(furthest) ? stopped : furthest
    throw new Error("Errors.ParseFailed", {
      cause: {
        code,
        node: failed?.slots.name,
        line: failed?.slots.line,
      },
    })
  }

  return {
    links: ["Index.List"],
    slots: Object.fromEntries(
      kept.map((value, index) => [String(index + 1), value]),
    ),
  }
}
