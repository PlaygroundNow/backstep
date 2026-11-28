# The launcher

The launcher is Backstep without a terminal. It keeps your programs running, and puts an icon in the menu bar to reach them. [plan.md](plan.md) is the plan for Backstep itself.

## Why

Without the launcher, a program only runs while `bs serve` runs in a terminal. An edit made outside the browser isn't picked up until you serve it again, and scheduled events only fire when someone runs `bs tick`.

A program should be live the way a document is open: always there, and always the text you last saved.

## The launcher is a Backstep program

Everything the launcher does and shows is refs and slots in a package, [launcher.kdl](../launcher/launcher.kdl). Swift only carries events and provides capabilities. What to watch, what a save does, when the alarm rings and what's in the menu are all code in the index, so you edit them live in the browser and replay them from failure files like any program.

The Mac app is a host, written in Swift. It runs the runtime in JavaScriptCore, and answers the code slots with no source that the launcher's packages declare.

[swift/](../swift/) is Backstep for Swift, a package any app can embed. `Program` boots a program, `Programs` runs several by name, and `Server` serves them. The launcher's app, [launcher/macos/](../launcher/macos/), adds the desktop's capabilities and draws the tray.

There are two apps in one bundle:

- **Backstep.app** is the browser, a Dock app. It opens to the launcher's home screen to choose a project, and draws each program's screens natively.
- **Backstep Service** lives inside it and keeps the runtime alive. It boots and serves the programs and draws the tray. It starts at login, and launchd restarts it if it crashes.

The browser talks to the service over the same HTTP the web renderer uses. Quitting the browser leaves every program running.

Each project is a program of its own, in a JavaScriptCore context of its own, so one that fails to boot or runs away doesn't touch the others.

## As live as a project

The launcher is the first project the service runs, and nothing about it is fixed in the app.

- **It reads its packages from where it's pointed**, like this repo. The copy bundled in the app is only where a new install starts.
- **You open it in the browser like any project.** A commit, or a save from another editor, reloads it in place.
- **A reload loses nothing it holds.** Its projects are records in its database, and the host keeps what it runs, watches and serves by name across a reload.
- **An edit to the core reaches every program that loads it.** Saving `core/ui.kdl` commits it to each program that includes it, the launcher among them.
- **You debug it like any project.** A launcher run that fails writes a failure file, which the menu shows and the browser replays.

## A desktop protocol, in the index

The menu bar is drawn by a protocol of its own, `Desktop`, in [desktop.kdl](../launcher/desktop.kdl). A tray's menu is items, dividers and submenus, rebuilt each time it opens, so it isn't the ui dialect.

Every desktop has the same few things, so the protocol is generic:

| | macOS | Windows | Linux |
| --- | --- | --- | --- |
| tray | `NSStatusItem` | `Shell_NotifyIcon` | StatusNotifierItem |
| menu | `NSMenu` | a popup menu | DBusMenu |
| notification | `UNUserNotificationCenter` | toast | `org.freedesktop.Notifications` |
| starts at login | `SMAppService` | a Run key | an XDG autostart file |

A menu is a slot in the `menu` dialect. It has `item`, with its label and an `on-choose` handler; `menu`, a submenu; `divider`; and `for:`, its entries for each value:

```kdl
(menu)menu {
  for: project in: projects {
    menu project.name {
      item "Open in browser" {
        on-choose {
          Launcher.Project open name: project.name
        }
      }
    }
  }
  divider
  item "Quit"
}
```

Opening the menu is an event, `Desktop.MenuOpened`, and choosing an item is another, `Desktop.ItemChosen`. Since a menu is built each time it opens, it's always the launcher's current text.

## What the host provides

Each capability is a code slot with no source, in [core/host.kdl](../core/host.kdl) or [desktop.kdl](../launcher/desktop.kdl):

