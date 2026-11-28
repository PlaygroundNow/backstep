import type { Package, Slot, Value } from "./read.ts"

/** The loaded packages, by name, e.g. Index or Todo. */
export type Packages = Map<string, Package>

/**
 * A slot by name the way code reads it. It works like lookup, except for a
 * record, a slot that's no ref's or slot's in the index, e.g. a todo or an
 * event. A record doesn't read through to a slot its ref only declares, e.g.
 * Todo.Todo.due's Sql.Timestamp. A row that doesn't set it answers nothing.
 * Values and code still read through.
 */
export const field = (
  packages: Packages,
  paths: Map<Slot, string>,
  slot: Slot,
  name: string,
): Value | undefined => {
  const found = lookup(packages, slot, name)
  if (paths.has(slot) || Object.hasOwn(slot.slots, name) || typeof found !== "object")
    return found
  return leadsTo(packages, found, "Index.Code") ? found : undefined
}

/**
 * A slot by name: its own first, then each link's, left to right,
 * depth-first, and the first match wins. Answers undefined if none has it.
 */
export const lookup = (
  packages: Packages,
  slot: Slot,
  name: string,
): Value | undefined => {
  const seen = new Set<Slot>()

  const walk = (current: Slot): Value | undefined => {
    if (seen.has(current)) return undefined
    seen.add(current)

    // its own slots only, not an object's built-in names, e.g. valueOf
    if (Object.hasOwn(current.slots, name)) return current.slots[name]

    for (let link of current.links) {
      const target = resolve(packages, link)
      if (!target || typeof target !== "object") continue

      const found = walk(target)
      if (found !== undefined) return found
    }

    return undefined
  }

  return walk(slot)
}

// paths are split on every lookup through a link, so each is split once
const splits = new Map<string, string[]>()

const split = (path: string): string[] => {
  let parts = splits.get(path)
  if (!parts) splits.set(path, (parts = path.split(".")))
  return parts
}

/**
 * A path's ref, slot or value, e.g. Index.Code or Index.CodeDialect.annotation,
 * each step after the ref looked up through links. Answers undefined if the
 * path leads nowhere.
 */
export const resolve = (
  packages: Packages,
  path: string,
): Value | undefined => {
  const [packageName, refName, ...slotNames] = split(path)
  const ref = packages.get(packageName ?? "")?.refs[refName ?? ""]
  if (!ref) return undefined

  let current: Value = ref

  for (let slotName of slotNames) {
    if (typeof current !== "object") return undefined

    const next = lookup(packages, current, slotName)
    if (next === undefined) return undefined
    current = next
  }

  return current
}

/** Whether a slot's links reach a path, directly or through what they link. */
export const leadsTo = (
  packages: Packages,
  slot: Slot,
  path: string,
): boolean => {
  const target = resolve(packages, path)
  const seen = new Set<Slot>()

  const walk = (current: Slot): boolean => {
    if (current === target) return true
    if (seen.has(current)) return false
    seen.add(current)

    return current.links.some((link) => {
      const next = resolve(packages, link)
      return typeof next === "object" && walk(next)
    })
  }

  return walk(slot)
}
