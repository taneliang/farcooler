import Foundation
import Testing

@testable import AgentKit

/// What the tray says an agent is doing right now: the one row that is still
/// moving, or nothing.
struct AgentTrayActivityTests {
    private func row(_ kind: AgentRow.Kind) -> AgentRow { AgentRow(id: "row", ord: 1, rev: 1, kind: kind) }

    private func tool(_ name: String, _ summary: String, _ status: AgentRow.Status) -> AgentRow {
        row(.tool(AgentRow.Tool(name: name, summary: summary, status: status, diff: [])))
    }

    @Test func aRunningToolIsNamedWithWhatItIsDoing() {
        #expect(AgentTray.Activity(tool("Bash", "cargo test", .running)) == .tool("Bash cargo test"))
    }

    @Test func aRunningToolWithNoSummaryIsJustItsName() {
        #expect(AgentTray.Activity(tool("Task", "", .running)) == .tool("Task"))
    }

    @Test func aToolThatHasEndedIsNotActivity() {
        for status in [AgentRow.Status.done, .failed, .ended("Killed")] {
            #expect(AgentTray.Activity(tool("Bash", "ls", status)) == .none, "\(status)")
        }
    }

    @Test func onlyThinkingThatHasNotEndedIsActivity() {
        #expect(AgentTray.Activity(row(.thinking(AgentRow.Thinking(startedMs: 1, endedMs: nil)))) == .thinking)
        #expect(AgentTray.Activity(row(.thinking(AgentRow.Thinking(startedMs: 1, endedMs: 9)))) == .none)
    }

    @Test func aRowThatIsNeitherIsNotActivity() {
        #expect(AgentTray.Activity(row(.unknown("from-the-future"))) == .none)
    }
}
