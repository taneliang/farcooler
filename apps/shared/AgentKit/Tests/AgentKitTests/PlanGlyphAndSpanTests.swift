import Foundation
import Testing

@testable import AgentKit

/// The small readings the plan sidebar and the one tree share.
struct PlanGlyphAndSpanTests {
    @Test func aSpanReadsInTheLargestWholeUnit() {
        #expect(PlanWords.span(0) == "0 min")
        #expect(PlanWords.span(59 * 60_000 + 59_000) == "59 min")
        #expect(PlanWords.span(60 * 60_000) == "1 h")
        #expect(PlanWords.span(23 * 3_600_000 + 59 * 60_000) == "23 h")
        #expect(PlanWords.span(24 * 3_600_000) == "1 d")
        #expect(PlanWords.span(3 * 86_400_000 + 7_200_000) == "3 d")
    }

    @Test func aSpanNeverGoesNegative() {
        #expect(PlanWords.span(-90 * 60_000) == "0 min")
    }

    @Test func aCardsMarkFollowsItsBoardStatus() {
        #expect(PlanCardGlyph(TaskStatus.done) == PlanCardGlyph.done)
        #expect(PlanCardGlyph(TaskStatus.inProgress) == PlanCardGlyph.inProgress)
        #expect(PlanCardGlyph(TaskStatus.inReview) == PlanCardGlyph.inProgress)
        for status in [TaskStatus.backlog, .todo, .needsDecision, .cancelled] {
            #expect(PlanCardGlyph(status) == .notStarted, "\(status)")
        }
    }

    @Test func aCardsMarkFollowsTheCoresGlyph() {
        #expect(PlanCardGlyph(WireGlyph.done) == .done)
        #expect(PlanCardGlyph(WireGlyph.inProgress) == .inProgress)
        #expect(PlanCardGlyph(WireGlyph.notStarted) == .notStarted)
    }

    @Test func aThemeThatIsPausedOrDoneSaysSoInTheTree() {
        #expect(OneTreeGlyph.theme(state: "paused") == "pause.circle")
        #expect(OneTreeGlyph.theme(state: "done") == "checkmark.circle")
        #expect(OneTreeGlyph.theme(state: "active") == OneTreeGlyph.plan)
        #expect(OneTreeGlyph.theme(state: "something new") == OneTreeGlyph.plan)
    }

    @Test func anAgentsDotIsFilledOnlyWhileItWorks() {
        #expect(OneTreeGlyph.agent(working: true) == "circle.fill")
        #expect(OneTreeGlyph.agent(working: false) == "circle")
        #expect(OneTreeGlyph.terminal(isAgent: true) == "sparkles")
        #expect(OneTreeGlyph.terminal(isAgent: false) == "terminal")
    }

    @Test func aTasksGlyphInTheTreeIsTheBoardsGlyph() {
        for status in TaskStatus.allCases {
            #expect(OneTreeGlyph.task(status) == TaskStatusGlyph.name(status))
        }
        #expect(Set(TaskStatus.allCases.map(TaskStatusGlyph.name)).count == TaskStatus.allCases.count)
    }
}
