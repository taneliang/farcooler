import Foundation
import Testing

@testable import AgentKit

/// Two small readings of what an agent sends: a switch among its settings,
/// and the pictures waiting with a queued prompt.
struct AgentEventFlagsTests {
    private func option(kind: String, value: String) -> ConfigOption {
        ConfigOption(
            id: "o", name: "O", description: "", category: "", kind: kind, currentValue: value, options: [])
    }

    @Test func aSettingIsASwitchOnlyWhenItsKindSaysBoolean() {
        #expect(option(kind: "boolean", value: "true").isBoolean)
        #expect(!option(kind: "select", value: "true").isBoolean)
        #expect(!option(kind: "toggle", value: "true").isBoolean)
    }

    @Test func aSwitchIsOnOnlyForTheWordTrue() {
        #expect(option(kind: "boolean", value: "true").isOn)
        #expect(!option(kind: "boolean", value: "false").isOn)
        #expect(!option(kind: "boolean", value: "True").isOn)
    }

    @Test func aQueuedPromptCountsItsPictures() throws {
        let some = try JSONDecoder().decode(
            QueuedPrompt.self,
            from: Data(#"{"id":"q","text":"","images":[{"mime":"image/png"},{"mime":"image/jpeg"}]}"#.utf8))
        #expect(some.imageCount == 2)
        let none = try JSONDecoder().decode(QueuedPrompt.self, from: Data(#"{"id":"q","text":"hi"}"#.utf8))
        #expect(none.imageCount == 0)
    }

    @Test func aDeadLinkIsOneThatDidNotAnswer() {
        #expect(!LinkRevival.Probe.answered.linkIsDead)
        #expect(LinkRevival.Probe.silent.linkIsDead)
        #expect(LinkRevival.Probe.dropped.linkIsDead)
    }
}
