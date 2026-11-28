import Foundation
import Network

/// The host's HTTP server, on this machine only. It carries requests to the programs it routes by
/// host name, e.g. `todo.localhost` to `todo`, as `bs serve` carries them to its one program.
/// `/ui/<screen>` is the web renderer's page, `/ui/events` is the program's pushed events,
/// `/web/<file>.js` is the renderer's files, and anything else is `Events.HTTP`, e.g.
/// `/ui/<screen>.json`, which `UI.Screens` answers. A request for plain `localhost` goes to the program routed at
/// it, if any. A request with an `x-backstep-program` header goes to the program it names, e.g.
/// from the browser app, since only web browsers resolve `todo.localhost` themselves.
public final class Server: @unchecked Sendable {
  /// The web renderer's folder, e.g. web, its files served at /web/
  public let web: URL
  weak var programs: Programs?
  let lock = NSLock()
  var listeners: [UInt16: NWListener] = [:]
  var routes: [String: String] = [:]
  var streams: [String: [NWConnection]] = [:]
  let queue = DispatchQueue(label: "backstep.server")

  init(web: URL) { self.web = web }

  /// Serves on a port, unless it already is.
  public func listen(port: UInt16) throws {
    try lock.withLock {
      guard listeners[port] == nil else { return }
      let parameters = NWParameters.tcp
      parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!)
      parameters.allowLocalEndpointReuse = true
      let listener = try NWListener(using: parameters)
      listener.newConnectionHandler = { [weak self] connection in
        connection.start(queue: self?.queue ?? .main)
        self?.receive(connection, buffer: Data())
      }
      listener.stateUpdateHandler = { state in
        if case .failed(let error) = state { print("server on \(port) failed: \(error)") }
      }
      listener.start(queue: queue)
      listeners[port] = listener
      print("serving on http://localhost:\(port)")
    }
  }

  /// The ports it serves on, e.g. 8787
  public var ports: [UInt16] { lock.withLock { listeners.keys.sorted() } }

  /// Serves a program by name at a host name, e.g. `todo` at `todo.localhost`.
  public func route(host: String, name: String) { lock.withLock { routes[host.lowercased()] = name } }

  func unroute(name: String) { lock.withLock { routes = routes.filter { $0.value != name } } }

  /// Sends an event to a program's renderers, e.g. `UI.Redraw`, as server-sent events.
  public func push(name: String, type: String, event: [String: Any]) {
    var data = event
    data["type"] = type
    let message = Data("data: \(jsonText(data))\n\n".utf8)
    for connection in lock.withLock({ streams[name] ?? [] }) {
      connection.send(content: message, completion: .contentProcessed { _ in })
    }
  }

  // reads a request: its head up to a blank line, then its body by its content-length
  func receive(_ connection: NWConnection, buffer: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] data, _, done, error in
      guard let self else { return }
      var buffer = buffer
      if let data { buffer.append(data) }
      guard let headEnd = buffer.range(of: Data("\r\n\r\n".utf8)) else {
        if done || error != nil { connection.cancel() } else { receive(connection, buffer: buffer) }
        return
      }
      let head = String(decoding: buffer[..<headEnd.lowerBound], as: UTF8.self)
      var lines = head.components(separatedBy: "\r\n")
      let start = lines.removeFirst().split(separator: " ").map(String.init)
      var headers: [String: String] = [:]
      for line in lines {
        guard let colon = line.firstIndex(of: ":") else { continue }
        headers[line[..<colon].lowercased()] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
      }
      let length = Int(headers["content-length"] ?? "0") ?? 0
      let body = buffer[headEnd.upperBound...]
      guard body.count >= length else {
        if done || error != nil { connection.cancel() } else { receive(connection, buffer: buffer) }
        return
      }
      Task {
        await self.handle(
          connection, method: start.first ?? "GET", target: start.count > 1 ? start[1] : "/",
          host: headers["host"] ?? "localhost", program: headers["x-backstep-program"],
          body: Data(body.prefix(length)))
      }
    }
  }

  func respond(_ connection: NWConnection, _ status: Int, _ type: String, _ body: Data) {
    let reason = [200: "OK", 204: "No Content", 404: "Not Found", 500: "Internal Server Error"][status] ?? "OK"
    var response = Data(
      "HTTP/1.1 \(status) \(reason)\r\ncontent-type: \(type)\r\ncontent-length: \(body.count)\r\n\(Self.anyOrigin)connection: close\r\n\r\n".utf8)
    response.append(body)
    connection.send(content: response, completion: .contentProcessed { _ in connection.cancel() })
  }

  // its views and the web renderer's files, for a page of any site, e.g. one with a
  // <bs-view src="https://todo.example.com/ui/Todo.Todo.view">, and a POST's preflight
  static let anyOrigin =
    "access-control-allow-origin: *\r\naccess-control-allow-methods: GET, POST, OPTIONS\r\naccess-control-allow-headers: content-type\r\n"

  func respondJSON(_ connection: NWConnection, _ status: Int, _ data: Any?) {
    respond(connection, status, "application/json", Data(jsonText(data).utf8))
  }

  func handle(
    _ connection: NWConnection, method: String, target: String, host: String, program: String?, body: Data
  ) async {
    let components = URLComponents(string: target) ?? URLComponents()
    let path = components.path.isEmpty ? "/" : components.path
    let hostName = String(host.split(separator: ":").first ?? "localhost").lowercased()
    // named, a program routed at some host name, or the one routed at this one
    let named = program.flatMap { program in lock.withLock { routes.values.contains(program) ? program : nil } }
    guard let programs, let name = named ?? lock.withLock({ routes[hostName] }) else {
      return respondJSON(connection, 404, ["error": "Host.ProgramNotRouted", "cause": ["host": hostName, "program": program ?? ""]])
    }

    if path == "/favicon.ico" || method == "OPTIONS" { return respond(connection, 204, "text/plain", Data()) }

    // the web renderer's own files, e.g. /web/parts.js, its fonts, e.g. /web/fonts/fonts.css, and its
    // icons, e.g. /web/icons/cube.svg
    let types = ["js": "text/javascript", "css": "text/css", "woff2": "font/woff2", "svg": "image/svg+xml"]
    if path.hasPrefix("/web/"), !path.contains(".."), let type = types[(path as NSString).pathExtension] {
      let file = web.appendingPathComponent(String(path.dropFirst("/web/".count)))
      guard let content = try? Data(contentsOf: file) else { return respond(connection, 404, "text/plain", Data()) }
      return respond(connection, 200, type, content)
    }

    // events for renderers, e.g. UI.Redraw after a commit, as server-sent events, kept open
    if path == "/ui/events" {
      lock.withLock { streams[name, default: []].append(connection) }
      connection.stateUpdateHandler = { [weak self] state in
        switch state {
        case .failed, .cancelled:
          self?.lock.withLock { self?.streams[name]?.removeAll { $0 === connection } }
        default: break
        }
      }
      let head = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncache-control: no-cache\r\n\(Self.anyOrigin)connection: keep-alive\r\n\r\n: connected\n\n"
      connection.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
      return
    }

    let parsedBody = body.isEmpty ? nil : try? JSONSerialization.jsonObject(with: body, options: .fragmentsAllowed)

    // a screen's page, which draws it from /ui/<screen>.json. That, like every other request, is an
    // Events.HTTP event, which UI.Screens answers by the web renderer's protocol
    if path.hasPrefix("/ui/"), !path.hasSuffix(".json") {
      guard let page = try? Data(contentsOf: web.appendingPathComponent("index.html")) else {
        return respond(connection, 404, "text/plain", Data())
      }
      return respond(connection, 200, "text/html", page)
    }

    // anything else is an Events.HTTP event, e.g. GET /todos, its query's names and values as
    // query and its JSON body as body
    let query = Dictionary(
      (components.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { $1 })
    var event: [String: Any] = ["method": method, "path": path, "query": query]
    if let parsedBody { event["body"] = parsedBody }
    do {
      let answers = try await programs.dispatch(name, "Events.HTTP", event)
      print("\(name) \(method) \(path) \(answers.isEmpty ? 404 : 200)")
      guard let answer = answers.first else { return respondJSON(connection, 404, ["error": "Errors.RouteNotFound"]) }
      return respondJSON(connection, 200, answer)
    } catch let error as BackstepError {
      return respondJSON(connection, 500, error.json)
    } catch {
      return respondJSON(connection, 500, ["error": "\(error)"])
    }
  }
}
