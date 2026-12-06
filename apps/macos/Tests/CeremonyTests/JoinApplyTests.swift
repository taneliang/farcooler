import Foundation
import Testing

@testable import Far_Cooler

/// What accepting a reply does on this Mac.
///
/// **The rule.** A runner `ssh` can be told about is listed, and, when this
/// Mac writes `~/.ssh/config`, gets a `Host` entry added to what was there.
/// One that `ssh` would choke on is left out and named. Each is its own test,
/// and each fails against an implementation that skips it.
///
/// The config is written by the real fence writer into a scratch file, so what
/// these read back is the file `ssh` would read. Nothing here touches the real
/// `~/.ssh`.
@MainActor
struct JoinApplyTests {
    final class List: RunnerList {
        var added: [String] = []
        func add(_ target: String) { added.append(target) }
    }

    final class Aliases: AliasStore {
        var remembered: [String] = []
        func remember(_ alias: String, for target: String) { remembered.append(alias) }
    }

    static let identity = ShellKey.directory.appendingPathComponent("farcooler-macbook-air")

    /// A real-looking fingerprint, different for each `n`.
    nonisolated static func pin(_ n: Int) -> String {
        "SHA256:" + String(repeating: String(UnicodeScalar(UInt8(65 + n % 26))), count: 43)
    }

    private func runner(
        _ label: String = "box", user: String = "you", host: String? = nil, pending: Bool = false
    ) -> CeremonyRunner {
        CeremonyRunner(
            id: "\(user)@\(label)", label: label, alias: "", user: user, host_key: Self.pin(1),
            reach: .direct(host: host ?? "\(label).example.com", port: 22), pending: pending)
    }

    private func manifest(_ runners: [CeremonyRunner]) -> CeremonyManifest {
        CeremonyManifest(
            v: 3, ceremony: "c", account: "a", channel: "release", target: "t", runners: runners)
    }

    private func scratch() throws -> URL {
        let directory = try ScratchDirectory.make("farcooler-join")
        return directory.appendingPathComponent("config")
    }

    private func join(config: URL, existing: [String] = [], failWrite: Bool = false) -> JoinApply {
        var join = JoinApply()
        join.patternsInUse = { Set(existing) }
        join.readEntries = { SshConfig.entries(in: config) }
        join.writeConfig = { lines, identity in
            if failWrite { throw SshConfigError.io }
            try SshConfig.write(lines, identity: identity, into: config)
        }
        return join
    }

    private func apply(
        _ runners: [CeremonyRunner], config: URL, identity: URL? = JoinApplyTests.identity,
        failWrite: Bool = false
    ) async -> JoinApply.Applied {
        // The name JoinView gives a runner: the granter's alias, else user@host.
        await join(config: config, failWrite: failWrite).run(
            manifest(runners), configIdentity: identity
        ) { $0.alias.isEmpty ? $0.reach.name(user: $0.user) : $0.alias }
    }

    private func written(_ config: URL) -> String {
        (try? String(contentsOf: config, encoding: .utf8)) ?? ""
    }

    // MARK: - The path that works

    @Test func aRunnerIsAddedByItsOwnNameAndWrittenAtItsAddress() async throws {
        let config = try scratch()
        let applied = await apply([runner()], config: config)

        #expect(applied.targets == ["you@box.example.com"])
        let text = written(config)
        #expect(text.contains("Host box"))
        #expect(text.contains("HostName box.example.com") && !text.contains("ProxyCommand"))
        #expect(text.contains("# Far Cooler wrote and manages this block."), "no header: \(text)")
        #expect(text.contains("# box: a runner reached at its address"))
        #expect(applied.joined.note == nil)
    }

    /// A runner an older build wrote through the tunnel's `runner pipe` has
    /// no address to read, so it would key as `direct:you@:22` and be written
    /// back forever as "a runner reached at its address". The next write
    /// drops it and keeps everything else in the block (ov-1538).
    @Test func aTunneledEntryAnOlderBuildWroteIsDroppedOnTheNextWrite() async throws {
        let config = try scratch()
        _ = await apply([runner("cosmo")], config: config)
        var lines = written(config).components(separatedBy: "\n")
        let end = try #require(lines.firstIndex(of: SshConfig.endMarker))
        lines.insert(contentsOf: [
            "# old: a runner reached through the tunnel",
            "Host old",
            "  ProxyCommand /Users/you/.farcooler/bin/farcooler runner pipe fc-1",
            "  HostKeyAlias farcooler-fc-1",
            "  User you",
        ], at: end)
        try lines.joined(separator: "\n").write(to: config, atomically: true, encoding: .utf8)
        #expect(SshConfig.entries(in: config).map(\.alias) == ["cosmo"])

        _ = await apply([runner("mini")], config: config)
        let text = written(config)
        #expect(!text.contains("ProxyCommand") && !text.contains("Host old"), "kept: \(text)")
        #expect(text.contains("Host cosmo") && text.contains("Host mini"))
    }

    // MARK: - B2: a later join adds

