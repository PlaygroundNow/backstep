#!/usr/bin/env node
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import path from "node:path"

import { boot, failureText, replayFailure } from "./boot.ts"
import type { Booted } from "./boot.ts"
import { fromData, textOf, toData } from "./code.ts"
import type { At, Data, Failure, Frame, HostCall, Sent } from "./code.ts"
import { cliHost } from "./host.ts"
import { nodeFiles } from "./node.ts"
import { inline, write } from "./read.ts"
import type { Package, Slot } from "./read.ts"

// bs check <file.kdl>                boots the file, and lists the packages it loaded and the dialects it bound
// bs <file.kdl>                      lists the file's refs
// bs <file.kdl> '<command>'          runs the command and prints its answer, e.g. 'Index.CodeDialect annotation'
// bs tick <file.kdl> [until]         rings the alarm, as an Events.Alarm event at until, or now, since the last tick
// bs serve <file.kdl> [port]         answers HTTP requests as Events.HTTP events, on port 8787 unless given
// bs replay <failure.kdl> [step]     runs a failure again and prints its trace, or the run as it was before a step
//
// A run that fails writes a failure file to .backstep/failures/ beside the program.
const [first, second, third] = process.argv.slice(2)

// an error, its details, and its stacktrace, e.g. Errors.RecordNotFound, then at Todo.Todo.toggle example/todo.kdl:70
const printError = (error: unknown) => {
  const { message, cause, stacktrace } = error as Error & { stacktrace?: At[] }
  console.error(message)

  for (let detail of Array.isArray(cause) ? cause : [cause]) {
    if (detail !== undefined) console.error(`  ${JSON.stringify(detail)}`)
  }
  for (let { code, at } of stacktrace ?? []) {
    console.error(`  at ${code} ${at === code ? "" : at}`.trimEnd())
  }
}

// writes a failed run's failure file, e.g. example/.backstep/failures/2026-11-16T09-00-02.kdl, and answers its path
// written by the program's own Run.Failure write, as code
const saveFailure = async (
  folder: string,
  booted: Booted,
  error: unknown,
  start: { command: string } | { event: Slot },
  recorded: HostCall[],
) => {
  const text = String(await failureText(booted, error, start, recorded, "cli"))

  // kept by the program's own Run.Failure save, which counts one that repeats; if that fails
  // too, the text as it is, so a failure is never lost
  let file: string
  try {
    file = String(await booted.run("Run.Failure save text: text", { names: { text } }))
  } catch {
    const failures = path.resolve(folder, ".backstep", "failures")
    file = path.join(failures, `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23)}.kdl`)
    await mkdir(failures, { recursive: true })
    await writeFile(file, text)
  }


  // Run.Failed, in the program, unless the run that failed was answering it, so it can't loop
  const answering = "event" in start && start.event.links[0] === "Run.Failed"
  if (!answering) {
    const failed: Slot = {
      links: ["Run.Failed"],
      slots: {
        file,
        error: (error as Error).message,
        at: new Date().toISOString(),
      },
    }
    const again: HostCall[] = []
    await booted
      .dispatch(failed, { recorded: again })
      .catch(async (error: unknown) => {
        if (!isFailure(error)) throw error
        printError(error)
        const file = await saveFailure(
          folder,
          booted,
          error,
          { event: failed },
          again,
        )
        console.error(`answering Run.Failed failed too, written to ${file}`)
      })
  }
  return file
}

const isFailure = (error: unknown) =>
  Boolean((error as { stacktrace?: At[] }).stacktrace)

