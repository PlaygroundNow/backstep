// Draws an SVG into a PNG of a size, keeping its transparency, which Quick Look's thumbnails fill
// white, e.g. the logo's corners outside its rounded tile: swift render-icon.swift in.svg out.png 1024
import AppKit

let arguments = CommandLine.arguments
guard arguments.count == 4, let image = NSImage(contentsOfFile: arguments[1]), let size = Int(arguments[3]) else {
  FileHandle.standardError.write("usage: swift render-icon.swift in.svg out.png size\n".data(using: .utf8)!)
  exit(1)
}
let bitmap = NSBitmapImageRep(
  bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: 4,
  hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
image.draw(in: NSRect(x: 0, y: 0, width: size, height: size))
NSGraphicsContext.restoreGraphicsState()
try! bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: arguments[2]))
