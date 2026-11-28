// swift-tools-version: 5.10
import PackageDescription

// The launcher's Mac apps. Backstep, the browser: a Dock app that opens to the launcher's home and
// draws each program's screens natively, talking to the service over HTTP. Backstep Service: the
// host for the launcher, launcher/launcher.kdl, with the Desktop package's callouts, drawing its
// tray, which keeps every program running. build.sh makes Backstep.app, the service inside it as
// a login item with its LaunchAgent.
let package = Package(
  name: "Launcher",
  platforms: [.macOS(.v14)],
  products: [
    .executable(name: "BackstepService", targets: ["Launcher"]),
    .executable(name: "BackstepBrowser", targets: ["Browser"]),
  ],
  dependencies: [.package(path: "../../swift")],
  targets: [
    .executableTarget(name: "Launcher", dependencies: [.product(name: "Backstep", package: "swift")]),
    .executableTarget(
      name: "Browser",
      dependencies: [.product(name: "Backstep", package: "swift"), .product(name: "BackstepUI", package: "swift")]),
  ]
)
