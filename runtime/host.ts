import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { SQLInputValue } from "node:sqlite"

import type { Data, Host } from "./code.ts"

type Record = { [key: string]: Data }

/**
 * The CLI's host: a SQLite file in .backstep/ beside the program, e.g.
 * example/.backstep/data.sqlite, for Sql.Database.exec, failure files in
 * .backstep/failures/ for Run.Failures, the viewer's UI.Preferences in
 * ~/.backstep/preferences.json, fetch for Host.Http, and the environment's variables for
 * Host.Secrets.
 */
const preferencesFile = path.join(os.homedir(), ".backstep", "preferences.json")
const readPreferences = (): Record => {
  try {
    return JSON.parse(readFileSync(preferencesFile, "utf8")) as Record
  } catch {
    return {}
  }
}

export const cliHost = (folder: string): Host => {
  mkdirSync(path.join(folder, ".backstep"), { recursive: true })
  const database = new DatabaseSync(
    path.join(folder, ".backstep", "data.sqlite"),
  )
  const failures = path.resolve(folder, ".backstep", "failures")
  // a failure file's path by its name, never outside the folder
  const failure = (name: Data) => path.join(failures, path.basename(String(name)))

  return {
    // the program's failure files, each by its name: Run.Failure save does the rest as code
    "Run.Failures.list": () =>
      existsSync(failures)
        ? readdirSync(failures).filter((name) => name.endsWith(".kdl")).sort().reverse()
        : [],
    "Run.Failures.read": ({ input }) => {
      const { name, limit } = input as Record
      const file = failure(name)
      if (!existsSync(file)) return null
      if (limit === undefined) return readFileSync(file, "utf8")
      const handle = openSync(file, "r")
      const buffer = Buffer.alloc(Number(limit))
      const read = readSync(handle, buffer, 0, buffer.length, 0)
      closeSync(handle)
      return buffer.subarray(0, read).toString("utf8")
    },
    "Run.Failures.write": ({ input }) => {
      const { name, text } = input as Record
      mkdirSync(failures, { recursive: true })
      writeFileSync(failure(name), String(text))
      return failure(name)
    },
    "Run.Failures.remove": ({ input }) => {
      rmSync(failure((input as Record).name), { force: true })
      return null
    },

    // the viewer's preferences, e.g. appearance=dark, kept for every program the viewer runs; the
    // index reads them over a screen's theme, so the host knows none of their names
    "UI.Preferences.read": () => readPreferences(),
    "UI.Preferences.write": ({ input }) => {
      const { name, value } = input as Record
      const preferences = readPreferences()
      if (value === undefined || value === null) delete preferences[String(name)]
      else preferences[String(name)] = value
      mkdirSync(path.dirname(preferencesFile), { recursive: true })
      writeFileSync(preferencesFile, JSON.stringify(preferences, null, 2))
      return null
    },

    // e.g. sql: "select id, data from \"Todo.Todo\" where id = ?1" values: 1. It answers its rows, as
    // objects. Its ?1, ?2 and so on are its values in order, one value or a list of them
    "Sql.Database.exec": ({ input }) => {
      const { sql, values: given } = input as Record
      const values = (
        Array.isArray(given) ? given : given === undefined ? [] : [given]
      ).map(
        (value) =>
          (typeof value === "boolean" ? Number(value) : value) as SQLInputValue,
      )

      const rows = database.prepare(String(sql)).all(...values)
      return rows.map((row) => ({ ...row }) as Record)
    },

    // a request to another server, e.g. Twilio's, answering its status and body as text
    "Host.Http.fetch": async ({ input }) => {
      const { url, method, headers, body } = input as Record
      const response = await fetch(String(url), {
        method: method === undefined ? "GET" : String(method),
        headers: (headers ?? {}) as globalThis.Record<string, string>,
        body: body === undefined ? undefined : String(body),
      }).catch((error: Error) => {
        throw new Error("Host.FetchFailed", {
          cause: { url, message: error.message },
        })
      })
      return { status: response.status, body: await response.text() }
    },

    // a secret by name: the environment's variable, e.g. TWILIO_AUTH_TOKEN, or nothing if it's
    // unset or empty
    "Host.Secrets.read": ({ input }) =>
      process.env[String((input as Record).name)] || undefined,
  }
}