try {
  const usage =
    "bs check|tick|serve <file.kdl> | bs <file.kdl> ['<command>'] | bs replay <failure.kdl> [step]"
  if (
    !first ||
    (["check", "tick", "serve", "replay"].includes(first) && !second)
  ) {
    throw new Error("Errors.Usage", { cause: usage })
  }

  if (first === "check") {
    const { packages, dialects } = await boot(second!, { files: nodeFiles })

    for (let { name, module } of packages.values()) {
      console.log(`package ${name} "${module}"`)
    }
    for (let [annotation, ref] of Object.entries(dialects)) {
      console.log(`dialect ${annotation} ${ref}`)
    }
    console.log("ok")
  } else if (first === "tick") {
    const folder = path.dirname(second!)
    const booted = await boot(second!, {
      files: nodeFiles,
      host: cliHost(folder),
    })

    // the alarm rings at until, or now, and last rang at the last tick, if there's been one
    const tickFile = path.join(folder, ".backstep", "tick")
    const since = await readFile(tickFile, "utf8").catch(() => undefined)
    const until = (third ? new Date(third) : new Date()).toISOString()

    const event: Slot = { links: ["Events.Alarm"], slots: { at: until } }
    if (since) event.slots.since = since.trim()

    // e.g. Scheduled.Scheduler.evt_alarm, which fires Scheduled for each record that came due
    const recorded: HostCall[] = []
    try {
      const answers = await booted.dispatch(event, { recorded })
      console.log(`alarm at ${until}, answered by ${answers.length}`)
      await writeFile(tickFile, until)
    } catch (error) {
      if (!isFailure(error)) throw error
      printError(error)
      const file = await saveFailure(folder, booted, error, { event }, recorded)
      console.error(`failure written to ${file}`)
      process.exitCode = 1
    }
  } else if (first === "serve") {
    const folder = path.dirname(second!)
    const port = Number(third ?? 8787)

    // the renderers connected to /ui/events, each sent events as they happen
    const renderers = new Set<import("node:http").ServerResponse>()

    // a package's file, by its module, e.g. example/todo.kdl
    const fileOf = (module: Data) => {
      const pkg = [...booted.packages.values()].find(
        (pkg) => pkg.module === module,
      )
      if (!pkg?.file)
        throw new Error("Errors.ModuleNotFound", { cause: { module } })
      return pkg.file
    }

    // what this host provides beyond the CLI's: its packages' text, booting and swapping
    // the program it holds, and its renderers
    const host = {
      ...cliHost(folder),
      "Index.Store.read": async ({ input }: { input: Data }) =>
        readFile(fileOf((input as Record<string, Data>).module), "utf8"),
      "Index.Store.write": async ({ input }: { input: Data }) => {
        const { module, text } = input as Record<string, Data>
        await writeFile(fileOf(module), String(text))
        return null
      },
      "Index.Program.bootWith": async ({ input }: { input: Data }) => {
        const { module, text } = input as Record<string, Data>
        await boot(second!, {
          files: nodeFiles,
          host,
          overrides: new Map([[fileOf(module), String(text)]]),
        })
        return null
      },
      // the program booted again in its place, and the event it's given dispatched in it, e.g.
      // Index.Committed, which Index.Program commit makes
      "Index.Program.reload": async ({ input }: { input: Data }) => {
        const { type, event } = input as Record<string, Data>
        booted = await boot(second!, { files: nodeFiles, host })
        const slot = fromData(event ?? {})
        if (typeof slot === "object") {
          slot.links = [String(type)]
          await booted.dispatch(slot)
        }
        console.log(`reloaded for ${type}`)
        return null
      },
      // bs serve has nowhere else to open a screen, so its page opens it in place
      "UI.Renderers.open": () => false,
      "UI.Renderers.push": ({ input }: { input: Data }) => {
        const { type, event } = input as Record<string, Data>
        const data = JSON.stringify({
          type,
          ...(event as Record<string, Data>),
        })
        for (let renderer of renderers) renderer.write(`data: ${data}\n\n`)
        return null
      },
    }
    let booted = await boot(second!, { files: nodeFiles, host })

    // the runtime for a page's views, web/runtime.js, built from runtime/client.ts as it is now,
    // so a <bs-view> can answer its actions that need nothing but the view; without esbuild, its
    // views send every action here
    await import("esbuild")
      .then(({ build }) =>
        build({
          entryPoints: [path.join(import.meta.dirname, "client.ts")],
          bundle: true,
          format: "esm",
          platform: "browser",
          target: "es2022",
          outfile: path.join(import.meta.dirname, "..", "web", "runtime.js"),
          logLevel: "warning",
        }),
      )
      .catch((error: unknown) => console.warn(`web/runtime.js not built: ${error}`))

    // each request is an Events.HTTP event, e.g. GET /todos, its JSON body as body
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = []
      for await (let chunk of request) chunks.push(chunk as Buffer)
      const text = Buffer.concat(chunks).toString()

      const url = new URL(request.url ?? "/", "http://localhost")

      // its views and the web renderer's files, for a page of any site, e.g. one with a
      // <bs-view src="https://todo.example.com/ui/Todo.Todo.view">, and a POST's preflight
      response.setHeader("access-control-allow-origin", "*")
      if (request.method === "OPTIONS") {
        response.writeHead(204, {
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type",
        })
        response.end()
        return
      }

      if (url.pathname === "/favicon.ico") {
        response.writeHead(204)
        response.end()
        return
      }

      // the web renderer's own files, e.g. /web/parts.js, its fonts, e.g. /web/fonts/fonts.css, and
      // its icons, e.g. /web/icons/cube.svg or /web/fonts/phosphor/fill/style.css. Each folder is
      // only word characters and dashes, so no path leaves web/
      const asset = url.pathname.match(
        /^\/web\/((?:(?:fonts|icons|images)(?:\/[\w-]+)*\/)?[\w-]+\.(js|css|woff2|svg))$/,
      )
      if (asset) {
        const types: Record<string, string> = {
          js: "text/javascript",
          css: "text/css",
          woff2: "font/woff2",
          svg: "image/svg+xml",
        }
        response.writeHead(200, { "content-type": types[asset[2]!]! })
        response.end(
          await readFile(path.join(import.meta.dirname, "..", "web", asset[1]!)),
        )
        return
      }

      // events for renderers, e.g. UI.Redraw after a commit, as server-sent events
      if (url.pathname === "/ui/events") {
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        })
        response.write(": connected\n\n")
        renderers.add(response)
        request.on("close", () => renderers.delete(response))
        return
      }

      // a screen's page, which draws it from /ui/<screen>.json. That, like every other request,
      // is an Events.HTTP event, which UI.Screens answers by the web renderer's protocol
      if (url.pathname.startsWith("/ui/") && !url.pathname.endsWith(".json")) {
        response.writeHead(200, { "content-type": "text/html" })
        response.end(
          await readFile(path.join(import.meta.dirname, "..", "web", "index.html")),
        )
        return
      }

      const event: Slot = {
        links: ["Events.HTTP"],
        slots: {
          method: request.method ?? "GET",
          path: url.pathname,
          query: fromData(Object.fromEntries(url.searchParams)) ?? { links: [], slots: {} },
          at: new Date().toISOString(),
        },
      }
      const body = text ? fromData(JSON.parse(text) as Data) : undefined
      if (body !== undefined) event.slots.body = body

      const respond = (status: number, data: Data) => {
        response.writeHead(status, { "content-type": "application/json" })
        response.end(JSON.stringify(data))
        console.log(`${event.slots.method} ${event.slots.path} ${status}`)
      }

      const recorded: HostCall[] = []
      try {
        const [answered] = await booted.dispatch(event, { recorded })
        if (answered === undefined) {
          return respond(404, { error: "Errors.RouteNotFound" })
        }
        respond(200, toData(answered) ?? null)
      } catch (error) {
        printError(error)
        const file = isFailure(error)
          ? await saveFailure(folder, booted, error, { event }, recorded)
          : undefined
        const { message, cause } = error as Error
        const { stacktrace } = error as Partial<Failure>
        respond(500, {
          error: message,
          cause: cause as Data,
          stacktrace: stacktrace as Data,
          failure: file,
        })
      }
    })
    server.listen(port, () =>
      console.log(`serving ${second} on http://localhost:${port}`),
    )
  } else if (first === "replay") {
    // read by the core's Run.Failure read, as code, and run again by the runtime's replay
    const core = await boot(
      path.join(import.meta.dirname, "..", "core", "index.kdl"),
      { files: nodeFiles },
    )
    const stopAt = third === undefined ? undefined : Number(third)
    const { booted, trace, stopped, error, placeOf } =
      await replayFailure(core, await readFile(second!, "utf8"), {
        stopAt,
        file: path.resolve(second!),
        files: nodeFiles,
      })
    const { pathOf } = booted

    if (error) printError(error)
    else if (!stopped) console.log("replayed without failing")

    // stopped: each frame, innermost first, the line it runs next, and its variables.
    // A block's frame stands for the frame it's in, so that frame is left out.
    let inBlock = false
    for (let frame of [...(stopped ?? [])].reverse()) {
      if (!inBlock) {
        const next = frame.lines[frame.line]
        console.log(`in ${frame.code}`)
        if (next)
          console.log(
            `  next ${textOf(next)}`,
          )
        for (let [name, value] of Object.entries(frame.variables)) {
          console.log(`  ${name} ${inline(value, pathOf)}`)
        }
      }
      inBlock = frame.block
    }

    // each line run, indented by how deep it ran, with its answer, its error, or … if it never answered
    console.log(stopped ? `\ntrace, before step ${stopAt}` : "\ntrace")
    for (let sent of trace) {
      const { step, depth, code, line, text, answer, error } = sent
      if (step === stopAt) break
      const result = error
        ? `✗ ${error}`
        : "answer" in sent
          ? `→ ${inline(answer, pathOf)}`
          : "…"
      console.log(
        `${String(step).padStart(3)}  ${"  ".repeat(depth)}${text}  ${result}  ${placeOf(code, line)}`.trimEnd(),
      )
    }
  } else if (!second) {
    const { packages } = await boot(first, { files: nodeFiles })

    // the file's own package loads first, e.g. Todo before the Index it links
    const [entry] = packages.values()
    for (let refName of Object.keys(entry!.refs)) {
      console.log(`${entry!.name}.${refName}`)
    }
  } else {
    const folder = path.dirname(first)
    const booted = await boot(first, {
      files: nodeFiles,
      host: cliHost(folder),
    })
    const { run, pathOf } = booted
    const recorded: HostCall[] = []

    try {
      const answer = await run(second, { recorded })

      // a list prints an item a line, e.g. a ref by its path, a typed value with its type,
      // e.g. (Index.Time)"…", a ref or slot as KDL under its name, e.g. Code for Index.Code,
      // and a record as -
      if (answer === undefined) {
        // nothing to print
      } else if (typeof answer === "object" && answer.value !== undefined) {
        console.log(inline(answer, pathOf))
      } else if (
        typeof answer === "object" &&
        answer.links.includes("Index.List")
      ) {
        for (let item of Object.values(answer.slots)) {
          console.log(inline(item, pathOf))
        }
      } else if (typeof answer === "object") {
        console.log(write(pathOf(answer)?.split(".").at(-1) ?? "-", answer))
      } else if (typeof answer === "boolean") {
        console.log(answer ? "#true" : "#false")
      } else {
        console.log(answer)
      }
    } catch (error) {
      if (!isFailure(error)) throw error
      printError(error)
      const file = await saveFailure(
        folder,
        booted,
        error,
        { command: second },
        recorded,
      )
      console.error(`\nfailure written to ${file}`)
      process.exitCode = 1
    }
  }
} catch (error) {
  printError(error)
  process.exitCode = 1
}
