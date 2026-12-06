import Foundation
import Testing

@testable import AgentKit

/// An agent's role as the Plan's sidebar names it (ov-503, ov-872).
struct PlanAgentRoleTests {
    @Test func eachRoleIsSaidAsOneWord() {
        #expect(PlanAgentRole.orchestrator.word == "Orchestrator")
        #expect(PlanAgentRole.builder.word == "Builder")
        #expect(PlanAgentRole.reviewer.word == "Reviewer")
        #expect(PlanAgentRole.lander.word == "Lander")
        #expect(PlanAgentRole.unknown.word == "Agent")
    }

    @Test func aRoleANewerRunnerInventedIsJustAnAgent() throws {
        let roles = try JSONDecoder().decode(
            [PlanAgentRole].self, from: Data(#"["reviewer","archivist"]"#.utf8))
        #expect(roles == [.reviewer, .unknown])
        #expect(roles.map(\.word) == ["Reviewer", "Agent"])
    }
}
