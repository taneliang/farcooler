import Foundation
import Testing

@testable import AgentKit

/// A ruling stands until a person keeps or reverses it (ov-304, ov-736).
struct PlanRulingStateTests {
    private func ruling(_ number: Int, _ state: RulingState, settledAt: Int64? = nil) -> PlanRuling {
        PlanRuling(
            id: "r\(number)", number: number, decision: "D\(number)", why: "w", reversal: "r", state: state,
            settledAt: settledAt)
    }

    @Test func onlyAStandingRulingIsOpen() {
        #expect(ruling(1, .standing).isStanding)
        for state in [RulingState.confirmed, .reversed, .unknown] {
            #expect(!ruling(1, state).isStanding, "\(state)")
        }
    }

    @Test func onlyAConfirmedRulingIsKept() {
        #expect(ruling(1, .confirmed).isKept)
        for state in [RulingState.standing, .reversed, .unknown] {
            #expect(!ruling(1, state).isKept, "\(state)")
        }
    }

    @Test func theOpenListHoldsOnlyWhatStands() {
        let plan = PlanModel(rulings: [ruling(1, .standing), ruling(2, .confirmed, settledAt: 5), ruling(3, .standing)])
        #expect(plan.openRulings.map(\.number) == [1, 3])
    }

    @Test func settledRulingsListNewestSettledFirstAndTheHigherNumberBreaksATie() {
        let plan = PlanModel(rulings: [
            ruling(1, .confirmed, settledAt: 10), ruling(2, .reversed, settledAt: 30),
            ruling(3, .confirmed, settledAt: 10), ruling(4, .standing),
        ])
        #expect(plan.pastRulings.map(\.number) == [2, 3, 1])
    }

    @Test func aRulingStateThisBuildHasNeverSeenReadsAsUnknown() throws {
        let states = try JSONDecoder().decode(
            [RulingState].self, from: Data(#"["confirmed","vetoed"]"#.utf8))
        #expect(states == [.confirmed, .unknown])
    }

    @Test func theRulingsOwnerIsWhoeverTheRunnerHasNotYetNamed() {
        #expect(RulingActions.isOwner(nil))
        #expect(RulingActions.isOwner(""))
        #expect(!RulingActions.isOwner("Bob"))
        #expect(!RulingActions.isOwner(RunnerPeople.released))
    }
}
