// Backstep's views on any web page. Include this script, from the program serving them, then
// place a view where it goes:
//
//   <script type="module" src="https://todo.example.com/web/backstep.js"></script>
//   <bs-view src="https://todo.example.com/ui/Todo.Todo.view"></bs-view>
//
// A program's own app page, /ui/<view>, is one such page, its one view filling it.

// once per page, however many times it's included
if (!customElements.get("bs-view")) {
  // first, a registry whose elements can be defined again, so a kind of part can be replaced,
  // redrawing only those, e.g. after an edit; a script of its own, not a module
  await new Promise((resolve, reject) => {
    const script = document.createElement("script")
    script.src = new URL("./redefine-custom-elements.js", import.meta.url).href
    script.onload = resolve
    script.onerror = reject
    document.head.append(script)
  })
  await import("./view.js")
}
