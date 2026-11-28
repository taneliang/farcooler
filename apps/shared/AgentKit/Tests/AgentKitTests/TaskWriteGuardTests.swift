import Foundation
import Testing

@testable import AgentKit

/// **No AgentKit source names a task write the orchestrator owns** (ov-184):
/// the orchestrator creates, edits and moves tickets, through the CLI. This is
/// the half of the old phone guard that reads code the Mac app still compiles
/// (ov-1497).
struct TaskWriteGuardTests {
    /// The task writes the orchestrator owns.
    static let writes = ["task.create", "task.update", "task.set_status", "task.move", "task.block"]

    /// Each task write a source in `texts` names, as "method in file".
    static func taskWrites(in texts: [(String, String)]) -> [String] {
        texts.flatMap { name, text in
            writes.filter { text.contains("\"\($0)\"") }.map { "\($0) in \(name)" }
        }
    }

    /// Every Swift file under `directory`, as its name and its text.
    static func sources(under directory: URL) throws -> [(String, String)] {
        let walker = try #require(FileManager.default.enumerator(at: directory, includingPropertiesForKeys: nil))
        return try walker.compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }.map {
            ($0.lastPathComponent, try String(contentsOf: $0, encoding: .utf8))
        }
    }

    @Test("No AgentKit source names task.create, task.update or task.set_status")
    func noSourceNamesATaskWrite() throws {
        let root = try #require(TestRepository.root(), "cannot find the repository")
        let texts = try Self.sources(under: root.appendingPathComponent("apps/shared/AgentKit/Sources"))
        #expect(texts.count > 50, "found \(texts.count) sources, so this proves nothing")
        // Proves the scan reads string literals: the answer's write, where it is named.
        #expect(texts.contains { $0.0 == "ShellNavigation.swift" && $0.1.contains("\"task.note\"") })
        let named = Self.taskWrites(in: texts)
        #expect(named.isEmpty, "a task write the orchestrator owns: \(named)")
    }

    @Test("A planted task write is found, in a folder inside the sources too")
    func aPlantedTaskWriteIsFound() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("ov184-\(UUID().uuidString)")
        let inner = dir.appendingPathComponent("Inner")
        try FileManager.default.createDirectory(at: inner, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        try "let m = \"task.create\"\n".write(
            to: inner.appendingPathComponent("Planted.swift"), atomically: true, encoding: .utf8)
        try "let m = \"task.note\"\n".write(
            to: dir.appendingPathComponent("Answer.swift"), atomically: true, encoding: .utf8)
        #expect(Self.taskWrites(in: try Self.sources(under: dir)) == ["task.create in Planted.swift"])
    }
}
