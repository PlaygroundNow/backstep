import Foundation
import SQLite3

/// Host functions most hosts provide, to merge into a program's own, e.g.
/// `Hosts.sql(file:)` for `Sql.Database.exec`.
public enum Hosts {
  /// `Run.Failures` over a folder, e.g. `example/.backstep/failures`: a program's failure files,
  /// each by its name, listed newest first, read whole or only their start, written and removed.
  /// `Run.Failure save` does the rest, in the index.
  public static func failures(folder: URL) -> [String: HostFunction] {
    // a file by its name, never outside the folder
    func file(_ call: HostCall) -> URL {
      folder.appendingPathComponent(((call["name"] as? String ?? "") as NSString).lastPathComponent)
    }
    return [
      "Run.Failures.list": { _ in
        ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [])
          .filter { $0.hasSuffix(".kdl") }.sorted(by: >)
      },
      "Run.Failures.read": { call in
        guard let limit = (call["limit"] as? NSNumber)?.intValue else {
          return try? String(contentsOf: file(call), encoding: .utf8)
        }
        guard let handle = FileHandle(forReadingAtPath: file(call).path) else { return nil }
        defer { try? handle.close() }
        return String(decoding: (try? handle.read(upToCount: limit)) ?? Data(), as: UTF8.self)
      },
      "Run.Failures.write": { call in
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try (call["text"] as? String ?? "").write(to: file(call), atomically: true, encoding: .utf8)
        return file(call).path
      },
      "Run.Failures.remove": { call in
        try? FileManager.default.removeItem(at: file(call))
        return nil
      },
    ]
  }

  /// `Sql.Database.exec` over a SQLite file, e.g. `example/.backstep/data.sqlite`. It takes a
  /// statement and its values. The values fill ?1, ?2 and so on, in order, one value or a list of
  /// them, e.g. `"values": 7`. It answers its rows, each with its columns.
  public static func sql(file: URL) throws -> [String: HostFunction] {
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    var opened: OpaquePointer?
    guard sqlite3_open(file.path, &opened) == SQLITE_OK, let database = opened else {
      throw BackstepError("Errors.DatabaseUnavailable", cause: ["file": file.path])
    }
    let lock = NSLock()
    let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    let exec: HostFunction = { call in try lock.withLock { try run(call) } }
    func run(_ call: HostCall) throws -> Any? {
      let sql = call["sql"] as? String ?? ""
      var prepared: OpaquePointer?
      guard sqlite3_prepare_v2(database, sql, -1, &prepared, nil) == SQLITE_OK, let statement = prepared else {
        throw BackstepError("Errors.SqlFailed", cause: ["sql": sql, "error": String(cString: sqlite3_errmsg(database))])
      }
      defer { sqlite3_finalize(statement) }

      // e.g. "values": [7, "Call Ana"], each bound to ?1, ?2 and so on, a boolean as 1 or 0
      let given = call["values"]
      let values: [Any] = given is NSNull ? [] : (given as? [Any]) ?? (given.map { [$0] } ?? [])
      for (offset, value) in values.enumerated() {
        let index = Int32(offset + 1)
        switch value {
        case let number as NSNumber where CFGetTypeID(number) == CFBooleanGetTypeID():
          sqlite3_bind_int64(statement, index, number.boolValue ? 1 : 0)
        case let number as NSNumber where CFNumberIsFloatType(number):
          sqlite3_bind_double(statement, index, number.doubleValue)
        case let number as NSNumber:
          sqlite3_bind_int64(statement, index, number.int64Value)
        case let text as String:
          sqlite3_bind_text(statement, index, text, -1, transient)
        default:
          sqlite3_bind_null(statement, index)
        }
      }

      var rows: [[String: Any]] = []
      while true {
        let step = sqlite3_step(statement)
        if step == SQLITE_DONE { break }
        guard step == SQLITE_ROW else {
          throw BackstepError("Errors.SqlFailed", cause: ["sql": sql, "error": String(cString: sqlite3_errmsg(database))])
        }
        var row: [String: Any] = [:]
        for column in 0..<sqlite3_column_count(statement) {
          let name = String(cString: sqlite3_column_name(statement, column))
          switch sqlite3_column_type(statement, column) {
          case SQLITE_INTEGER: row[name] = sqlite3_column_int64(statement, column)
          case SQLITE_FLOAT: row[name] = sqlite3_column_double(statement, column)
          case SQLITE_TEXT: row[name] = String(cString: sqlite3_column_text(statement, column))
          default: row[name] = NSNull()
          }
        }
        rows.append(row)
      }
      return rows
    }
    return ["Sql.Database.exec": exec]
  }

  /// `UI.Preferences`' `read` and `write`: the viewer's preferences, e.g. appearance=dark, in
  /// ~/.backstep/preferences.json, the CLI's file too, kept for every program the viewer runs. The
  /// index reads them over a screen's theme, so the host knows none of their names.
  public static let preferences: [String: HostFunction] = {
    let file = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".backstep/preferences.json")
    func read() -> [String: Any] {
      guard let data = try? Data(contentsOf: file) else { return [:] }
      return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    }
    return [
      "UI.Preferences.read": { _ in read() },
      "UI.Preferences.write": { call in
        var preferences = read()
        let name = call["name"] as? String ?? ""
        if let value = call["value"], !(value is NSNull) { preferences[name] = value } else { preferences[name] = nil }
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: preferences, options: [.prettyPrinted, .sortedKeys]).write(to: file, options: .atomic)
        return nil
      },
    ]
  }()

  /// `Index.Store`'s `read` and `write`: a package's text by its module, from the file it was read from.
  public static let store: [String: HostFunction] = [
    "Index.Store.read": { call in
      let file = try fileOf(call)
      return try String(contentsOfFile: file, encoding: .utf8)
    },
    "Index.Store.write": { call in
      let file = try fileOf(call)
      let text = call["text"] as? String ?? ""
      // the same text isn't written, so a folder watched sees no change
      if (try? String(contentsOfFile: file, encoding: .utf8)) == text { return nil }
      try text.write(toFile: file, atomically: true, encoding: .utf8)
      return nil
    },
  ]

  /// `Host.Http.fetch`, a request to another server answered with its status and body as text,
  /// and `Host.Secrets.read`, a secret by name from the environment's variables, as the CLI's host
  /// has them. Later, the Keychain.
  public static let network: [String: HostFunction] = [
    "Host.Http.fetch": { call in
      let url = call["url"] as? String ?? ""
      guard let target = URL(string: url) else {
        throw BackstepError("Host.FetchFailed", cause: ["url": url, "message": "not a URL"])
      }
      var request = URLRequest(url: target)
      request.httpMethod = call["method"] as? String ?? "GET"
      for (name, value) in call["headers"] as? [String: Any] ?? [:] {
        request.setValue("\(value)", forHTTPHeaderField: name)
      }
      if let body = call["body"] as? String { request.httpBody = Data(body.utf8) }
      do {
        let (data, response) = try await URLSession.shared.data(for: request)
        return [
          "status": (response as? HTTPURLResponse)?.statusCode ?? 0,
          "body": String(decoding: data, as: UTF8.self),
        ]
      } catch {
        throw BackstepError("Host.FetchFailed", cause: ["url": url, "message": error.localizedDescription])
      }
    },
    "Host.Secrets.read": { call in
      // nothing if it's unset or empty
      ProcessInfo.processInfo.environment[call["name"] as? String ?? ""].flatMap { $0.isEmpty ? nil : $0 }
    },
  ]

  // a package's file, by its module, e.g. example/todo.kdl
  static func fileOf(_ call: HostCall) throws -> String {
    let module = call["module"] as? String ?? ""
    guard let file = call.program.packages.first(where: { $0.module == module })?.file else {
      throw BackstepError("Errors.ModuleNotFound", cause: ["module": module])
    }
    return file
  }
}
