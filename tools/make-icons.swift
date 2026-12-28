// Rebuild the extension artwork on macOS with `swift tools/make-icons.swift`.
import CoreGraphics
import CoreText
import Foundation
import ImageIO

let directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    .deletingLastPathComponent().appendingPathComponent("extension/icons")
try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)

let space = CGColorSpace(name: CGColorSpace.sRGB)!
let colors: [CGFloat] = [
    0.038, 0.621, 0.520, 1,
    0.031, 0.498, 0.443, 1,
    0.011, 0.371, 0.359, 1
]
let gradient = CGGradient(colorSpace: space, colorComponents: colors,
                          locations: [0, 0.55, 1], count: 3)!
let font = CTFontCreateWithName("PingFangSC-Semibold" as CFString, 100, nil)
var character = "译".utf16.first!
var glyph: CGGlyph = 0
precondition(CTFontGetGlyphsForCharacters(font, &character, &glyph, 1))
let mark = CTFontCreatePathForGlyph(font, glyph, nil)!
let bounds = mark.boundingBoxOfPath

for size in [16, 32, 48, 128] {
    let bitmap = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8,
                           bytesPerRow: 0, space: space,
                           bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let scale = CGFloat(size) / 100
    bitmap.scaleBy(x: scale, y: scale)
    bitmap.addPath(CGPath(roundedRect: CGRect(x: 0, y: 0, width: 100, height: 100),
                          cornerWidth: 24, cornerHeight: 24, transform: nil))
    bitmap.clip()
    bitmap.drawLinearGradient(gradient, start: CGPoint(x: 20, y: 100),
                              end: CGPoint(x: 80, y: 0), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
    let factor = (size == 16 ? 79 : 70) / max(bounds.width, bounds.height)
    bitmap.translateBy(x: 50, y: 50)
    bitmap.scaleBy(x: factor, y: factor)
    bitmap.translateBy(x: -bounds.midX, y: -bounds.midY)
    bitmap.addPath(mark)
    bitmap.setFillColor(gray: 1, alpha: 1)
    bitmap.fillPath()

    let file = directory.appendingPathComponent("icon\(size).png")
    let png = CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(png, bitmap.makeImage()!, nil)
    precondition(CGImageDestinationFinalize(png))
}
