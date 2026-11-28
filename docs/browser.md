# The browser

The browser is how you read and edit a program's index while it runs. It's a port of v2's editor, about 10,000 lines of web components, rebuilt as a screen in the ui dialect: `Browser.Browser.view`, in [core/browser.kdl](../core/browser.kdl).

Because it's a screen like any other, it runs inside the program it browses. It draws natively on macOS and on the web from the same parts, looks like v2 through `Browser.Theme`, and you can edit, commit and replay it like any screen.

[plan.md](plan.md) is the plan for Backstep, and [launcher.md](launcher.md) the plan for the Mac app it runs in.

## What v2 does

This is the bar for the port. What's left behind is at the end.

### The window

A top bar has back and forward, the icon and path of what's shown, and buttons for what you can add there: a ref, an event ref, a package, a slot, an event, code, a value, a link. Then delete, errors and a layout menu. On the web, a bar above it picks the project and searches the index with ⌘I.

Following a link, a search result or an error goes forward, and back and forward restore where every column was. ⌘-click opens any of them in a new window, as ⌘N does.

Errors show as a table, filtered by column, and each opens where it happened.

### The columns

The tree comes first: each package, with its refs when it's open.

The next column is a ref's slots, its own first, then the ones it inherits, in italic. Each row has its kind's icon, its name, what it links or the value it holds, and how many slots it holds.

A column's header names the ref or slot it shows, and its well, at its foot, lists its links. Each link has an eye that hides what it brings in.

Picking a slot opens the next column. A slot that holds slots opens its slots, a value opens an editor, and code opens its source. When nothing in the last column is picked, its comment fills the space after it, with what links it.

The column you're editing is outlined, and the toolbar adds there. You can drag a column's edge to resize it.

### Editing

You edit a slot where it's declared, so you browse inherited slots but don't edit them in place.

- **Add** a data slot, event slot, code slot, value or link. A name field appears at the foot of the column, and Enter makes it.
- **Rename** a slot by double-clicking it.
- **Remove** a slot, link, ref or package, after confirming.
- **Edit a value** in place.
- **Make a slot a value**, after confirming if it holds anything.
- **Extend an inherited slot.** Adding to one gives the ref a slot of its own that links the inherited one, as Self does.
- **Run code**, giving its input first, and see its answer or error.

### Menus and keys

Right-click a package, ref, slot, column or link for what you can do to it: copy its path, add to it, rename, remove or run it.

↑ and ↓ move through a column, → opens the picked slot, and ← goes back. Enter starts a new slot, Delete asks to remove, ⌘K links a ref, ⌘I searches, and ⌘N opens a window.

### Left behind

Secrets, the workflow view and the JSON window. Each can come back as its own screen. v2's connect screen becomes the Mac app's launch window.

## What changes in v3

The browser runs in the program it browses. It reads the index through `Index.Program` and `Index.Mirror`, and `UI.Redraw` redraws it after any commit, so there's no refreshing.

An edit is a commit of a package's text. Each edit is code that answers the package's new text, and `Index.Program commit` checks it boots before keeping it. Since the text is KDL, an edit keeps the rest of the package as it was written, comments and spacing included.

Kinds come from links and dialects. Code links `Index.Code`, an event slot links an event type, and a `(ui)` slot is a screen. Each gets its own icon.

## The parts it needs

Each part is the platform's own control, styled by `Browser.Theme`. A renderer leaves out what it can't do.

| Part | What it is | macOS | Web |
| --- | --- | --- | --- |
| `columns` | panes side by side that scroll sideways, each resizable | a horizontal `ScrollView` | a flex strip with handles |
| `pane` | a column: a header, a body that scrolls, and a footer | a `VStack` in a card | the same as v2's |
| `entry` | a row with an icon, label, detail and count | a row in a native `List` | a row with v2's keys |
| `icon=` | a named icon on any part, mapped by the theme | an SF Symbol | inline SVG |
| `disclosure` | a tree's open or closed entry | a disclosure triangle | v2's caret |
| `menu` | a right-click menu, in the menu dialect | `.contextMenu` | v2's popup |
| `field` | in-place naming, with `on-submit` and `on-cancel` | a `TextField` | an input |
| `toolbar` | the window's title and tools | the window's toolbar | v2's top bar |
| `sheet` | a dialog over the screen, e.g. a confirm | `.sheet` | a modal |
| `popover` | a small window by a part | `.popover` | v2's popover |
| `table` | rows of records, sorted and filtered | a SwiftUI `Table` | a `<table>` |

Code can also ask a renderer to do something once, as an effect its action answers with: copy to the clipboard, open a window, focus a part, or scroll one into view.

## The Mac app's launch window

On the web, the URL decides which program you browse. The Mac app needs a picker instead, as TablePlus has one.

A launch window shows when you open the app. On its left are the app's icon, name and actions: Add Project…, Open Folder… and Start at Login. On its right is a search over the launcher's programs, each with its folder and whether it boots. Choosing one opens its browser.

Open Connection, ⌘O, shows the same list in a sheet. Both are screens in the launcher, drawn natively like the browser.

## The screen

`Browser.Browser.view` keeps the browser's whole place in its state, so a redraw after a commit, or going back, puts it back:

```kdl
state {
  path Index.List          // the path picked, e.g. UI Tap type
  open Index.List          // the packages open in the tree
  hidden Index.List        // links whose slots are hidden, e.g. Index.Ref
  prompt Browser.NamePrompt // the field asking for a new name, if any
  history Index.List       // places to go back to, and forward
  …
}

toolbar { … }
columns {
  for: column in: columns {
    pane style="card" outlined=column.outlined { … }
  }
}
```

