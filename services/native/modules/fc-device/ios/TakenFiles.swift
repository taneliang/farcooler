#if os(iOS)
import Foundation
import UIKit
import UniformTypeIdentifiers

/// Files pasted into the app or dropped on it: each is copied into the app's own temporary folder, as the system's is gone
/// once it has been handed over. Each begins to be read as it is added. A Mac's message box (MacHand.swift) and an iPhone's
/// (WordsRoom.swift) both take them by this.
final class TakenFiles {
  private let group = DispatchGroup(), lock = NSLock()
  private var count = 0, files = [Int: [String: Any]](), unreadable = 0

  /// `picture`: it is to be read as one, and what comes is no file unless it is.
  func add(_ provider: NSItemProvider, picture: Bool = false) {
    let index = count, kind = picture ? UTType.image : .data
    count += 1
    group.enter()
    let done: (URL?) -> Void = { [self] url in
      let file = url.flatMap { Self.keep($0, picture: picture) }
      lock.lock()
      if let file { files[index] = file } else { unreadable += 1 }
      lock.unlock()
      group.leave()
    }
    let type = provider.registeredTypeIdentifiers.first { $0 != UTType.fileURL.identifier && (UTType($0)?.conforms(to: kind) ?? false) }
    if let type {
      // The system's copy is gone when this returns, so ours is made inside it.
      provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in done(url) }
    } else {
      provider.loadDataRepresentation(forTypeIdentifier: UTType.fileURL.identifier) { data, _ in
        done(data.flatMap { URL(dataRepresentation: $0, relativeTo: nil) })
      }
    }
  }

  /// Says what there is of all that was added, in that order, and how many couldn't be read.
  func tell(_ said: @escaping ([String: Any]) -> Void) {
    group.notify(queue: .main) { [self] in
      said(["files": files.sorted { $0.key < $1.key }.map(\.value), "unreadable": unreadable])
    }
  }

  /// A folder is left out.
  private static func keep(_ from: URL, picture: Bool) -> [String: Any]? {
    let scoped = from.startAccessingSecurityScopedResource()
    defer { if scoped { from.stopAccessingSecurityScopedResource() } }
    var folder: ObjCBool = false
    guard FileManager.default.fileExists(atPath: from.path, isDirectory: &folder), !folder.boolValue else { return nil }
    let room = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    var to = room.appendingPathComponent(from.lastPathComponent)
    var type = UTType(filenameExtension: from.pathExtension)
    if picture, type != .svg, UIImage(contentsOfFile: from.path) == nil { return nil }
    do {
      try FileManager.default.createDirectory(at: room, withIntermediateDirectories: true)
      // No agent reads HEIC or TIFF, which a photo or a screenshot can come as: such a picture goes as JPEG.
      if let type, type.conforms(to: .image), ![UTType.png, .jpeg, .gif, .webP, .svg].contains(type), let jpeg = UIImage(contentsOfFile: from.path)?.jpegData(compressionQuality: 0.9) {
        to = to.deletingPathExtension().appendingPathExtension("jpg")
        try jpeg.write(to: to)
      } else {
        try FileManager.default.copyItem(at: from, to: to)
      }
      type = UTType(filenameExtension: to.pathExtension)
      let size = try to.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
      return ["uri": to.absoluteString, "name": to.lastPathComponent, "type": type?.preferredMIMEType ?? "", "size": size]
    } catch {
      return nil
    }
  }
}
#endif
