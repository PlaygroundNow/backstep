import Foundation
@preconcurrency import JavaScriptCore

/// A call to a host function: its code, e.g. `Sql.Database.exec`, the path of the ref it was
/// called on, e.g. `Todo.Todo`, its input as JSON data, and the program that called it.
public struct HostCall {
  public let code: String
  public let selfPath: String
  public let input: Any
  public let program: Program

  /// The input's slot by name, e.g. `call["sql"]`.
  public subscript(name: String) -> Any? { (input as? [String: Any])?[name] }
}

/// A host function: answers JSON data, e.g. a dictionary, an array, a string or `nil`, or
/// throws, e.g. a `BackstepError` by its ref path.
public typealias HostFunction = (HostCall) async throws -> Any?

/// An error from the runtime or a host function: its ref path, e.g. `Errors.RecordNotFound`,
/// its details, and where it happened, innermost first, e.g. `Todo.Todo.toggle example/todo.kdl:70`.
public struct BackstepError: Error, CustomStringConvertible {
  public let message: String
  public let cause: Any?
  /// Where it happened, innermost first: each frame's code, its place in its file, e.g.
  /// `wavechi.kdl:147`, and its line in the slot's body, as the browser numbers it, e.g. 18.
  public let stacktrace: [Frame]
  /// Its failure file's text, if it failed running code and its program couldn't keep it, for the
  /// host to write where its program keeps them.
  public let failure: String?
  /// Its failure file, once it's written, e.g. for a Debug link.
  public var file: String?

  public struct Frame {
    public let code: String
    public let at: String
    public let line: Int?
  }

  public init(_ message: String, cause: Any? = nil, stacktrace: [Frame] = []) {
    self.message = message
    self.cause = cause
    self.stacktrace = stacktrace
    self.failure = nil
  }

  static func frames(_ data: Any?) -> [Frame] {
    (data as? [[String: Any]] ?? []).map {
      Frame(code: $0["code"] as? String ?? "", at: $0["at"] as? String ?? "", line: ($0["line"] as? NSNumber)?.intValue)
    }
  }

  /// It as JSON data, as a server answers it: its error, cause, stacktrace, innermost first, and
  /// its failure file.
  public var json: [String: Any] {
    var json: [String: Any] = [
      "error": message, "cause": cause ?? NSNull(),
      "stacktrace": stacktrace.map { frame -> [String: Any] in
        var data: [String: Any] = ["code": frame.code, "at": frame.at]
        if let line = frame.line { data["line"] = line }
        return data
      },
    ]
    if let file { json["failure"] = file }
    return json
  }

  /// One read from a server's answer, as `json` writes it.
  public init(answer: [String: Any]?) {
    message = answer?["error"] as? String ?? "Host.Unreachable"
    cause = answer?["cause"]
    stacktrace = Self.frames(answer?["stacktrace"])
    failure = nil
    file = answer?["failure"] as? String
  }

  init(json: String) {
    let parsed = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any]
    message = parsed?["message"] as? String ?? json
    cause = parsed?["cause"]
    stacktrace = Self.frames(parsed?["stacktrace"])
    failure = parsed?["failure"] as? String
    file = parsed?["file"] as? String
  }

  public var description: String {
    var lines = [message]
    if let cause, !(cause is NSNull) { lines.append("  \(jsonText(cause))") }
    for frame in stacktrace {
      lines.append(frame.line.map { "  in \(frame.code), line \($0)" } ?? "  at \(frame.code) \(frame.at == frame.code ? "" : frame.at)")
    }
    return lines.joined(separator: "\n")
  }
}

/// A package the program loaded: its name, e.g. `Todo`, its module, e.g. `example/todo.kdl`, its
/// file, and the hash of the text it booted with, as `Index.String sha256` makes it.
public struct LoadedPackage {
  public let name: String
  public let module: String
  public let file: String
  public let hash: String
}

