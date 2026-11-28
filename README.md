# Backstep

Backstep is a live, interpreted, code-as-data programming language. It's mostly inspired by Smalltalk, Self and Rebol.

Its main dialects:

- **Parse**: rules for matching code as data, validating it against a grammar, and turning it into values
- **Index**: a prototype-based, dynamically typed global reference
- **Code**: a simple scripting language based on message sending
- **UI**: a declarative, semantic UI, drawn natively on each platform

Programs are written as a linked index of **refs**. A ref is a declaration of inherited links, data, views and code.

```kdl
Todo Sql.DurableTable Scheduled.Table remind_to="+18085550100" {
  title Sql.Text comment="What to do"
  done Sql.Boolean default=#false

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
        list todos as="todo" empty="Nothing to do" {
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

  open Todo.Todo.findMany comment="The todos still to do" {
    input {
      not done=#true
    }
  }

  toggle Index.Code comment="Flips a todo between done and not, and answers it" {
    input {
      id Index.Number
    }

    (code)source {
      let todo = self find id: input.id
      self update id: input.id done: todo.done.not
    }
  }
}
```

By linking `Sql.DurableTable`, `Todo.Todo` inherits all the functions of a sqlite database on a CloudFlare durable object. Its `view` is a screen in the ui dialect: ref data may be bound to part (component) arguments directly. Its handlers, e.g. `on-tap`, and its `toggle` run in the code dialect, and `open` is `findMany` with its input bound.

Programmers use the browser to read the index and commit changes to data, code or UI slots.

![The browser, open at Todo.Todo.view: the packages, Todo.Todo's slots, and the view's layout](assets/browser.png)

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