| Ref | Calls | On macOS |
| --- | --- | --- |
| `Desktop.Tray` | `update` | `NSStatusItem` |
| `Desktop.Notifications` | `send` | `UNUserNotificationCenter` |
| `Desktop.Login` | `register`, `unregister` | `SMAppService` |
| `Desktop.Window` | `open` | the browser app, by a `backstep:` link |
| `Desktop.Workspace` | `open`, `choose` | `NSWorkspace` and a file picker |
| `Host.Folder` | `watch`, `list`, `read` | FSEvents and `FileManager` |
| `Host.Program` | `boot`, `dispatch`, `run`, `stop`, `running` | a JavaScriptCore context per program |
| `Host.Server` | `listen`, `route` | Network.framework |
| `Host.Alarm` | `every` | a timer |
| `Sql.Database` | `exec` | SQLite |
| `Run.Failures` | `list`, `read`, `write`, `remove` | a program's `.backstep/failures/` |
| `Host.Http` | `fetch` | `URLSession` |
| `Host.Secrets` | `read` | the environment's variables, later the Keychain |
| `Index.Store` | `read`, `write` | the packages' files |

`Desktop` is what every desktop provides, and `Host` what any host can, a server's too. [core/host.kdl](../core/host.kdl) is the guide to writing a host: `Host.Embedding` is what every host does, and each capability lists its host functions, e.g. `Host.Packages` for commits. `Host.Platform.macos` links what this app provides. A program could be checked against its host before it runs. Until then, a call the host lacks fails as `Errors.HostFunctionMissing`.

## Notifications

What notifies whom is code. A program says which events notify which users with an event slot, like any other. A failed run is an event too, `Run.Failed`, so a program can answer its own failures.

A program sends a notification, and the launcher decides where it goes: this Mac, the user's other devices, or nowhere. That needs users on a host first.

## Not in the index

A few things have to exist before any of this runs:

- the runtime, the host functions and the drawing, in JavaScript and Swift
- the bundled launcher, which a new install starts from
- a way back: the menu always ends with items the host adds itself, like the launcher's latest failure and Quit, so a launcher that breaks its own menu can still be fixed

## Running it

```sh
npm run bundle                    # the runtime as one script, for Swift
cd launcher/macos
swift run BackstepService --source ~/Documents/self/backstep   # the service, live from this repo
swift run BackstepBrowser                                      # the browser
./build.sh && open build/Backstep.app                          # or the app, with everything bundled
```

The launcher's database is `~/Library/Application Support/Backstep/data.sqlite`. Each project's is in `.backstep/` beside its entry. `swift/.build/debug/bs-swift <file.kdl> '<command>'` runs a command in JavaScriptCore, as `bs` does in Node.

## Milestones

1. **Done: the runtime without Node.** The runtime reads files through its host, so the same runtime runs under Node and JavaScriptCore.
2. **Done: the Swift host.** [swift/](../swift/) runs a program in JavaScriptCore, its host functions Swift callouts.
3. **Done: the service.** It runs programs by name, serves them, watches their folders and rings their alarms. The launcher's code does the rest.
4. **Done: the desktop protocol, on macOS.** The tray's menu lists each program, opens its browser or its failures, and adds and removes projects.
5. **Started: the launcher live.** Saving `launcher.kdl` or the core reloads the launcher in place. A failed run badges the tray, and the Failures menu replays it.
6. **Started: the native browser.** `BackstepUI` draws screens in SwiftUI, each part the platform's own control.
   1. **Done:** today's parts, native.
   2. **Done:** code in an `NSTextView`, with line numbers and highlighting.
   3. **Done:** themes in the index, `UI.Theme` and `Browser.Theme`, for both renderers.
   4. The browser ported from v2's editor: [browser.md](browser.md).
7. **Remote hosts**, reached through this Mac's service, with a token on every request.
8. **Users on a host**, and notifications from programs.
9. **Later: Windows and Linux**, with a host for each.

## Needs direction

- **How the launcher links `Desktop`**: as `./desktop` for now, and `@indexes/launcher/desktop` once it's published.
- **Whether a refused commit writes a failure file.** A save that doesn't boot fails the commit's run today, which writes a file and badges the tray.
- **How a folder becomes a project**: added from the menu, or found by its `.backstep/` folder.
- **Whether each project runs in its own process**, which isolates a runaway one but costs memory.
- **A time limit on runs**, so a launcher edited into a loop fails as `Errors.Timeout`.
- **Who a notification is for**: a user as a ref, like `Users.User`, so a program's code can name one.