/// A booted program, running in a JavaScriptCore context of its own, its host functions
/// Swift callouts. Everything it's asked runs on its own queue, one call at a time.
public final class Program {
  public let entry: String
  let queue = DispatchQueue(label: "backstep.program")
  let context: JSContext
  var handle: JSValue!
  public private(set) var packages: [LoadedPackage] = []

  /// Its name, e.g. `todo`, if a host runs it among others.
  public let name: String

  /// Boots a package file, e.g. `example/todo.kdl`, relative to `cwd`. Its core comes from `core`,
  /// the core bundled with this package unless given. `host` answers its code slots with no
  /// source, e.g. `["Sql.Database.exec": …]`. `overrides` are texts by file in place of their
  /// files', e.g. to check a commit boots. `runtime` is the runtime's script, if not this
  /// package's, e.g. one an app bundles itself. Given `texts`, packages' text by module, as a
  /// program's /bs/packages answers them, it boots those instead of files, with `entry` as its
  /// module, e.g. a copy of a program a client runs its views' own code in.
  public init(
    entry: String,
    name: String = "",
    cwd: URL = URL(fileURLWithPath: FileManager.default.currentDirectoryPath),
    core: URL? = nil,
    runtime runtimeURL: URL? = nil,
    host: [String: HostFunction] = [:],
    overrides: [String: String] = [:],
    texts: [String: String]? = nil
  ) async throws {
    self.entry = entry
    self.name = name
    guard
      let runtimeURL = runtimeURL ?? Bundle.module.url(forResource: "runtime", withExtension: "js"),
      let runtime = try? String(contentsOf: runtimeURL, encoding: .utf8),
      let context = JSContext()
    else { throw BackstepError("Errors.RuntimeMissing") }
    self.context = context
    context.name = name.isEmpty ? entry : name
    // listed in Safari's Develop menu, under this Mac, by its name, to profile and debug, when its
    // app's defaults say so, e.g. defaults write dev.backstep.launcher BackstepInspectable -bool
    // true, or BACKSTEP_INSPECTABLE=1 for a command
    if #available(macOS 13.3, iOS 16.4, *),
      UserDefaults.standard.bool(forKey: "BackstepInspectable")
        || ProcessInfo.processInfo.environment["BACKSTEP_INSPECTABLE"] == "1"
    {
      context.isInspectable = true
    }
    let coreURL = core ?? Bundle.module.url(forResource: "core", withExtension: nil)!

    context.exceptionHandler = { _, exception in
      print("backstep: \(exception?.toString() ?? "exception")")
    }
    let log: @convention(block) (String) -> Void = { print($0) }
    context.evaluateScript("var console = {}")
    context.objectForKeyedSubscript("console").setObject(log, forKeyedSubscript: "log" as NSString)
    context.objectForKeyedSubscript("console").setObject(log, forKeyedSubscript: "error" as NSString)

    // a package's text, or undefined if there's no file
    let read: @convention(block) (String) -> JSValue = { file in
      let context = JSContext.current()!
      guard let text = try? String(contentsOfFile: file, encoding: .utf8) else { return JSValue(undefinedIn: context) }
      return JSValue(object: text, in: context)
    }
    context.setObject(read, forKeyedSubscript: "__bsRead" as NSString)

    // a host function's answer as JSON, from a promise the callout settles on the program's queue
    let functions = host
    let queue = self.queue
    let callHost: @convention(block) (String, String, String) -> JSValue = { [weak self] code, selfPath, input in
      let context = JSContext.current()!
      return JSValue(newPromiseIn: context) { resolve, reject in
        guard let self, let function = functions[code] else {
          reject?.call(withArguments: [["message": "Errors.HostFunctionMissing", "cause": ["code": code]]])
          return
        }
        let parsed = (try? JSONSerialization.jsonObject(with: Data(input.utf8), options: .fragmentsAllowed)) ?? NSNull()
        let call = HostCall(code: code, selfPath: selfPath, input: parsed, program: self)
        Task {
          do {
            let answer = try await function(call)
            let json = jsonText(answer)
            queue.async { _ = resolve?.call(withArguments: [json]) }
          } catch let error as BackstepError {
            let failure: [String: Any] = ["message": error.message, "cause": error.cause ?? NSNull()]
            queue.async { _ = reject?.call(withArguments: [failure]) }
          } catch {
            let failure: [String: Any] = ["message": "Errors.HostFailed", "cause": ["error": "\(error)"]]
            queue.async { _ = reject?.call(withArguments: [failure]) }
          }
        }
      }
    }
    context.setObject(callHost, forKeyedSubscript: "__bsHost" as NSString)

    var options: [String: Any] = [
      "core": coreURL.path, "cwd": cwd.path, "hostPaths": Array(host.keys), "overrides": overrides, "from": "swift",
    ]
    if let texts { options["texts"] = texts }
    let handle = try await settle {
      context.evaluateScript(runtime)
      return context.objectForKeyedSubscript("Backstep")
        .invokeMethod("boot", withArguments: [entry, options])
    }
    self.handle = handle
    let listed = queue.sync { handle.invokeMethod("packages", withArguments: [])?.toString() }
    let parsed = parseJSON(listed) as? [[String: String]] ?? []
    packages = parsed.map {
      LoadedPackage(name: $0["name"] ?? "", module: $0["module"] ?? "", file: $0["file"] ?? "", hash: $0["hash"] ?? "")
    }
  }

