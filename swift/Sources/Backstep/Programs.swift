#if os(macOS)
  import CoreServices
#endif
import Foundation

/// A host that runs programs by name, each in a JavaScriptCore context of its own, e.g. the
/// launcher and the projects it runs. It provides every program `Index.Store`, `Sql.Database`
/// (a SQLite file in `.backstep/` beside its entry), committing (`Index.Program`'s `bootWith` and
/// `reload`), pushing to its renderers (`UI.Renderers.push`), requests and secrets (`Host.Http`
/// and `Host.Secrets`), and a program booted with
/// `capabilities` the `Host` package's too: `Host.Program`, `Host.Folder`, `Host.Server` and
/// `Host.Alarm`, as `Host.Platform.macos` declares. What it holds for a program, its folders
/// watched, alarm and routes, it keeps by name, so they outlive a reload of it.
public final class Programs: @unchecked Sendable {
  /// A program by name: its entry, and it booted, or the problems it failed to boot with.
  public struct Entry {
    public let name: String
    public let entry: String
    public let program: Program?
    public let problems: Any?
    // the host functions it was given beyond every program's, e.g. Desktop's
    let extra: [String: HostFunction]
    let capabilities: Bool
    let data: URL?
  }

  public let core: URL
  public let runtime: URL?
  public let server: Server
  let lock = NSLock()
  var entries: [String: Entry] = [:]
  var order: [String] = []
  #if os(macOS)
    var watchers: [String: FSEventStreamRef] = [:]
  #endif
  var alarms: [String: DispatchSourceTimer] = [:]

  // renderers in this process, e.g. a native window, by program name, each sent what's pushed
  var renderers: [String: [UUID: (String, [String: Any]) -> Void]] = [:]

  /// Adds a renderer in this process for a program's pushed events, e.g. `UI.Redraw` after a
  /// commit, with each event's type and slots, until it's removed by the id answered.
  @discardableResult
  public func addRenderer(_ name: String, _ receive: @escaping (String, [String: Any]) -> Void) -> UUID {
    let id = UUID()
    lock.withLock { renderers[name, default: [:]][id] = receive }
    return id
  }

  public func removeRenderer(_ name: String, _ id: UUID) {
    _ = lock.withLock { renderers[name]?.removeValue(forKey: id) }
  }

  /// Sends an event to a program's renderers: the web's, as server-sent events, and those in
  /// this process.
  public func push(_ name: String, type: String, event: [String: Any]) {
    server.push(name: name, type: type, event: event)
    for receive in lock.withLock({ renderers[name].map { Array($0.values) } ?? [] }) { receive(type, event) }
  }

  /// Called when a run answering `Run.Failed` fails too, with the program's name and its failure
  /// file, so the host can show it without the program's code, e.g. on a tray.
  public var onFailure: ((String, URL, BackstepError) -> Void)?

  /// A host whose programs link the core in `core`, e.g. a repo's `core/`, served with the web
  /// renderer's files from `web`, e.g. its `web/`, and run by the runtime script at
  /// `runtime`, if not the package's own.
  public init(core: URL, web: URL, runtime: URL? = nil) {
    self.core = core
    self.runtime = runtime
    self.server = Server(web: web)
    server.programs = self
  }

  /// The program running by a name, e.g. `todo`, if it booted.
  public func program(_ name: String) -> Program? { lock.withLock { entries[name]?.program } }

  /// Every program by name, in the order they were booted, each booted or with its problems.
  public var running: [Entry] { lock.withLock { order.compactMap { entries[$0] } } }

