import Foundation
import Testing

@testable import AgentKit

/// The two refusals that share a code with something else, told apart by the
/// runner's `what` (ov-838, ov-963). Reading either one off the code alone
/// would send a person to the wrong fix: update a runner mid-upgrade, or wait
/// a day when the refusal was a taken device.
struct RunnerRefusalWordsTests {
    @Test func theDailyLimitNeedsTheCodeAndTheReason() {
        #expect(RunnerRefusal.isAddLimit(word: "resource-conflict", what: "add_limit"))
        #expect(!RunnerRefusal.isAddLimit(word: "resource-conflict", what: "device_taken"))
        #expect(!RunnerRefusal.isAddLimit(word: "resource-conflict", what: nil))
        #expect(!RunnerRefusal.isAddLimit(word: "forbidden", what: "add_limit"))
        #expect(!RunnerRefusal.isAddLimit(word: nil, what: "add_limit"))
    }

    @Test func aRunnerMidUpgradeNeedsTheCodeAndTheReason() {
        #expect(RunnerRefusal.isCutoverHeld(word: "version-incompatible", what: "cutover_held"))
        #expect(!RunnerRefusal.isCutoverHeld(word: "version-incompatible", what: nil))
        #expect(!RunnerRefusal.isCutoverHeld(word: "version-incompatible", what: "add_limit"))
        #expect(!RunnerRefusal.isCutoverHeld(word: "resource-conflict", what: "cutover_held"))
    }

    @Test func aRunnerMidUpgradeIsToldNotToUpdate() {
        let trouble = RunnerRefusal.trouble(
            forWord: "version-incompatible", what: "cutover_held", message: "raw words", otherwise: "Generic.")
        #expect(trouble.sentence == RunnerRefusal.cutoverHeldSentence)
        #expect(trouble.sentence.contains("Don’t update"))
        #expect(trouble.transcript == nil)
    }

    @Test func theDailyLimitSaysWhenToTryAgain() {
        let trouble = RunnerRefusal.trouble(
            forWord: "resource-conflict", what: "add_limit", message: "raw words", otherwise: "Generic.")
        #expect(trouble.sentence == RunnerRefusal.addLimitSentence)
        #expect(trouble.sentence.contains("tomorrow"))
        #expect(trouble.transcript == nil)
    }

    @Test func aRefusalThatIsNeitherFallsThroughToTheSentenceForItsCode() {
        let plain = RunnerRefusal.trouble(forWord: "resource-conflict", message: "m", otherwise: "Generic.")
        let withWhat = RunnerRefusal.trouble(
            forWord: "resource-conflict", what: "device_taken", message: "m", otherwise: "Generic.")
        #expect(withWhat == plain)
        #expect(withWhat.sentence != RunnerRefusal.addLimitSentence)
        let unreadable = RunnerRefusal.trouble(forWord: "from-the-future", what: nil, message: "m", otherwise: "Generic.")
        #expect(unreadable.sentence == "Generic.")
        #expect(unreadable.transcript == "m")
    }
}
