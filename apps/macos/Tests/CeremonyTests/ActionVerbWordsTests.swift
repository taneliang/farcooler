import AgentKit
import Foundation
import Testing

@testable import Far_Cooler

/// What each action verb says, what it is about, and what it settles
/// (`ActionOutcome.swift`), and the words for a runner that refuses a click
/// before it is sent.
struct ActionVerbWordsTests {
    @Test func aFailureLeadNamesWhatDidNotHappenToTheSubject() {
        #expect(ActionVerb.stop.lead("“agent”") == "Couldn’t stop “agent”.")
        #expect(ActionVerb.unhide.lead("fix-it") == "Couldn’t show fix-it again.")
        #expect(ActionVerb.reorder.lead("fix-it") == "Couldn’t reorder the worktrees beside fix-it.")
    }

    @Test func aNoticeHasNoLeadOfItsOwn() {
        #expect(ActionVerb.notice.lead("anything") == "")
    }

    @Test func eachVerbIsAboutTheKindOfThingItActsOn() {
        #expect(ActionVerb.stop.target == .terminal && ActionVerb.rename.target == .terminal)
        #expect(ActionVerb.setRole.target == .terminal)
        #expect(ActionVerb.hide.target == .worktree && ActionVerb.move.target == .worktree)
        #expect(ActionVerb.startOrchestrator.target == .workspace && ActionVerb.wakeOnAnswer.target == .workspace)
        #expect(ActionVerb.resumeBranch.target == .other && ActionVerb.notice.target == .other)
    }

    @Test func aWorkedCloseSettlesAStopRefusedBefore() {
        #expect(ActionVerb.close.family == [.stop, .restart, .close, .dismissLost])
        #expect(ActionVerb.stop.family.contains(.close))
    }

    @Test func hideAndShowAgainSettleEachOtherAndNothingElse() {
        #expect(ActionVerb.hide.family == [.hide, .unhide])
        #expect(ActionVerb.unhide.family == [.hide, .unhide])
        #expect(!ActionVerb.hide.family.contains(.reorder))
    }

    @Test func aVerbOutsideAFamilySettlesOnlyItself() {
        #expect(ActionVerb.rename.family == [.rename])
        #expect(ActionVerb.move.family == [.move])
    }

    @Test func aRunnerNotReadyYetIsToldToWaitInAMoment() {
        let wait = "That runner isn’t ready yet. Try again in a moment."
        #expect(ActionCopy.refused(.connected) == wait)
        #expect(ActionCopy.refused(.connecting) == wait)
        #expect(ActionCopy.refused(.reconnecting(attempt: 3)) == wait)
    }

    @Test func aRunnerThatRemovedThisMacSaysSoInThePeopleWords() {
        #expect(ActionCopy.refused(.removed) == RunnerPeople.removedBody)
        #expect(ActionCopy.refused(.noAccess) == RunnerPeople.noAccessBody)
        #expect(RunnerPeople.removedBody != RunnerPeople.noAccessBody)
    }

    @Test func aPublicKeyRefusalIsAConnectionFailureAndAnArgumentErrorIsNot() {
        #expect(ActionCopy.isConnection("user@host: Permission denied (publickey)."))
        #expect(ActionCopy.isConnection("Write failed: Broken pipe"))
        #expect(!ActionCopy.isConnection("error: unexpected argument '--frobnicate' found"))
    }

    @Test func aFailureSentenceIsItsLeadThenItsReason() {
        let said = ActionCopy.sentence(.hide, subject: "fix-it", message: "code: host-offline")
        #expect(said == "Couldn’t hide fix-it. The runner is offline.")
    }
}
