# Backstep

Backstep is a live, interpreted, code-as-data programming language. It's mostly inspired by Smalltalk, Self and Rebol.

Its main dialects:

- **Parse**: rules for matching code as data, validating it against a grammar, and turning it into values
- **Index**: a prototype-based, dynamically typed global reference
- **Code**: a simple scripting language based on message sending
- **UI**: a declarative, semantic UI, drawn natively on each platform

Programs are written as a linked index of **refs**. A ref is a declaration of inherited links, data, views and code.

```kdl
// A todo list: todos in a table, and a screen to add them and tick them off.
package Todo \
  "@indexes/core/index" \
  "@indexes/core/sql" \
  "@indexes/core/ui"

// Something to do. It's a table in the host's database, so each todo is a record.
Todo Sql.DurableTable {
  // The task to do, e.g. `"Call Ana"`.
  title Sql.Text
  done Sql.Boolean default=#false

  // The todos' screen. Its state is its own slots, and its layout is in the ui dialect.
  view UI.View {
    state {
      draft Index.String default=""
      todos Todo.Todo.open
    }

    (ui)layout {
      column width=400 gap=8 {
        title "My Todos"
        row gap=8 {
          field draft placeholder="What needs doing?"
          button "New Todo" {
            on-tap {
              self create title: draft done: #false
              let draft ""
              let todos = self open
            }
          }
        }
        list empty="Nothing to do" {
          for: todo in: todos {
            row gap=12 {
              checkbox todo.done {
                on-change {
                  self toggle id: todo.id
                  let todos = self open
                }
              }
              text todo.title
            }
          }
        }
      }
    }
  }

  // The todos still to do.
  open Todo.Todo.findMany {
    input {
      not done=#true
    }
  }

  // Flips a todo between done and not, and answers it.
  toggle Index.Code {
    input {
      // The todo's id.
      id Index.Number
    }
    output Todo.Todo

    (code)source {
      let todo = self find id: input.id
      let done = not: todo.done
      self update id: input.id done: done
    }
  }
}
```

By linking `Sql.DurableTable`, `Todo.Todo` inherits the functions of a table in the host's own database, e.g. `find`, `create` and `update`. Its `view` is a screen in the ui dialect: ref data may be bound to part (component) arguments directly. Its handlers, e.g. `on-tap`, and its `toggle` run in the code dialect, and `open` is `findMany` with its input bound.

![The todo screen in the macOS app: a field, a New Todo button, and one todo](assets/todo.png)

Programmers use the browser to read the index and commit changes to data, code or UI slots.

![The browser in the macOS app, open at Todo.Todo.view: Todo.Todo's slots, and the view's layout in the ui dialect](assets/browser.png)

The runtime is written in TypeScript, so the same program runs in Node.js, on a server, in a web page and in the macOS app.

## Running it

Backstep needs Node.js 24 or later, which runs the TypeScript runtime directly.

```sh
npm install
node runtime/bs.ts check example/todo.kdl    # boots a program and lists what it loaded
node runtime/bs.ts serve example/todo.kdl    # serves it on http://localhost:8787
```

Open `http://todo.localhost:8787/ui/Todo.Todo.view` for the todo screen, or `http://todo.localhost:8787/ui/Browser.Browser.view` for the browser. `swift build` in `swift/` builds the macOS renderer, and `npm run bundle` refreshes the copy of core and the runtime it runs.

## Read more

- [syntax/3-decided.kdl](syntax/3-decided.kdl): the code dialect, rule by rule
- [docs/style.md](docs/style.md): how code and docs here are written
- [docs/plan.md](docs/plan.md): the plan
- [docs/browser.md](docs/browser.md) and [docs/launcher.md](docs/launcher.md): the browser's and the launcher's

## License

[MIT](LICENSE)
