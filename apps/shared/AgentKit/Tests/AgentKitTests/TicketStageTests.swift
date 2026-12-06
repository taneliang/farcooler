import Foundation
import Testing

@testable import AgentKit

/// Where a ticket is on the line (ov-872). The Plan, the sidebar and the
/// widgets all read these four facts off the stage.
struct TicketStageTests {
    @Test func onlyLandedAndDroppedTicketsAreOffTheLine() {
        let off = TicketStage.allCases.filter { !$0.isLive }
        #expect(Set(off) == [.landed, .dropped])
    }

    @Test func aTicketIsPastWaitingOnceWorkOrTheOwnerHasIt() {
        let past = TicketStage.allCases.filter(\.isPastWaiting)
        #expect(Set(past) == [.building, .reviewing, .needsYou, .landing, .unknown])
    }

    @Test func aStageThisBuildHasNeverSeenReadsAsUnknown() throws {
        let stages = try JSONDecoder().decode(
            [TicketStage].self, from: Data(#"["building","needs_you","parked_on_mars"]"#.utf8))
        #expect(stages == [.building, .needsYou, .unknown])
    }

    @Test func eachStageIsSaidInTitleCase() {
        #expect(TicketStage.needsYou.word == "Needs You")
        #expect(TicketStage.reviewing.word == "In Review")
        #expect(TicketStage.building.word == "Building")
        #expect(TicketStage.landed.word == "Landed")
    }

    @Test func noTwoStagesShareAGlyphInTheOneTree() {
        let glyphs = TicketStage.allCases.map { OneTreeGlyph.ticket($0) }
        #expect(Set(glyphs).count == glyphs.count)
    }
}
