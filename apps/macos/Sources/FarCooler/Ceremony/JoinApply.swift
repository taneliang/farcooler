import Foundation

/// Where a joined runner is listed. A protocol so what the sheet adds, and when,
/// is tested without the app's real list.
@MainActor protocol RunnerList {
    func add(_ target: String)
}

extension Runners: RunnerList {}

/// Where the alias an editor opens a runner by is remembered.
@MainActor protocol AliasStore {
    func remember(_ alias: String, for target: String)
}

struct DefaultsAliasStore: AliasStore {
    func remember(_ alias: String, for target: String) {
        SshConfigAliases.remember(alias, for: target)
    }
}

/// What accepting a reply does on this Mac, apart from drawing it.
///
/// Lifted out of `JoinView` so the part that matters — which runners end up
/// usable, what each one is called, what was written where — runs in a test with
/// a fake CLI and a scratch `~/.ssh/config`, which a SwiftUI sheet cannot.
///
/// A runner is added only when it is a runner `ssh` can be told about: a user
/// and an address shaped like one. A `User` with a space in it is a parse error
/// for the whole file, and this block is at the top of it. A runner that isn't
/// is not added and is named, with what to do.
///
/// Its `Host` entry is added to what is already in Far Cooler's block in
/// `~/.ssh/config`, never in place of it, so Zed and git find it too.
struct JoinApply {
    var patternsInUse: @Sendable () -> Set<String> = { SshConfig.patternsInUse() }
    var readEntries: @Sendable () -> [SshConfig.Entry] = { SshConfig.entries() }
    var writeConfig: @Sendable ([String], URL) throws -> Void = {
        try SshConfig.write($0, identity: $1)
    }

    struct Applied {
        var joined: Joined
        /// What to add to the runner list, in the reply's order.
        var targets: [String]
        /// Alias and target pairs the editor menu substitutes.
        var remembered: [(alias: String, target: String)]
        var configNote: String?
    }

    /// Run, then do what the sheet does with the answer: list the runners and
    /// remember their aliases. Here rather than in the view so a test can see
    /// what is added, and that nothing is when the write failed.
    @MainActor
    func settle(
        _ manifest: CeremonyManifest, configIdentity: URL?, target: @Sendable (CeremonyRunner) -> String,
        runners: some RunnerList, aliases: some AliasStore
    ) async -> Applied {
        let applied = await run(manifest, configIdentity: configIdentity, target: target)
        for target in applied.targets { runners.add(target) }
        for entry in applied.remembered { aliases.remember(entry.alias, for: entry.target) }
        return applied
    }

    /// - Parameters:
    ///   - configIdentity: Key B's private key when this Mac is writing
    ///     `~/.ssh/config`, and nil when it is not.
    ///   - target: the name a runner is added under.
    func run(
        _ manifest: CeremonyManifest, configIdentity: URL?, target: @Sendable (CeremonyRunner) -> String
    ) async -> Applied {
        var joined = Joined(manifest.runners)
        let unusable = joined.reachable.filter { !Self.shapedLikeARunner($0) }
        if !unusable.isEmpty { joined = joined.losing(unusable, because: .unusableDetails) }

        var remembered: [(alias: String, target: String)] = []
        var configNote: String?
        if let identity = configIdentity, !joined.reachable.isEmpty {
            let before = readEntries()
            let usable = joined.reachable
            let newKeys = Set(usable.map(SshConfig.key(for:)))
            // Another runner's alias is taken, and so is anything ssh already
            // reads. A runner's own old entry is not: it is about to be replaced.
            let taken = patternsInUse().union(
                before.filter { !newKeys.contains($0.key) }.map(\.alias))
            let resolution = SshConfig.aliases(for: usable, avoiding: taken)
            let fresh = usable.compactMap { runner -> SshConfig.Entry? in
                resolution.aliases[runner.id].map { SshConfig.entry(for: runner, alias: $0, identity: identity) }
            }
            let kept = before.filter { !newKeys.contains($0.key) }
            do {
                try writeConfig(SshConfig.render(kept + fresh), identity)
                configNote = resolution.message
                // Remembered only after the file took the block: an alias for a
                // block that was never written sends an editor to a `Host` that
                // does not exist.
                remembered = usable.compactMap { runner in
                    resolution.aliases[runner.id].map { (alias: $0, target: target(runner)) }
                }
            } catch {
                configNote = (error as? LocalizedError)?.errorDescription
            }
        }

        return Applied(
            joined: joined, targets: joined.reachable.map(target), remembered: remembered,
            configNote: configNote)
    }

    /// A user and an address `ssh` will read as one word each. Anything else is
    /// a line the whole file fails to parse on.
    static func shapedLikeARunner(_ runner: CeremonyRunner) -> Bool {
        guard runner.user.range(of: "^[A-Za-z_][A-Za-z0-9_.-]{0,31}$", options: .regularExpression)
            != nil
        else { return false }
        return runner.reach.host.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$", options: .regularExpression)
            != nil && (1...65535).contains(runner.reach.port)
    }
}

/// Why a runner was left out of what this Mac can use.
enum JoinTrouble: Equatable {
    /// A user or address `ssh` would choke on.
    case unusableDetails

    func sentence(naming names: String, plural: Bool = false) -> String {
        switch self {
        case .unusableDetails:
            return "\(names) \(plural ? "weren’t" : "wasn’t") added, because \(plural ? "their" : "its") details "
                + "aren’t ones ssh can use."
        }
    }
}
