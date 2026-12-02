import AppKit
import SwiftUI
import Testing

@testable import Far_Cooler

/// Joining over the tunnel: the finished sheet, the link the block names, and
/// the block itself.
///
/// No test here runs the block through `ssh`. The CLI's `runner pipe`, which the
/// `ProxyCommand` names, is gone (ov-1537), so a tunneled runner can't connect.
struct TunnelJoinTests {
    // MARK: - The screen

    /// Every string the body of `view` hands to SwiftUI, found by reflecting
    /// over the value `body` returns. A sentence that is in the model but that
    /// the view never puts in its body is not among them, so this still fails
    /// when the sheet drops the note, which is what the test is for.
    ///
    /// It is not OCR on purpose. This test used to read the pixels with Vision,
    /// which fails on CI's virtual-machine Macs (ov-85), and the accessibility
    /// tree is empty for a hosting view no assistive technology has asked about.
    @MainActor
    private func texts(in view: some View) -> String {
        var found: [String] = []
        func walk(_ value: Any, depth: Int) {
            guard depth < 60 else { return }
            if let text = value as? String, !text.isEmpty, !found.contains(text) {
                found.append(text)
            }
            for child in Mirror(reflecting: value).children { walk(child.value, depth: depth + 1) }
        }
        walk(view.body, depth: 0)
        return found.joined(separator: " | ")
    }

    /// The last screen says what was left out and what to do, in the orange
    /// note, beside the headline that says nothing was added.
    @Test @MainActor func theFinishedSheetNamesATunnelThatCouldNotBeSetUp() {
        let lost = CeremonyRunner(
            id: "fc-1", label: "cosmo", alias: "", user: "you", host_key: "",
            reach: .tailcat(token: "tc"), pending: false)
        let joined = Joined([lost]).losing([lost], because: .couldNotKeep)

        let shown = texts(
            in: JoinFinishedView(
                headline: joined.headline, sentence: joined.summary ?? "", note: joined.note,
                configNote: nil, done: {}))

        #expect(shown.contains("No runners were added"), "\(shown)")
        #expect(
            shown.contains("set up the tunnel to cosmo"),
            "the sheet did not say what was left out: \(shown)")
        #expect(shown.contains("Done"), "\(shown)")
    }

    // MARK: - The stable path

    private func scratchHome() throws -> URL {
        let url = URL(fileURLWithPath: "/tmp/fc-t/h-\(UUID().uuidString.prefix(6))")
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    /// S6. The block names a link the app owns, and the link follows the app.
    @Test func theLinkFollowsTheAppWhereverItIsAndRefusesAPathThatWillVanish() throws {
        let home = try scratchHome()
        defer { try? FileManager.default.removeItem(at: home) }
        let link = StableCLI.url(home: home)

        #expect(!StableCLI.refresh(bundled: nil, at: link))
        #expect(!StableCLI.refresh(
            bundled: "/private/var/folders/x/AppTranslocation/U/d/Far Cooler.app/Contents/Resources/farcooler",
            at: link), "linked a path that is gone after the next launch")
        #expect(!FileManager.default.fileExists(atPath: link.path))

        #expect(StableCLI.refresh(bundled: "/Applications/Far Cooler.app/farcooler", at: link))
        #expect(try FileManager.default.destinationOfSymbolicLink(atPath: link.path)
            == "/Applications/Far Cooler.app/farcooler")
        // The app was renamed: the same link, a new destination.
        #expect(StableCLI.refresh(bundled: "/Applications/Far Cooler 2.app/farcooler", at: link))
        #expect(try FileManager.default.destinationOfSymbolicLink(atPath: link.path)
            == "/Applications/Far Cooler 2.app/farcooler")
        let mode = try FileManager.default.attributesOfItem(atPath: link.deletingLastPathComponent().path)[.posixPermissions] as? Int
        #expect(mode == 0o700)
    }

    @Test func theBlockNamesTheStableLinkAndNotTheBundle() {
        let runner = CeremonyRunner(
            id: "fc-1", label: "cosmo", alias: "", user: "you", host_key: JoinApplyTests.pin(1),
            reach: .tailcat(token: "t"), pending: false)
        let lines = SshConfig.block(for: runner, alias: "fc-cosmo", identity: ShellKey.directory)
        let proxy = lines.first { $0.contains("ProxyCommand") } ?? ""
        #expect(proxy.contains(StableCLI.word()), Comment(rawValue: proxy))
        #expect(!proxy.contains(".app"), "named the bundle: \(proxy)")
    }

    // MARK: - The block, as a fixture

    /// The block the app writes, with the parts that vary replaced by markers.
    /// `crates/daemon/tests/fixtures/app-ssh-block.txt` is this text, and
    /// `RemoteConversationTunnelTests` fills in the markers and reads it back — so
    /// the spelling it follows is the app's, never a copy of it.
    static func goldenBlock() -> String {
        let runner = CeremonyRunner(
            id: "@ID@", label: "x", alias: "", user: "@USER@", host_key: JoinApplyTests.pin(1),
            reach: .tailcat(token: "t"), pending: false)
        let entry = SshConfig.entry(
            for: runner, alias: "@ALIAS@", identity: URL(fileURLWithPath: "/@IDENTITY@"),
            program: "@PROGRAM@")
        return SshConfig.render([entry]).joined(separator: "\n") + "\n"
    }

    @Test func theFixtureBlockIsTheOneTheAppWrites() throws {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { url.deleteLastPathComponent() }
        let golden = try String(
            contentsOf: url.appendingPathComponent("crates/daemon/tests/fixtures/app-ssh-block.txt"),
            encoding: .utf8)
        #expect(golden == Self.goldenBlock(), "update crates/daemon/tests/fixtures/app-ssh-block.txt to:\n\(Self.goldenBlock())")
        // And the default program word is a quoted-if-needed ABSOLUTE path, the one
        // ssh will run: `%d` is unknown to ProxyCommand and not absolute for
        // KnownHostsCommand.
        let word = StableCLI.word()
        #expect(!word.contains("%d") && word.hasPrefix("/") || word.hasPrefix("'/"), Comment(rawValue: word))
    }
}
