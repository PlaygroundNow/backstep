// swift-tools-version: 5.10
import PackageDescription

// Backstep for Swift: the runtime in JavaScriptCore, and host functions as Swift callouts, to
// embed in any app, e.g. the launcher in launcher/macos. `npm run bundle` at the repo's root
// writes Resources/runtime.js and copies the core and the web renderer into Resources/core and
// Resources/web, so an app needs nothing else. BackstepUI draws a program's screens natively.
let package = Package(
  name: "Backstep",
  platforms: [.macOS(.v14), .iOS(.v17)],
  products: [
    .library(name: "Backstep", targets: ["Backstep"]),
    .library(name: "BackstepUI", targets: ["BackstepUI"]),
    .executable(name: "bs-swift", targets: ["bs-swift"]),
  ],
  targets: [
    .target(
      name: "Backstep",
      resources: [.copy("Resources/runtime.js"), .copy("Resources/core"), .copy("Resources/web")],
      linkerSettings: [.linkedLibrary("sqlite3")]
    ),
    // UI.Renderer.macos: a program's screens drawn natively, in SwiftUI
    .target(name: "BackstepUI", dependencies: ["Backstep"]),
    .executableTarget(name: "bs-swift", dependencies: ["Backstep"]),
  ]
)
