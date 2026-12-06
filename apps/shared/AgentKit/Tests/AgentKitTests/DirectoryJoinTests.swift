import Foundation
import Testing

@testable import AgentKit

/// Which teams a new runner may join, and which one it joins when nobody
/// chooses (ruling R-67).
struct DirectoryJoinTests {
    private func team(_ id: String, personal: Bool = false, role: String) -> DirectoryTeam {
        DirectoryTeam(id: id, name: id, isPersonal: personal, role: role)
    }

    @Test func aBillingMemberCannotAddARunner() {
        #expect(team("a", role: "admin").canHoldRunners)
        #expect(team("a", role: "member").canHoldRunners)
        #expect(!team("a", role: "billing").canHoldRunners)
        #expect(!team("a", role: "").canHoldRunners)
    }

    @Test func thePickerOffersOnlyTeamsARunnerCanJoin() {
        let me = DirectoryMe(
            account: "x", teams: [team("p", personal: true, role: "billing"), team("t", role: "member")])
        #expect(me.joinable.map(\.id) == ["t"])
    }

    @Test func aRunnerJoinsThePersonalTeamUnlessItIsOffLimits() {
        let team1 = team("team", role: "admin")
        let personal = team("personal", personal: true, role: "admin")
        #expect(DirectoryMe(account: "x", teams: [team1, personal]).defaultTeam?.id == "personal")
        let blocked = team("personal", personal: true, role: "billing")
        #expect(DirectoryMe(account: "x", teams: [blocked, team1]).defaultTeam?.id == "team")
        #expect(DirectoryMe(account: "x", teams: [blocked]).defaultTeam == nil)
    }
}
