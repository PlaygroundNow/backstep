import Backstep
import Foundation

/// How a native screen reaches its program, by UI.Renderer's protocol. It sends UI.Opened and
/// UI.Acted, gets the UI.Screen back, and gets events pushed, e.g. UI.Redraw. `Local` talks to a
/// program in this process, by `Programs`. `Remote` talks to one a host serves, e.g. the launcher's
/// service, over the HTTP the web renderer uses.
public protocol Connection: Sendable {
  /// The program it reaches, by name, e.g. todo
  var program: String { get }

  /// Its UI.Opened or UI.Acted answered: the program's UI.Screen
  func dispatch(_ type: String, _ event: [String: Any]) async throws -> Any?

  /// Each event the program pushes to its renderers, by type, e.g. UI.Redraw, until it's cancelled
  @MainActor func listen(_ receive: @escaping @MainActor (String, [String: Any]) -> Void) -> () -> Void

  /// A text's KDL tokens, as Index.String kdlTokens answers them, for highlighting code
  func tokens(_ text: String) async -> [[String: Any]]

  /// One of the renderer's files, e.g. web/images/backstep.svg, an image part's
  func asset(_ path: String) async -> Data?

  /// Another program by the same way, e.g. a project's browser opened from the launcher's
  func to(_ program: String) -> Connection

  /// Its program's packages, its entry's module and each package's text by module, as
  /// /bs/packages answers them, for a copy here to answer its views' own actions, or nothing,
  /// e.g. for a program in this process, which answers them as quickly itself
  func packages() async -> (entry: String, texts: [String: String])?

  /// What its program's copy here is kept under, so its windows share one, e.g. its URL and name
  var copyKey: String { get }
}

extension Connection {
  public func packages() async -> (entry: String, texts: [String: String])? { nil }
  public var copyKey: String { program }
}

/// A program in this process, by `Programs`
public struct Local: Connection, @unchecked Sendable {
  public let programs: Programs
  public let program: String

  public init(programs: Programs, program: String) {
    self.programs = programs
    self.program = program
  }

  public func dispatch(_ type: String, _ event: [String: Any]) async throws -> Any? {
    try await programs.dispatch(program, type, event).first
  }

  @MainActor public func listen(_ receive: @escaping @MainActor (String, [String: Any]) -> Void) -> () -> Void {
    let id = programs.addRenderer(program) { type, event in Task { @MainActor in receive(type, event) } }
    return { [programs, program] in programs.removeRenderer(program, id) }
  }

  public func tokens(_ text: String) async -> [[String: Any]] {
    (try? await programs.run(program, "text kdlTokens", names: ["text": text])) as? [[String: Any]] ?? []
  }

  public func asset(_ path: String) async -> Data? {
    try? Data(contentsOf: programs.server.web.appendingPathComponent(String(path.dropFirst("web/".count))))
  }

  public func to(_ program: String) -> Connection { Local(programs: programs, program: program) }
}

/// A program a host serves over HTTP, e.g. the launcher's service at 127.0.0.1:8787. Its screens
/// are at /ui/<screen>.json, its pushed events at /ui/events, and its tokens at /bs/tokens. The
/// x-backstep-program header names the program, since this Mac doesn't resolve todo.localhost as a
/// web browser does.
public struct Remote: Connection {
  public let base: URL
  public let program: String

  public init(base: URL, program: String) {
    self.base = base
    self.program = program
  }

  // e.g. ui/events, or ui/Browser.Browser.view.json?path=Todo.Todo, with a JSON body to POST
  func request(_ path: String, body: [String: Any]?) -> URLRequest {
    var request = URLRequest(url: URL(string: path, relativeTo: base) ?? base)
    request.setValue(program, forHTTPHeaderField: "x-backstep-program")
    if let body {
      request.httpMethod = "POST"
      request.httpBody = try? JSONSerialization.data(withJSONObject: body, options: [.fragmentsAllowed])
      request.setValue("application/json", forHTTPHeaderField: "content-type")
    }
    return request
  }

  public func dispatch(_ type: String, _ event: [String: Any]) async throws -> Any? {
    var path = "ui/\(event["screen"] as? String ?? "").json"
    var body = event
    body.removeValue(forKey: "screen")
    // opened with its params as the query, as the web renderer opens it, if they're all text; a POST
    // is UI.Acted, or UI.Opened again with the state it holds, e.g. on a UI.Redraw, or with params
    // that aren't text, e.g. a failure's stacktrace for UI.Failure, as JSON
    let params = event["params"] as? [String: Any] ?? [:]
    let posts = body["state"] != nil || params.values.contains { !($0 is String) }
    if !posts {
      var components = URLComponents()
      components.queryItems = (event["params"] as? [String: Any] ?? [:]).map {
        URLQueryItem(name: $0.key, value: "\($0.value)")
      }
      if let query = components.percentEncodedQuery, !query.isEmpty { path += "?\(query)" }
    }
    let (data, response) = try await URLSession.shared.data(
      for: request(path, body: posts ? body : nil))
    let answer = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
    guard (response as? HTTPURLResponse)?.statusCode == 200 else {
      let failed = answer as? [String: Any]
      throw BackstepError(answer: failed)
    }
    return answer
  }

  @MainActor public func listen(_ receive: @escaping @MainActor (String, [String: Any]) -> Void) -> () -> Void {
    let request = request("ui/events", body: nil)
    let task = Task {
      // reconnected after a pause if the stream ends, e.g. the service restarted
      while !Task.isCancelled {
        if let (lines, _) = try? await URLSession.shared.bytes(for: request) {
          do {
            for try await line in lines.lines where line.hasPrefix("data:") {
              let data = Data(line.dropFirst("data:".count).utf8)
              let event = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
              if let event, let type = event["type"] as? String { await MainActor.run { receive(type, event) } }
            }
          } catch {}
        }
        try? await Task.sleep(for: .seconds(1))
      }
    }
    return { task.cancel() }
  }

  public func tokens(_ text: String) async -> [[String: Any]] {
    guard let (data, _) = try? await URLSession.shared.data(for: request("bs/tokens", body: ["text": text])) else {
      return []
    }
    return (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]] ?? []
  }

  public func asset(_ path: String) async -> Data? {
    guard let (data, response) = try? await URLSession.shared.data(for: request(path, body: nil)),
      (response as? HTTPURLResponse)?.statusCode == 200
    else { return nil }
    return data
  }

  public func to(_ program: String) -> Connection { Remote(base: base, program: program) }

  public func packages() async -> (entry: String, texts: [String: String])? {
    guard let (data, response) = try? await URLSession.shared.data(for: request("bs/packages", body: nil)),
      (response as? HTTPURLResponse)?.statusCode == 200,
      let answer = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let entry = answer["entry"] as? String, let texts = answer["texts"] as? [String: String]
    else { return nil }
    return (entry, texts)
  }

  public var copyKey: String { "\(base.absoluteString) \(program)" }

  /// Whether the host answers at all, e.g. before the service has started
  public func reachable() async -> Bool {
    var request = request("favicon.ico", body: nil)
    request.timeoutInterval = 1
    guard let (_, response) = try? await URLSession.shared.data(for: request) else { return false }
    return (response as? HTTPURLResponse)?.statusCode == 204
  }
}