    @Test func aLaterJoinKeepsTheRunnersOfEarlierOnes() async throws {
        let config = try scratch()
        _ = await apply([runner("cosmo"), runner("box")], config: config)
        _ = await apply([runner("mini")], config: config)

        let text = written(config)
        #expect(text.contains("Host cosmo"), "the first join's runner was dropped: \(text)")
        #expect(text.contains("Host mini"))
        #expect(text.contains("Host box"), "the first join's other runner was dropped")
    }

    @Test func aRunnerGrantedAgainReplacesItsOwnEntryAndKeepsItsName() async throws {
        let config = try scratch()
        _ = await apply([runner("cosmo")], config: config)
        let second = await apply([runner("cosmo")], config: config)

        let hosts = written(config).split(separator: "\n").filter { $0.hasPrefix("Host ") }
        #expect(hosts.count == 1, "\(hosts)")
        #expect(second.remembered.map(\.alias) == ["cosmo"], "renamed against itself: \(second.remembered)")
    }

    @Test func aDifferentRunnerWithTheSameLabelIsRenamedNotReplaced() async throws {
        let config = try scratch()
        _ = await apply([runner("cosmo")], config: config)
        let second = await apply([runner("cosmo", host: "other.example.com")], config: config)

        #expect(second.remembered.map(\.alias) != ["cosmo"])
        #expect(second.joined.reachable.count == 1)
        #expect(written(config).split(separator: "\n").filter { $0.hasPrefix("Host ") }.count == 2)
    }

    @Test func theKeyAnEntryIsReadBackWithIsTheKeyItWasWrittenWith() async throws {
        let config = try scratch()
        let a = runner("cosmo")
        let b = runner("box", user: "bob")
        _ = await apply([a, b], config: config)

        let keys = Set(SshConfig.entries(in: config).map(\.key))
        #expect(keys == [SshConfig.key(for: a), SshConfig.key(for: b)])
    }

    // MARK: - The ways it is not usable

    /// A config that couldn't be written still lists the runner, which Far
    /// Cooler reaches without it, and says what Zed and Git are missing.
    @Test func aConfigThatCouldNotBeWrittenStillListsTheRunner() async throws {
        let config = try scratch()
        let applied = await apply([runner("cosmo")], config: config, failWrite: true)

        #expect(applied.targets == ["you@cosmo.example.com"])
        #expect(applied.remembered.isEmpty, "remembered an alias for a block never written")
        let note = try #require(applied.configNote)
        #expect(note.contains("The keys were enrolled"))
        #expect(written(config).isEmpty)
    }

    @Test func aMacNotWritingTheConfigStillListsTheRunner() async throws {
        let config = try scratch()
        let applied = await apply([runner("cosmo")], config: config, identity: nil)

        #expect(applied.targets == ["you@cosmo.example.com"])
        #expect(written(config).isEmpty)
        #expect(applied.joined.note == nil)
    }

    /// S3. One space in a `User` line and every ssh on the Mac fails.
    @Test func detailsSshCouldNotParseNeverReachTheFile() async throws {
        let config = try scratch()
        let applied = await apply(
            [runner("a", user: "you extra"), runner("box", user: "ok", host: "bad host"), runner("fine")],
            config: config)

        let text = written(config)
        #expect(!text.contains("you extra") && !text.contains("bad host"), "\(text)")
        #expect(applied.targets == ["you@fine.example.com"])
        #expect(text.contains("Host fine"))
        #expect(applied.joined.lost.count == 2)
    }

    @Test func aPendingRunnerIsNotAdded() async throws {
        let config = try scratch()
        let applied = await apply([runner("a", pending: true)], config: config)

        #expect(applied.targets.isEmpty)
        #expect(written(config).isEmpty, "wrote a block for a runner without the key")
    }

    /// Two runners lost for the same reason are one sentence naming both.
    @Test func twoRunnersLostTheSameWayAreOneSentence() async throws {
        let config = try scratch()
        let applied = await apply(
            [runner("cosmo", user: "a b"), runner("mini", user: "c d")], config: config)

        let note = try #require(applied.joined.note)
        #expect(note.contains("cosmo and mini"))
        #expect(note.components(separatedBy: "weren’t added").count == 2, Comment(rawValue: note))
    }

    // MARK: - The seam the sheet calls

    @Test func aFailedWriteStillAddsTheRunnerAndRemembersNoAlias() async throws {
        let config = try scratch()
        let list = List()
        let aliases = Aliases()
        let applied = await join(config: config, failWrite: true).settle(
            manifest([runner()]), configIdentity: Self.identity,
            target: { $0.label }, runners: list, aliases: aliases)

        #expect(list.added == ["box"], "added \(list.added)")
        #expect(aliases.remembered.isEmpty, "remembered an alias for a block never written")
        #expect(applied.targets == ["box"])
    }

    @Test func aWrittenBlockAddsTheRunnersAndRemembersTheirAliases() async throws {
        let config = try scratch()
        let list = List()
        let aliases = Aliases()
        _ = await join(config: config).settle(
            manifest([runner("cosmo"), runner()]), configIdentity: Self.identity,
            target: { $0.label }, runners: list, aliases: aliases)

        #expect(list.added == ["cosmo", "box"])
        #expect(Set(aliases.remembered) == ["cosmo", "box"])
    }
}