  /// Runs a line of the code dialect, e.g. `Todo.Todo open`, with names it can read, e.g.
  /// `["text": "…"]`, and answers its answer as JSON data.
  @discardableResult
  public func run(_ command: String, names: [String: Any] = [:]) async throws -> Any? {
    let answer = try await settle { [handle] in
      handle!.invokeMethod("run", withArguments: [command, jsonText(names)])
    }
    return parseJSON(answer.toString())
  }

  /// Dispatches an event of a type, e.g. `Events.HTTP`, with its slots, e.g.
  /// `["method": "GET", "path": "/todos"]`, and answers each event slot's answer.
  @discardableResult
  public func dispatch(_ type: String, _ event: [String: Any]) async throws -> [Any] {
    let answers = try await settle { [handle] in
      handle!.invokeMethod("dispatch", withArguments: [type, jsonText(event)])
    }
    return parseJSON(answers.toString()) as? [Any] ?? []
  }

  // runs on the program's queue, and waits for the promise it answers
  func settle(_ start: @escaping () -> JSValue?) async throws -> JSValue {
    try await withCheckedThrowingContinuation { continuation in
      queue.async {
        guard let promise = start() else {
          continuation.resume(throwing: BackstepError("Errors.RuntimeFailed"))
          return
        }
        let fulfilled: @convention(block) (JSValue) -> Void = { continuation.resume(returning: $0) }
        let rejected: @convention(block) (JSValue) -> Void = {
          continuation.resume(throwing: BackstepError(json: $0.toString() ?? ""))
        }
        promise.invokeMethod("then", withArguments: [
          JSValue(object: fulfilled, in: self.context)!, JSValue(object: rejected, in: self.context)!,
        ])
      }
    }
  }
}

/// Data as JSON text, `null` for nothing.
func jsonText(_ data: Any?) -> String {
  guard let data, !(data is NSNull),
    let encoded = try? JSONSerialization.data(withJSONObject: data, options: [.fragmentsAllowed, .sortedKeys])
  else { return "null" }
  return String(decoding: encoded, as: UTF8.self)
}

func parseJSON(_ text: String?) -> Any? {
  guard let text, let parsed = try? JSONSerialization.jsonObject(with: Data(text.utf8), options: .fragmentsAllowed),
    !(parsed is NSNull)
  else { return nil }
  return parsed
}
