import Foundation
import Testing

@testable import AgentKit

/// A path inside a worktree, with `.` and `..` worked out. A link that climbs
/// out of the worktree leads nowhere, never to a file elsewhere on the disk.
struct FilesNormalizedTests {
    @Test func dotsAndDoubledSlashesDisappear() {
        #expect(FilesPaths.normalized("a/./b//c") == "a/b/c")
        #expect(FilesPaths.normalized("/a/b") == "a/b")
    }

    @Test func dotDotRemovesTheDirectoryBeforeIt() {
        #expect(FilesPaths.normalized("a/b/../c") == "a/c")
        #expect(FilesPaths.normalized("a/b/../../c") == "c")
    }

    @Test func climbingAboveTheRootIsNil() {
        #expect(FilesPaths.normalized("../etc/passwd") == nil)
        #expect(FilesPaths.normalized("a/../../b") == nil)
    }

    @Test func nothingLeftIsNil() {
        #expect(FilesPaths.normalized("") == nil)
        #expect(FilesPaths.normalized(".") == nil)
        #expect(FilesPaths.normalized("a/..") == nil)
    }
}
