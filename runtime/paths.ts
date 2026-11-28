// file paths without Node, so the runtime runs in JavaScriptCore too: POSIX paths, e.g.
// /Users/me/backstep/core/index.kdl

/** A path's folder, e.g. /a/b for /a/b/c.kdl. */
export const dirname = (file: string) => {
  const slash = file.lastIndexOf("/")
  return slash <= 0 ? (file.startsWith("/") ? "/" : ".") : file.slice(0, slash)
}

/** Paths joined and resolved from the last absolute one, its . and .. taken out, e.g. /a/c for /a/b, ../c. */
export const resolvePath = (...parts: string[]) => {
  const start = parts.findLastIndex((part) => part.startsWith("/"))
  const segments: string[] = []

  for (let part of parts.slice(Math.max(start, 0))) {
    for (let segment of part.split("/")) {
      if (segment === "" || segment === ".") continue
      if (segment === "..") segments.pop()
      else segments.push(segment)
    }
  }
  return `${start === -1 ? "" : "/"}${segments.join("/")}`
}

/** The path from one folder to a file, e.g. example/todo.kdl from /a to /a/example/todo.kdl. */
export const relativePath = (from: string, to: string) => {
  const fromSegments = resolvePath(from).split("/").filter(Boolean)
  const toSegments = resolvePath(to).split("/").filter(Boolean)
  let same = 0
  while (
    same < fromSegments.length &&
    fromSegments[same] === toSegments[same]
  ) {
    same++
  }
  return [
    ...fromSegments.slice(same).map(() => ".."),
    ...toSegments.slice(same),
  ].join("/")
}
