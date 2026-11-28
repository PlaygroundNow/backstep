/**
 * KDL's tokens, for highlighting code the same in every editor. Each has a kind and where it is,
 * from and to, as offsets into the text in UTF-16 code units, as JavaScript and NSString count
 * them. The kinds are node, a node's name, e.g. row or let in code, but a path, e.g. Ref in
 * Ref new or Todo.Todo in code, or a ref's name, which is path; annotation, e.g. (ui);
 * property, a property's name, or a keyword, e.g. at: in code; path, e.g. Index.String; bound,
 * a bare word where a value goes, e.g. todo.title; string; number; keyword, e.g. #true; brace,
 * { } and ;; operator, = and \; and comment, /- too. A bare word after a value, a message, is
 * left plain. The web editor's tokenizer in web/parts.js reads it the same way, line by line.
 */
export type Token = { from: number; to: number; kind: string }

/**
 * A line's first word's kind: path for a capitalized one, e.g. Ref in Ref new; bound for a name
 * a message is sent to in code, e.g. answers in answers add: answer, or one with a dot, e.g.
 * answers.first, but not a keyword, e.g. let or if:; else node, e.g. row or let. The web
 * editor's tokenizer asks the same.
 */
export const nodeKind = (word: string, rest: string) =>
  /^[A-Z]/.test(word)
    ? "path"
    : /^(let|return|next|break)$|:$/.test(word)
      ? "node"
      : word === "self" || word.includes(".") || /^\s+[^\s(){}[\]\\/";=#]+:(\s|$)/.test(rest)
        ? "bound"
        : "node"

/**
 * What a /- comments out, as it's read: a node, its children too, an entry, a value or a
 * property, or a children block, and how deep in braces it is. Every token in it is a comment.
 */
export type Dash = { kind: "node" | "entry" | "block"; depth: number; equals?: boolean }

/** What a /- comments out, by where it is and what follows it, e.g. { for a children block */
export const slashdash = (atNode: boolean, rest: string): Dash => ({
  kind: /^\s*\{/.test(rest) ? "block" : atNode ? "node" : "entry",
  depth: 0,
})

/**
 * What's still commented out after a token in it, by the token's kind and text and what follows
 * it on its line, or nothing once it's ended: a node at the brace closing its children or a ;,
 * a block at its brace closing, and an entry after its value, or a property's.
 */
export const dashed = (dash: Dash, kind: string, text: string, rest: string): Dash | undefined => {
  if (kind === "brace") {
    if (text === "{") return { ...dash, depth: dash.depth + 1 }
    if (text === "}") {
      const depth = dash.depth - 1
      return depth <= 0 && dash.kind !== "entry" ? undefined : { ...dash, depth }
    }
    if (text === ";" && dash.depth === 0) return undefined
    return dash
  }
  if (dash.kind !== "entry" || kind === "annotation" || kind === "comment") return dash
  if (kind === "operator" && text === "=") return { ...dash, equals: true }
  // a property's name, then its value after =
  if (/^\s*=/.test(rest)) return dash
  return undefined
}

export const kdlTokens = (text: string): Token[] => {
  const tokens: Token[] = []
  // a /* comment's depth, a """ string, a line continued by \, and a value after =
  let comment = 0
  let multiline = false
  let continued = false
  let value = false
  // what a /- comments out, as it's read: a node to its end, its children too, an entry, or a
  // children block, each token of it a comment
  let dash: Dash | undefined

  let offset = 0
  for (let line of text.split("\n")) {
    // a node starts a line, unless the line before ended in \, and a bare word after a value is
    // a message, e.g. open in todos open
    let node = !continued
    let afterValue = false
    // a node commented out ends with its line, unless its children are still open
    if (dash?.kind === "node" && dash.depth === 0 && !continued) dash = undefined
    continued = false
    let at = 0
    const push = (kind: string, from: number) => {
      if (at <= from) return
      if (dash) {
        tokens.push({ from: offset + from, to: offset + at, kind: "comment" })
        dash = dashed(dash, kind, line.slice(from, at), line.slice(at))
      } else tokens.push({ from: offset + from, to: offset + at, kind })
    }
    const match = (pattern: RegExp) => {
      pattern.lastIndex = at
      const found = pattern.exec(line)
      if (found) at = pattern.lastIndex
      return found
    }

    while (at < line.length) {
      const from = at
      if (multiline) {
        const end = line.indexOf('"""', at)
        if (end >= 0) {
          at = end + 3
          multiline = false
        } else at = line.length
        push("string", from)
        continue
      }
      if (comment) {
        while (at < line.length) {
          if (line.startsWith("/*", at)) {
            comment++
            at += 2
          } else if (line.startsWith("*/", at)) {
            at += 2
            if (--comment === 0) break
          } else at++
        }
        push("comment", from)
        continue
      }
      if (match(/\s+/y)) continue
      if (line.startsWith("//", at)) {
        at = line.length
        push("comment", from)
        continue
      }
      if (line.startsWith("/*", at)) {
        comment = 1
        at += 2
        push("comment", from)
        continue
      }
      if (line.startsWith("/-", at)) {
        at += 2
        push("comment", from)
        dash = slashdash(node, line.slice(at))
        continue
      }
      if (line.startsWith('"""', at)) {
        multiline = true
        node = false
        at += 3
        push("string", from)
        continue
      }

      // a string, raw too, e.g. #"…"#
      const raw = match(/(#+)"/y)
      if (raw || line[at] === '"') {
        if (raw) {
          const end = line.indexOf(`"${raw[1]}`, at)
          at = end < 0 ? line.length : end + raw[1]!.length + 1
        } else {
          at++
          let escaped = false
          while (at < line.length) {
            const ch = line[at++]
            if (ch === '"' && !escaped) break
            escaped = !escaped && ch === "\\"
          }
        }
        node = false
        afterValue = true
        push("string", from)
        continue
      }
      if (match(/\([^)]*\)/y)) {
        push("annotation", from)
        continue
      }
      if (match(/#(true|false|null|inf|-inf|nan)\b/y)) {
        node = false
        afterValue = true
        push("keyword", from)
        continue
      }
      if (match(/[{};]/y)) {
        node = true
        afterValue = false
        push("brace", from)
        continue
      }
      if (line[at] === "\\") {
        at++
        continued = true
        push("operator", from)
        continue
      }
      if (line[at] === "=") {
        at++
        value = true
        afterValue = false
        push("operator", from)
        continue
      }
      if (match(/[+-]?\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?/y)) {
        node = false
        afterValue = true
        push("number", from)
        continue
      }

      // a word: a node's name, a property's or a keyword, a path, a name, or a message
      const word = match(/[^\s(){}[\]\\/";=#]+/y)
      if (!word) {
        at++
        continue
      }
      const [wasNode, wasValue, wasAfterValue] = [node, value, afterValue]
      node = value = false
      afterValue = true
      // a node's name, a value after it but let's, return's or a keyword's, e.g. if:, or a
      // path, e.g. Ref in Ref new, a ref's name, or a frame's code in a debugger's call stack,
      // or in code, a name a message is sent to, e.g. answers in answers add: answer or
      // answers.first, which is bound
      if (wasNode) {
        if (/^(let|return)$|.:$/.test(word[0])) afterValue = false
        push(nodeKind(word[0], line.slice(at)), from)
      }
      // an operator, e.g. + or is, a value after it
      else if (/^([-+*%<>]|is|isNot|over)$/.test(word[0])) afterValue = false
      else if (line[at] === "=") {
        afterValue = false
        push("property", from)
      } else if (word[0].length > 1 && word[0].endsWith(":")) {
        afterValue = false
        push("property", from)
      } else if (/^[A-Z]/.test(word[0])) push("path", from)
      else if (wasValue || !wasAfterValue) push("bound", from)
      // a message commented out, too
      else if (dash) push("bound", from)
    }
    offset += line.length + 1
  }
  return tokens
}
