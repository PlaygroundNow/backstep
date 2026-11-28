// the runtime for a host that embeds it, e.g. the Swift package in JavaScriptCore: one
// global, Backstep, whose boot reads files and calls host functions through the host's
// own globals, __bsRead and __bsHost, and answers data as JSON, so the host never
// handles a Slot

import { boot, failureText } from "./boot.ts"
import { kdlText } from "./builtins.ts"
import { fromData, toData } from "./code.ts"
import type { Data, Host, HostCall } from "./code.ts"
import type { Slot } from "./read.ts"
import { sha256 } from "./sha256.ts"

declare const __bsRead: (file: string) => string | undefined
// answers the host function's answer as JSON, or rejects with { message, cause }
declare const __bsHost: (
  code: string,
  self: string,
  input: string,
) => Promise<string>

// an error as JSON, e.g. {"message":"Errors.RecordNotFound","cause":{…},"stacktrace":[…]},
// with its failure file if it failed in a run: where it was kept, or else its text, for the host
// to keep
const errorJson = (error: unknown, failure?: string, file?: string) => {
  const { message, cause, stacktrace } = error as Error & {
    stacktrace?: unknown
  }
  return JSON.stringify({ message, cause, stacktrace, failure, file })
}

const embedded = {
  /**
   * Boots a package file, with its core at core and a relative entry from cwd.
   * The host provides each code slot in hostPaths, e.g. Sql.Database.exec.
   * Overrides, texts by file, replace their files', e.g. to check a commit
   * boots. Given texts instead, by module, e.g. as /bs/packages answers them,
   * it boots a program from those, with entry as its module, for a client to
   * run its views' own code in, without files. Answers the program: run and
   * dispatch, each answering JSON or rejecting with an error's, and its
   * packages.
   */
  boot: async (
    entry: string,
    options: {
      core: string
      cwd: string
      hostPaths: string[]
      overrides?: Record<string, string>
      texts?: Record<string, string>
      from?: string
    },
  ) => {
    const host: Host = Object.fromEntries(
      options.hostPaths.map((code) => [
        code,
        async ({ self, input }) => {
          try {
            return JSON.parse(
              await __bsHost(code, self, JSON.stringify(input ?? null)),
            ) as Data
          } catch (error) {
            const { message, cause } = error as {
              message: string
              cause?: Data
            }
            throw new Error(message, { cause })
          }
        },
      ]),
    )

    const booted = await boot(
      entry,
      options.texts
        ? { host, texts: new Map(Object.entries(options.texts)) }
        : {
            host,
            files: {
              read: async (file) => __bsRead(file) ?? undefined,
              core: options.core,
              cwd: options.cwd,
            },
            overrides: new Map(Object.entries(options.overrides ?? {})),
          },
    ).catch((error) => {
      throw errorJson(error)
    })

    // a failed run's error, with its failure file's text if it failed running code
    const failed = async (
      error: unknown,
      start: { command: string } | { event: Slot },
      recorded: HostCall[],
    ) => {
      // a copy booted from texts, e.g. a client's, fails whenever it reaches a host function, and
      // its client sends the action to the program, which writes its own if it fails there too.
      // So it writes none, since hashing every package for one cost most of a click
      if (options.texts || !(error as { stacktrace?: unknown }).stacktrace)
        return errorJson(error)
      const text = await failureText(
        booted,
        error,
        start,
        recorded,
        options.from ?? "host",
      ).catch(() => undefined)
      if (text === undefined) return errorJson(error)
      // kept by the program's own Run.Failure save, which counts one that repeats; if that
      // fails, its text, for the host to keep as it is
      try {
        const file = await booted.run("Run.Failure save text: text", { names: { text } })
        return errorJson(error, undefined, String(file))
      } catch {
        return errorJson(error, text)
      }
    }

    return {
      // e.g. Todo.Todo open, its names as JSON, e.g. {"text":"…"}
      run: async (command: string, names?: string) => {
        const recorded: HostCall[] = []
        try {
          const parsed = names
            ? (JSON.parse(names) as Record<string, Data>)
            : {}
          const answer = await booted.run(command, {
            recorded,
            names: Object.fromEntries(
              Object.entries(parsed ?? {}).map(([name, data]) => [
                name,
                fromData(data),
              ]),
            ),
          })
          return JSON.stringify(toData(answer) ?? null)
        } catch (error) {
          throw await failed(error, { command }, recorded)
        }
      },

      // an event as JSON, its type, e.g. Events.HTTP, and its slots: answers its answers
      dispatch: async (type: string, event: string) => {
        const value = fromData(JSON.parse(event) as Data)
        const slot: Slot =
          typeof value === "object" ? value : { links: [], slots: {} }
        slot.links = [type]
        const recorded: HostCall[] = []
        try {
          const answers = await booted.dispatch(slot, { recorded })
          return JSON.stringify(answers.map(toData))
        } catch (error) {
          throw await failed(error, { event: slot }, recorded)
        }
      },

      // each package's name, module and file, and the hash of the text it booted with
      packages: () =>
        JSON.stringify(
          [...booted.packages.values()].map(({ name, module, file, text }) => ({
            name,
            module,
            file,
            // as Index.String sha256 hashes it
            hash: `sha256:${sha256(kdlText(text))}`,
          })),
        ),
    }
  },
}

;(globalThis as { Backstep?: unknown }).Backstep = embedded
