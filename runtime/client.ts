// The runtime in a client, e.g. a web page's <bs-view>. It boots a program from its packages'
// text, as /bs/packages answers them, to run a view's actions where it's drawn. It has no host
// functions, so an action that reaches for one, e.g. its data, a commit or a file, fails here,
// and its client sends it to the program instead. It answers an action that needs nothing but
// the view, e.g. a hover or a tree opened, at once. Bundled for the web as web/runtime.js.

import { boot } from "./boot.ts"
import { fromData, toData } from "./code.ts"
import type { Data } from "./code.ts"

/** A program run in the client: its views' actions answered as UI.Acted is, as JSON-like data. */
export const local = async (entry: string, texts: Record<string, string>) => {
  const booted = await boot(entry, { texts: new Map(Object.entries(texts)) })
  return {
    // a UI.Acted event, e.g. { screen, action, state, bindings, modifiers, at }: the UI.Screen
    // it answers, or a failure, e.g. Errors.HostFunctionMissing, for the program to take it
    act: async (event: Record<string, Data>) => {
      const slot = fromData(event)
      if (typeof slot !== "object") throw new Error("Errors.EventInvalid")
      slot.links = ["UI.Acted"]
      const [answer] = await booted.dispatch(slot)
      return toData(answer)
    },
  }
}