  /// A program's failure files, newest first, from `.backstep/failures/` beside its entry, for a
  /// host that lists them without running the program's code, e.g. the launcher's way back.
  public func failureFiles(_ name: String) -> [URL] {
    guard let entry = lock.withLock({ entries[name] }) else { return [] }
    let folder = URL(fileURLWithPath: entry.entry).deletingLastPathComponent()
      .appendingPathComponent(".backstep/failures")
    return ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [])
      .filter { $0.hasSuffix(".kdl") }.sorted(by: >).map { folder.appendingPathComponent($0) }
  }

  /// Boots a package file as a program by name, unless one's running by that name, and keeps
  /// it, answering its problems if it fails to boot. `extra` are host functions beyond every
  /// program's, e.g. `Desktop`'s for the launcher, `capabilities` gives it the `Host` package's,
  /// and `data` is the folder for its database, if not `.backstep/` beside its entry.
  @discardableResult
  public func boot(
    name: String, entry: String, extra: [String: HostFunction] = [:], capabilities: Bool = false, data: URL? = nil,
    replacing: Bool = false
  ) async -> Any? {
    if !replacing, let existing = lock.withLock({ entries[name] }) { return existing.problems }
    let entryURL = URL(fileURLWithPath: entry).standardizedFileURL
    var host = Hosts.store.merging(Hosts.network) { $1 }.merging(Hosts.preferences) { $1 }
    let database = (data ?? entryURL.deletingLastPathComponent().appendingPathComponent(".backstep"))
      .appendingPathComponent("data.sqlite")
    do {
      host.merge(try Hosts.sql(file: database)) { $1 }
    } catch {
      return record(Entry(name: name, entry: entryURL.path, program: nil, problems: ["\(error)"], extra: extra, capabilities: capabilities, data: data))
    }
    host.merge(committing(name)) { $1 }
    host.merge(Hosts.failures(folder: entryURL.deletingLastPathComponent().appendingPathComponent(".backstep/failures"))) { $1 }
    if capabilities { host.merge(hostCapabilities()) { $1 } }
    host.merge(extra) { $1 }

    do {
      let program = try await Program(
        entry: entryURL.path, name: name, cwd: entryURL.deletingLastPathComponent(), core: core, runtime: runtime, host: host)
      record(Entry(name: name, entry: entryURL.path, program: program, problems: nil, extra: extra, capabilities: capabilities, data: data))
      return nil
    } catch let error as BackstepError {
      let problems: Any = error.cause ?? error.message
      record(Entry(name: name, entry: entryURL.path, program: nil, problems: [error.message, problems], extra: extra, capabilities: capabilities, data: data))
      return [error.message, problems]
    } catch {
      record(Entry(name: name, entry: entryURL.path, program: nil, problems: ["\(error)"], extra: extra, capabilities: capabilities, data: data))
      return ["\(error)"]
    }
  }

  @discardableResult
  func record(_ entry: Entry) -> Any? {
    lock.withLock {
      if entries[entry.name] == nil { order.append(entry.name) }
      entries[entry.name] = entry
    }
    return entry.problems
  }

  /// Stops a program by name, and what the host holds for it: its folders, alarm and routes.
  public func stop(_ name: String) {
    lock.withLock {
      entries[name] = nil
      order.removeAll { $0 == name }
      alarms.removeValue(forKey: name)?.cancel()
      #if os(macOS)
      for key in watchers.keys where key.hasPrefix("\(name)\u{0}") {
        let stream = watchers.removeValue(forKey: key)!
        FSEventStreamStop(stream)
        FSEventStreamInvalidate(stream)
        FSEventStreamRelease(stream)
      }
      #endif
    }
    server.unroute(name: name)
  }

  /// Dispatches an event in a program by name, e.g. `Desktop.MenuOpened`, and answers its answers.
  /// A failure in code writes a failure file beside the program, as the CLI's do.
  @discardableResult
  public func dispatch(_ name: String, _ type: String, _ event: [String: Any] = [:]) async throws -> [Any] {
    guard let program = program(name) else { throw BackstepError("Host.ProgramNotRunning", cause: ["name": name]) }
    var event = event
    if event["at"] == nil { event["at"] = Self.now() }
    do {
      return try await program.dispatch(type, event)
    } catch let error as BackstepError {
      throw failed(name, error, answering: type)
    }
  }

  /// Runs a command in a program by name, e.g. `Todo.Todo open`, with names it can read.
  @discardableResult
  public func run(_ name: String, _ command: String, names: [String: Any] = [:]) async throws -> Any? {
    guard let program = program(name) else { throw BackstepError("Host.ProgramNotRunning", cause: ["name": name]) }
    do {
      return try await program.run(command, names: names)
    } catch let error as BackstepError {
      throw failed(name, error)
    }
  }

  // writes a failure's file, e.g. example/.backstep/failures/2026-11-16T09-00-02-000.kdl, if it
  // has one, then dispatches Run.Failed in the program, and in each that runs others, e.g. the
  // launcher, unless the run that failed was answering Run.Failed, so a failing answer can't loop
  func failed(_ name: String, _ failing: BackstepError, answering type: String? = nil) -> BackstepError {
    guard let entry = lock.withLock({ entries[name] }) else { return failing }
    var error = failing
    let file: URL
    if let kept = failing.file {
      // kept by the program's own Run.Failure save
      file = URL(fileURLWithPath: kept)
    } else if let text = failing.failure {
      // or, if it couldn't keep it, its text as it is, so a failure is never lost
      let folder = URL(fileURLWithPath: entry.entry).deletingLastPathComponent()
        .appendingPathComponent(".backstep/failures")
      let stamp = String(Self.now().replacingOccurrences(of: ":", with: "-").replacingOccurrences(of: ".", with: "-").prefix(23))
      file = folder.appendingPathComponent("\(stamp).kdl")
      try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      try? text.write(to: file, atomically: true, encoding: .utf8)
      error.file = file.path
    } else {
      return failing
    }
    print("\(name): \(error)\nfailure written to \(file.path)")

    // answering Run.Failed failed too: the host's own way of showing it, e.g. the tray's badge
    if type == "Run.Failed" {
      onFailure?(name, file, error)
      return error
    }

    let event: [String: Any] = ["program": name, "file": file.path, "error": error.message]
    let others = running.filter { $0.capabilities && $0.program != nil && $0.name != name }.map(\.name)
    Task {
      for listener in [name] + others {
        _ = try? await self.dispatch(listener, "Run.Failed", event)
      }
    }
    return error
  }

  static func now() -> String {
    let format = ISO8601DateFormatter()
    format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return format.string(from: Date())
  }

  // committing in a program by name: Index.Program's bootWith boots a copy with the new text, and
  // reload boots it again in its place and dispatches the event it's given in it, e.g.
  // Index.Committed; and its renderers
  func committing(_ name: String) -> [String: HostFunction] {
    [
      "Index.Program.bootWith": { [unowned self] call in
        let file = try Hosts.fileOf(call)
        guard let entry = lock.withLock({ entries[name] }) else { return nil }
        let entryURL = URL(fileURLWithPath: entry.entry)
        do {
          _ = try await Program(
            entry: entry.entry, cwd: entryURL.deletingLastPathComponent(), core: core, runtime: runtime,
            host: [:], overrides: [file: call["text"] as? String ?? ""])
        } catch let error as BackstepError {
          throw BackstepError(error.message, cause: error.cause)
        }
        return nil
      },
      "Index.Program.reload": { [unowned self] call in
        guard let entry = lock.withLock({ entries[name] }) else { return nil }
        await boot(
          name: name, entry: entry.entry, extra: entry.extra, capabilities: entry.capabilities, data: entry.data,
          replacing: true)
        // the event it's given, e.g. Index.Committed, dispatched in the program now in its place,
        // after this call answers the run that made it
        let type = call["type"] as? String ?? ""
        let event = call["event"] as? [String: Any] ?? [:]
        Task {
          print("reloaded \(name) for \(type)")
          try? await self.dispatch(name, type, event)
        }
        return nil
      },
      // asked of each program that runs others, e.g. the launcher, as Host.Opening, which its
      // code answers, e.g. by its setting. Opened if one answers true
      "UI.Renderers.open": { [unowned self] call in
        let event: [String: Any] = [
          "program": name, "screen": call["screen"] as? String ?? "", "params": call["params"] ?? [:],
        ]
        for other in running.filter({ $0.capabilities && $0.program != nil }).map(\.name) {
          let answers = (try? await dispatch(other, "Host.Opening", event)) ?? []
          if answers.contains(where: { ($0 as? Bool) == true }) { return true }
        }
        return false
      },
      "UI.Renderers.push": { [unowned self] call in
        push(name, type: call["type"] as? String ?? "", event: call["event"] as? [String: Any] ?? [:])
        return nil
      },
    ]
  }

  // the Host package's capabilities, for a program by name, e.g. the launcher, each answering in
  // it by the name the call came from, so they outlive a reload of it
  func hostCapabilities() -> [String: HostFunction] {
    [
      "Host.Program.boot": { [unowned self] call in
        await boot(name: call["name"] as? String ?? "", entry: call["entry"] as? String ?? "")
      },
      "Host.Program.stop": { [unowned self] call in
        stop(call["name"] as? String ?? "")
        return nil
      },
      "Host.Program.running": { [unowned self] _ in
        running.map { entry -> [String: Any] in
          var described: [String: Any] = [
            "name": entry.name, "entry": entry.entry,
            "folder": URL(fileURLWithPath: entry.entry).deletingLastPathComponent().path,
            "packages": (entry.program?.packages ?? []).map {
              [
                "module": $0.module, "file": $0.file, "hash": $0.hash,
                "folder": URL(fileURLWithPath: $0.file).deletingLastPathComponent().path,
              ]
            },
          ]
          if let problems = entry.problems { described["problems"] = problems }
          return described
        }
      },
      "Host.Program.run": { [unowned self] call in
        try await run(
          call["name"] as? String ?? "", call["command"] as? String ?? "", names: call["names"] as? [String: Any] ?? [:])
      },
      "Host.Program.dispatch": { [unowned self] call in
        try await dispatch(
          call["name"] as? String ?? "", call["type"] as? String ?? "", call["event"] as? [String: Any] ?? [:])
      },
      "Host.Folder.watch": { [unowned self] call in
        watch(folder: call["folder"] as? String ?? "", for: call.program.name)
        return nil
      },
      "Host.Folder.list": { call in
        let folder = call["folder"] as? String ?? ""
        return ((try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? []).sorted()
          .map { URL(fileURLWithPath: folder).appendingPathComponent($0).path }
      },
      "Host.Folder.read": { call in
        let file = call["file"] as? String ?? ""
        guard let limit = (call["limit"] as? NSNumber)?.intValue else {
          return try? String(contentsOfFile: file, encoding: .utf8)
        }
        // only its first bytes, e.g. a failure file's header, a character cut in two left out
        guard let handle = FileHandle(forReadingAtPath: file) else { return nil }
        defer { try? handle.close() }
        return String(decoding: (try? handle.read(upToCount: limit)) ?? Data(), as: UTF8.self)
      },
      "Host.Server.listen": { [unowned self] call in
        try server.listen(port: (call["port"] as? NSNumber)?.uint16Value ?? 8787)
        return nil
      },
      "Host.Server.route": { [unowned self] call in
        server.route(host: call["host"] as? String ?? "", name: call["name"] as? String ?? "")
        return nil
      },
      "Host.Alarm.every": { [unowned self] call in
        every(seconds: (call["seconds"] as? NSNumber)?.doubleValue ?? 60, for: call.program.name)
        return nil
      },
    ]
  }

  #if os(macOS)
  // a folder watched for a program, dispatching Host.FileChanged in it for each file that
  // changes, but those under a .backstep/ folder, e.g. its own database's
  func watch(folder: String, for name: String) {
    let key = "\(name)\u{0}\(folder)"
    lock.lock()
    defer { lock.unlock() }
    guard watchers[key] == nil else { return }

    final class Watched {
      let programs: Programs
      let name: String
      init(_ programs: Programs, _ name: String) {
        self.programs = programs
        self.name = name
      }
    }
    let watched = Unmanaged.passRetained(Watched(self, name)).toOpaque()
    var context = FSEventStreamContext(version: 0, info: watched, retain: nil, release: nil, copyDescription: nil)
    let callback: FSEventStreamCallback = { _, info, count, paths, _, _ in
      let watched = Unmanaged<Watched>.fromOpaque(info!).takeUnretainedValue()
      let files = Array(UnsafeBufferPointer(start: paths.assumingMemoryBound(to: UnsafePointer<CChar>.self), count: count))
        .map { String(cString: $0) }
        .filter { !$0.contains("/.backstep/") && !$0.contains("/.git/") && !$0.contains("/node_modules/") }
      for file in Set(files) {
        Task { try? await watched.programs.dispatch(watched.name, "Host.FileChanged", ["file": file]) }
      }
    }
    guard
      let stream = FSEventStreamCreate(
        nil, callback, &context, [folder] as CFArray, FSEventStreamEventId(kFSEventStreamEventIdSinceNow), 0.2,
        FSEventStreamCreateFlags(kFSEventStreamCreateFlagFileEvents))
    else { return }
    FSEventStreamSetDispatchQueue(stream, DispatchQueue(label: "backstep.watch"))
    FSEventStreamStart(stream)
    watchers[key] = stream
  }

  #else
    // TODO: watching a folder on iOS
    func watch(folder: String, for name: String) {}
  #endif

  // the alarm for a program, dispatching Events.Alarm in it every so many seconds, with since
  func every(seconds: Double, for name: String) {
    lock.lock()
    defer { lock.unlock() }
    guard alarms[name] == nil else { return }
    let timer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "backstep.alarm"))
    var since: String?
    timer.schedule(deadline: .now() + seconds, repeating: seconds)
    timer.setEventHandler { [unowned self] in
      let at = Self.now()
      var event: [String: Any] = ["at": at]
      if let since { event["since"] = since }
      since = at
      Task { try? await self.dispatch(name, "Events.Alarm", event) }
    }
    timer.resume()
    alarms[name] = timer
  }
}
