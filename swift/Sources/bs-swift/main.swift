import Backstep
import Foundation

// bs-swift <file.kdl> '<command>'    runs the command in JavaScriptCore and prints its answer as JSON,
//                                   e.g. bs-swift example/todo.kdl 'Todo.Todo open'
let arguments = CommandLine.arguments.dropFirst()
guard let entry = arguments.first, let command = arguments.dropFirst().first else {
  print("bs-swift <file.kdl> '<command>'")
  exit(1)
}

let folder = URL(fileURLWithPath: entry).deletingLastPathComponent()
let core = URL(fileURLWithPath: #filePath)
  .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
  .deletingLastPathComponent().appendingPathComponent("core")

do {
  var host = Hosts.store.merging(Hosts.network) { $1 }.merging(Hosts.preferences) { $1 }
  host.merge(try Hosts.sql(file: folder.appendingPathComponent(".backstep/data.sqlite"))) { $1 }
  host.merge(Hosts.failures(folder: folder.appendingPathComponent(".backstep/failures"))) { $1 }
  let program = try await Program(entry: entry, core: core, host: host)
  let answer = try await program.run(command)
  if let answer {
    let json = try JSONSerialization.data(withJSONObject: answer, options: [.fragmentsAllowed, .prettyPrinted, .sortedKeys])
    print(String(decoding: json, as: UTF8.self))
  }
} catch {
  print(error)
  exit(1)
}