Code works out the columns from the state: the tree, then one for each picked slot. A picked code slot's column is its editor, and ⌘S commits it. A picked value's column is a field.

## Editing as code

Each edit is a code slot on `Browser.Edit` that answers a package's new text, which `Index.Program commit` checks against the text it was made from:

| Edit | Text change |
| --- | --- |
| `addSlot` | a node at the end of the ref's block |
| `rename` | the node's name, or the property's |
| `remove` | the node, or the property |
| `setValue` | the property's value |
| `addLink`, `removeLink` | the node's arguments |
| `makeValue` | the node, as a property on its ref |
| `extend` | a node on the ref, linking the inherited one |
| `newRef`, `deleteRef` | a top-level node |
| `setComment` | its `comment=` |

They use built-ins that change a package's text through its KDL nodes, like `Index.Mirror insert`, `remove`, `rename` and `relink`, which keep everything they don't touch as it was written.

## Steps

1. **Done: reading.** The columns, kinds, inherited slots, counts, links and what links each.
2. **Done: browsing.** The tree, columns, headers, wells, comments and toolbar, as v2 lays them out.
3. **Done: values and code.** A value's field and code's editor, committed, and comments edited in place.
4. **Done: editing.** Adding, renaming, removing and relinking, each a commit, with a sheet to confirm a removal, and right-click menus. Not yet: an inherited slot given the ref's own.
5. **Done: keys and windows.** Arrow keys, Enter, Delete, ⌘K, ⌘N, back and forward, ⌘I's search, and ⌘-click to open a window. Not yet: searching as you type, and a popover for ⌘K.
6. **Running and errors.** Run a slot, giving its input in a sheet, and see the program's failures as a table, each opening its replay.
7. **The launch window and Open Connection.**

## Debugging

You debug in the browser, where you already read and fix code.

### Errors link to where they happened

When a screen fails, its renderer opens `UI.Failure.view` in its place, passing the failure along. It's a screen like any other, in [core/ui.kdl](../core/ui.kdl), so you can browse and change it:

```
Errors.MessageNotUnderstood
{"receiver":"Index.String","selector":"local"}
Wavechi.Order.cards, line 18
Debug
```

Each frame is a button that opens the browser at its slot, with the line highlighted, numbered the way the editor numbers it. Debug opens the browser in debug mode, at the run's first line.

### Debug mode

`Browser.Browser.view?debug=<failure file>` opens the browser in debug mode, at the step that failed. The browser's state keeps `debug` and `step`, so back, forward and redraws keep your place.

The toolbar swaps its tools for the debugger's:

- **Step back** and **Step forward** move one line of the run at a time. A replay can stop before any step, so going back works too.
- **Step over** goes to the next line in the same frame, and **Step out** to the line that called it.
- **Go to failure** jumps to the step that failed.
- The path shows the step, e.g. "Step 14 of 32", and the error.
- **Stop debugging** returns the browser to normal.

The columns follow the run:

- **The code column** shows the slot running at that step, with its line highlighted.
- **The column to its left** shows the variables: each name and what it held then. Records and lists open like slots.
- **The tree column** shows the call stack, innermost first. Picking a frame moves the code and variables to it.

You fix the code where it is. When you commit, the replay runs again against your fix and stops at the same step. The toolbar then says whether the run passes, fails somewhere new, or took a different path than the recording.

Debug mode replaced the old replay screen, and the launcher's Failures menu opens it too.

### Where links open

A failure's buttons ask the host to open their screen, by `UI.Renderers open`. The Mac service asks the launcher, as a `Host.Opening` event, and the launcher opens it in the Mac app if that's what you chose in its Open Links In menu. Otherwise the button answers an `open` effect, and the renderer opens the screen in its own place: the web page navigates, and the Mac app opens a window.

### Steps

1. **Done:** each frame's line in its slot's body, and `UI.Failure`, with its links.
2. **Done:** debug mode in the browser: step back, forward, over and out, go to the failure, the call stack and variables. At the failure, its line is red, and its error and cause show at the foot of its code. A message not understood has a button to add it to the receiver, in a window of its own. A variable opens as KDL in a viewer window.
3. Fix and replay.
4. **Done:** the launcher's Open Links In setting.
5. The failures list, as a `table`.

## The editor, from primitives

The code part is the host's editor today, CodeMirror on the web and an `NSTextView` on the Mac. Backstep's own editing should be built on top of it, from small primitives each renderer provides, so the behavior itself lives in the index:

- **Marks:** ranges of text with a style, like the debugger's current line or a failing line.
- **Hover:** the range under the pointer, which code answers with what to show, like a value's type.
- **Clicks with keys held:** the range clicked, so ⌘-click can follow a link to its slot.

Each dialect can then have editing of its own. The ui dialect could grow a parts editor and builder that pops out beside its layout, all written as screens in the index.

## Decided

- **Icons are SF Symbols**, mapped by the theme from a kind's name. The web draws the same names as inline SVG, since SF Symbols are for Apple platforms only.
- **Code shows its body.** A code slot's editor holds only the lines inside its source's braces. Above them are its input and output, like `(id Number) → Todo`, and its comment.
- **A screen splits into fragments**, each a slot drawn in place by `include`, like `include Browser.Browser.toolbar`.
- **A field commits once**, on Enter or when it loses focus.
- **Open packages are the screen's state**, since they're where you are. **Column widths are the renderer's**, since they're how the window looks.

## Needs direction

- **The web's icons**: drawn to match SF Symbols, or a set of their own, like Lucide's.
