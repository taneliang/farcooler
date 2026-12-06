import Foundation

/// Far Cooler's block as a list of runners, so a later join adds to it.
///
/// The fence writer takes the whole block every time, and an array that held
/// only the runners of one reply deleted every earlier one. So each write
/// starts from what is already inside the fence.
extension SshConfig {
    /// One runner's `Host` entry.
    struct Entry: Equatable {
        var alias: String
        /// Who the entry is for, apart from what it is called: user, host and
        /// port. A runner granted again replaces its own entry, and a different
        /// runner that wants the same alias is renamed instead.
        var key: String
        /// The `Host` line and what follows it, without comments.
        var lines: [String]
    }

    /// The key an entry for `runner` has.
    static func key(for runner: CeremonyRunner) -> String {
        "direct:\(runner.user)@\(runner.reach.host):\(runner.reach.port)"
    }

    static func entry(for runner: CeremonyRunner, alias: String, identity: URL) -> Entry {
        Entry(alias: alias, key: key(for: runner), lines: block(for: runner, alias: alias, identity: identity))
    }

    /// What is inside the fence in `file` now, one ``Entry`` per `Host`.
    ///
    /// Except a tunneled runner's entry, which builds before ov-1538 wrote
    /// with `ProxyCommand <cli> runner pipe <id>` in place of an address. The
    /// tunnel and that subcommand are gone, so such an entry reaches nothing,
    /// and read as an address it would key as `direct:user@:22` and be written
    /// back forever under a comment that calls it one. Dropped here, it is gone
    /// from the block on the next write.
    static func entries(in file: URL = SshConfig.path) -> [Entry] {
        guard let text = try? String(contentsOf: file, encoding: .utf8) else { return [] }
        var inside = false
        var found: [Entry] = []
        for raw in text.components(separatedBy: .newlines) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line == beginMarker { inside = true; continue }
            if line == endMarker { break }
            guard inside, !line.isEmpty, !line.hasPrefix("#") else { continue }
            if line.hasPrefix("Host ") {
                found.append(Entry(
                    alias: String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces),
                    key: "", lines: []))
            }
            guard !found.isEmpty else { continue }
            found[found.count - 1].lines.append(raw.trimmingCharacters(in: .newlines))
        }
        return found.filter { !isTunneled($0) }.map(keyed)
    }

    /// Whether `entry` reaches its runner through the old `runner pipe`.
    private static func isTunneled(_ entry: Entry) -> Bool {
        entry.lines.contains { line in
            let words = line.split(separator: " ", omittingEmptySubsequences: true)
            return words.first?.lowercased() == "proxycommand"
                && words.dropFirst().joined(separator: " ").contains("runner pipe ")
        }
    }

    private static func keyed(_ entry: Entry) -> Entry {
        var entry = entry
        func value(_ keyword: String) -> String? {
            entry.lines.compactMap { line -> String? in
                let words = line.split(separator: " ", omittingEmptySubsequences: true)
                return words.first?.lowercased() == keyword.lowercased() && words.count >= 2
                    ? words.dropFirst().joined(separator: " ") : nil
            }.first
        }
        entry.key = "direct:\(value("User") ?? "")@\(value("HostName") ?? ""):\(value("Port") ?? "22")"
        return entry
    }

    /// The block's lines: a short header saying whose it is, then each entry
    /// under a comment saying what it is for. The comments are written fresh
    /// every time, so nothing here has to survive a parse.
    static func render(_ entries: [Entry]) -> [String] {
        guard !entries.isEmpty else { return [] }
        let header = [
            "# Far Cooler wrote and manages this block.",
            "# Each Host below is a runner.",
        ]
        return header + entries.flatMap { entry -> [String] in
            ["# \(entry.alias): a runner reached at its address"] + entry.lines
        }
    }
}
