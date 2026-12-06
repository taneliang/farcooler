import Foundation
import Testing

@testable import Far_Cooler

/// A typed name as the directory and the branch it becomes
/// (`WorktreeNaming.swift`). The composer shows both before anything is
/// created, so a rule that drifts from the daemon's previews a path that is
/// never made.
struct WorktreeNamingTests {
    // MARK: The directory

    @Test func theDirectoryKeepsLettersDigitsDashesAndUnderscores() {
        #expect(WorktreeName.slug("Rate_Limit-2") == "Rate_Limit-2")
    }

    @Test func caseSurvivesInADirectoryName() {
        #expect(WorktreeName.slug("Rate Limiting") == "Rate-Limiting")
    }

    @Test func everythingElseBecomesADashAndRunsCollapse() {
        #expect(WorktreeName.slug("fix: the (big) bug!") == "fix-the-big-bug")
    }

    @Test func aLetterWithAnAccentIsADashNotALetter() {
        #expect(WorktreeName.slug("café au lait") == "caf-au-lait")
    }

    @Test func theEndsOfADirectoryNameAreTrimmed() {
        #expect(WorktreeName.slug("--  x  --") == "x")
        #expect(WorktreeName.slug("!!!") == "")
    }

    @Test func aWorktreeLandsUnderItsRepositoryUnderWorktrees() {
        #expect(WorktreeName.path(repository: "My Repo", name: "Fix It") == "worktrees/My-Repo/Fix-It")
    }

    @Test func aNameIsTakenAtSixtyScalarsAndNotSixtyOne() {
        #expect(WorktreeName.isValid(String(repeating: "a", count: 60)))
        #expect(!WorktreeName.isValid(String(repeating: "a", count: 61)))
    }

    @Test func aNameOfOnlyPunctuationIsNotTaken() {
        #expect(!WorktreeName.isValid("?!"))
        #expect(!WorktreeName.isValid(""))
        #expect(WorktreeName.isValid("?!x"))
    }

    @Test func aNameIsShownAsTheSidebarWillCallIt() {
        #expect(WorktreeName.display("fix_the-bug") == "fix the bug")
        #expect(WorktreeName.display("Rate  Limiting!") == "Rate Limiting")
    }

    // MARK: The branch

    @Test func aBranchIsLowercasedAndDashed() {
        #expect(Branch.slug(from: "Fix the Login Bug") == "fix-the-login-bug")
    }

    @Test func aBranchDropsLeadingAndTrailingPunctuation() {
        #expect(Branch.slug(from: "  -- Fix it!! ") == "fix-it")
    }

    @Test func aBranchCollapsesRunsOfPunctuationToOneDash() {
        #expect(Branch.slug(from: "a, b; c...d") == "a-b-c-d")
    }

    @Test func aBranchKeepsLettersFromAnyScript() {
        #expect(Branch.slug(from: "Café Ünïcode") == "café-ünïcode")
    }

    @Test func theRunnersPrefixIsAppliedByTheClient() {
        #expect(Branch.slug(from: "Fix it", prefix: "e-liang/") == "e-liang/fix-it")
    }

    @Test func aLongSentenceIsCutAtFortyEightCharactersOfSlug() {
        let slug = Branch.slug(from: String(repeating: "a", count: 100))
        #expect(slug.count == 48)
    }

    @Test func aLongPrefixDoesNotEatTheSlugsBudget() {
        let prefix = String(repeating: "p", count: 30)
        let slug = Branch.slug(from: String(repeating: "a", count: 100), prefix: prefix)
        #expect(slug == prefix + String(repeating: "a", count: 48))
    }

    @Test func aCutThatLandsOnADashDoesNotLeaveOneBehind() {
        // 47 letters, then a space: the 48th character is the dash.
        let slug = Branch.slug(from: String(repeating: "a", count: 47) + " tail")
        #expect(slug == String(repeating: "a", count: 47))
    }

    @Test func aSentenceWithNothingNameableIsCalledWorktree() {
        #expect(Branch.slug(from: "?!…") == "worktree")
        #expect(Branch.slug(from: "", prefix: "me/") == "me/worktree")
    }
}

/// The order you were in terminals, which ⌘P walks (`VisitLog.swift`).
@MainActor
struct VisitLogTests {
    @Test func aTerminalNeverVisitedHasNoRank() {
        #expect(VisitLog().rank("t1") == 0)
    }

    @Test func laterVisitsRankHigher() {
        let log = VisitLog()
        log.visited("a")
        log.visited("b")
        #expect(log.rank("b") > log.rank("a") && log.rank("a") > 0)
    }

    @Test func visitingTheTerminalYouAreInChangesNothing() {
        let log = VisitLog()
        log.visited("a")
        log.visited("b")
        let before = log.rank("b")
        log.visited("b")
        #expect(log.rank("b") == before)
        #expect(log.isCurrent("b") && !log.isCurrent("a"))
    }

    @Test func goingBackMakesTheEarlierTerminalTheMostRecent() {
        let log = VisitLog()
        log.visited("a")
        log.visited("b")
        log.visited("a")
        #expect(log.rank("a") > log.rank("b"))
        #expect(log.current == "a")
    }

    @Test func aTerminalThatWentTakesItsHistoryAndItsCurrentPlace() {
        let log = VisitLog()
        log.visited("a")
        log.visited("b")
        log.forget("b")
        #expect(log.rank("b") == 0 && log.current == nil)
        log.forget("a")
        #expect(log.rank("a") == 0)
    }

    @Test func forgettingAnotherTerminalKeepsTheCurrentOne() {
        let log = VisitLog()
        log.visited("a")
        log.visited("b")
        log.forget("a")
        #expect(log.current == "b" && log.rank("b") > 0)
    }
}
