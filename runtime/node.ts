import { readFile } from "node:fs/promises"
import path from "node:path"

import type { Files } from "./boot.ts"

/** Where boot reads packages from under Node: files on disk, the core beside the runtime. */
export const nodeFiles: Files = {
  read: (file) => readFile(file, "utf8").catch(() => undefined),
  core: path.join(import.meta.dirname, "..", "core"),
  cwd: process.cwd(),
}
