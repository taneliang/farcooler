import AgentKit
import SwiftUI

/// Add a runner, see what it is, install onto it.
///
/// The old settings pane was one text field and a paragraph explaining that
/// Far Cooler reaches other runners over ssh. That explanation is still true and
/// still worth making — there is no listener to set up anywhere — but it left
/// every consequence to the user: whether the runner was reachable, whether
/// Far Cooler was installed, whether the install matched this Mac, and what to
/// type to fix any of it.
///
/// So this asks the runner instead. `farcooler host probe` changes nothing and
/// answers all four, which is what makes it safe to run on appearance and what
/// makes the install button able to say what it is about to do.
struct RunnersSettings: View {
    @ObservedObject private var runners = Runners.shared

    @State private var newTarget = ""
    @State private var busy: Set<String> = []
    @State private var log: [String: String] = [:]
    /// One sentence about what just happened to a runner (it joined a team, it
    /// stopped notifying), in the row's caption style. `log` is for a
    /// transcript, which is monospaced; a sentence isn't one.
    @State private var notices: [String: String] = [:]
    /// The runners whose ssh Details are open.
    @State private var detailsOpen: Set<String> = []
    /// The runner whose settings sheet is open, by ssh target — `""` for this
    /// Mac, which is a real value here and not "nothing".
    ///
    /// Optional-of-target rather than a bool plus a target, so the sheet cannot
    /// be presented without knowing which runner it is about.
    @State private var editingRunner: RunnerChoice?
    /// The runner a Reinstall has been asked for and not yet confirmed.
    ///
    /// A `String?` and not a bool, for the same reason `editingRunner` is not
    /// one: the dialog has to know which runner it is about, and a bool beside
    /// a separate target is two pieces of state that can disagree.
    ///
    /// `nil` when nothing is being asked. This Mac never appears here — its row
    /// has no install button at all, because its daemon comes out of the app
    /// bundle rather than over ssh.
    @State private var confirmingReinstall: String?
    /// The runner waiting on a yes to Remove.
    @State private var confirmingRemoval: String?
    /// Bumped when a route moves, so the rows read the file again.
    @State private var routesMoved = 0
    /// The runner whose team sheet is open, and which job it's doing.
    @State private var teamRequest: RunnerTeamRequest?

    var body: some View {
        Form {
            Section {
                localRow
                ForEach(runners.all) { runner in
                    runnerRow(runner)
                }
            } header: {
                HStack {
                    Text("Runners")
                    Spacer()
                    // Per-runner dots already retry one runner with a click;
                    // this is the same `reconnectNow()` for every one of
                    // them at once — the escape hatch for "I fixed the VPN"
                    // without waiting out however many backoffs are
                    // currently ticking down, or clicking each dot in turn.
                    Button("Reconnect All") { Reachability.shared.retryNow() }
                        .font(.caption)
                        .buttonStyle(.borderless)
                }
            } footer: {
                Text("Connect to any runner you can reach over SSH.")
            }

            Section {
                HStack {
                    TextField("", text: $newTarget, prompt: .fieldPrompt("user@host, or an SSH alias"))
                        .accessibilityLabel("Runner address")
                        .autocorrectionDisabled()
                        .onSubmit(addRunner)
                    Button("Add", action: addRunner)
                        .disabled(newTarget.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .formStyle(.grouped)
        .sheet(item: $teamRequest) { request in
            RunnerTeamSheet(
                request: request,
                onDone: { message in notices[request.target] = message },
                // The runner's Far Cooler is too old to sign: the same Reinstall
                // the row offers, one step from where the news arrived.
                onInstallAgain: { target in confirmingReinstall = target })
        }
        .sheet(item: $editingRunner) { choice in
            RunnerSettingsSheet(
                name: choice.name, target: choice.target,
                workspaceNames: RunnerPeopleSection.workspaceNames(on: choice.target))
        }
        // A dialog rather than the sidebar's card, because this is a settings
        // row and the question is a yes or a no. The card exists to carry the
        // version news and the update offer to somewhere a person has not gone
        // looking; this row is already the place they went looking, and its
        // own subtitle has said which build is over there since before either
        // of them existed.
        //
        // Destructive, and not as decoration: confirming this discards every
        // agent conversation on that runner. The dialog is what makes that a
        // decision instead of a side effect.
        .confirmationDialog(
            "Reinstall Far Cooler on this runner?",
            isPresented: Binding(
                get: { confirmingReinstall != nil },
                set: { if !$0 { confirmingReinstall = nil } }
            ),
            presenting: confirmingReinstall
        ) { target in
            Button("Reinstall", role: .destructive) {
                Task { await install(target) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { target in
            Text(
                "Reinstalling restarts Far Cooler on \(target). "
                    + DaemonRestartCost.sentence
            )
        }
        .confirmationDialog(
            "Remove this runner?",
            isPresented: Binding(
                get: { confirmingRemoval != nil },
                set: { if !$0 { confirmingRemoval = nil } }
            ),
            presenting: confirmingRemoval
        ) { target in
            Button("Remove", role: .destructive) { runners.remove(target) }
            Button("Cancel", role: .cancel) {}
        } message: { target in
            Text("Far Cooler stops using \(target). Nothing on it is deleted.")
        }
        .task {
            // Everything at once. These are independent ssh round trips and a
            // fleet of five runners should not take five times as long to
            // describe as one.
            await withTaskGroup(of: Void.self) { group in
                for runner in runners.all {
                    group.addTask { await probe(runner.target) }
                }
                // Another runner's answer to "are you paired" comes back with
                // its probe, in the same ssh trip; this Mac's own is a local call.
                // It decides whether the menu says "Notify Me" or "Add to Team".
                group.addTask { await runners.refreshLocalPairing() }
            }
        }
    }

    // MARK: - Runner settings

    /// Opens one runner's own `config.toml` as a screen.
    ///
    /// A sheet rather than a disclosure in this row: the theme editor inside it
    /// is nineteen color wells over a live terminal preview, and this window is
    /// 520 points wide.
    private func settingsButton(name: String, target: String) -> some View {
        Button {
            editingRunner = RunnerChoice(name: name, target: target)
        } label: {
            Image(systemName: "slider.horizontal.3")
        }
        .buttonStyle(.borderless)
        .help("Settings on \(name)")
    }

    // MARK: - Rows

    /// This Mac, in the same list as everything else.
    ///
    /// Not a special case at the top of the window: "no remote runner" IS a
    /// choice of runner, and hiding that behind an empty text field is what
    /// made the old setting hard to read.
    private var localRow: some View {
        // A VStack, so a message about this runner is a LINE in the row rather
        // than an overlay hanging off the bottom of it. It was the latter, and
        // an overlay offset past its own bounds is one the form clips — so the
        // one thing this row had to say ("Sign in first") arrived half cut off.
        // `runnerRow` had it right; this did not match it.
        VStack(alignment: .leading, spacing: 6) {
            localHeader
            if let refusal = Runners.webRefusalNote(runners.localWebRefusal) {
                Label(refusal, systemImage: "exclamationmark.triangle.fill")
                    .font(.caption)
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let message = notices[""] {
                Text(message)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 2)
    }

    private var localHeader: some View {
        HStack {
            Image(systemName: "laptopcomputer")
                .foregroundStyle(.secondary)
                .frame(width: 20)
            VStack(alignment: .leading, spacing: 2) {
                Text("This Mac").font(.body)
                Text("Local — nothing to install.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            // This Mac gets the same pairing control as anything else. Its
            // daemon is the same daemon and reaches a sleeping phone by the same
            // route — being local buys it no special path.
            settingsButton(name: "This Mac", target: "")
            Menu {
                notificationItems(for: "", paired: runners.localPaired)
            } label: {
                Image(systemName: "bell")
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
        }
    }

    private func runnerRow(_ runner: Runner) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Image(systemName: icon(for: runner))
                    .foregroundStyle(.secondary)
                    .frame(width: 20)

                VStack(alignment: .leading, spacing: 2) {
                    Text(runner.target).font(.body)
                    Text(subtitle(for: runner))
                        .font(.caption)
                        .foregroundStyle(
                            runner.lastError == nil
                                ? AnyShapeStyle(.secondary) : AnyShapeStyle(Color.red))
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Spacer()

                if busy.contains(runner.target) {
                    ProgressView().controlSize(.small)
                } else {
                    settingsButton(name: runner.target, target: runner.target)
                    actions(for: runner)
                }
            }

            routeRow(runner.target)

            // What ssh said, behind a disclosure: a sentence in the row, and
            // the raw output for whoever is debugging.
            if let error = runner.lastError {
                // The shared section (ov-101), where a `DisclosureGroup` was.
                CollapsibleSection(
                    "Details", id: "runner-details.\(runner.target)", style: .minor, metrics: .inline,
                    isExpanded: Binding(
                        get: { detailsOpen.contains(runner.target) },
                        set: { open in
                            if open { detailsOpen.insert(runner.target) } else { detailsOpen.remove(runner.target) }
                        })
                ) {
                    DetailBox(text: error)
                }
            }

            if let notice = notices[runner.target] {
                Text(notice)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let output = log[runner.target] {
                // The installer's own words, not a paraphrase. It is the thing
                // that knows what went wrong.
                DetailBox(text: output)
            }

            if let probe = runner.probe, probe.isInstalled,
                let matches = probe.matchesThisMac(Runners.localBuild), matches == false
            {
                Label(
                    "Built from different source than this Mac. Install again to match.",
                    systemImage: "exclamationmark.triangle.fill"
                )
                .font(.caption)
                .foregroundStyle(.orange)
            }
        }
        .padding(.vertical, 2)
    }

    /// Which route a runner granted through Tailcat takes, with the move to
    /// the other one (ov-485). One route at a time, so the row names one;
    /// nothing at all for a runner with no address kept beside its tunnel.
    @ViewBuilder
    private func routeRow(_ target: String) -> some View {
        let _ = routesMoved
        if let route = RouteSwitch().route(of: target) {
            RunnerRouteRow(route: route) { move(target, from: route) }
        }
    }

    private func move(_ target: String, from route: TunnelRoute.Current) {
        let routes = RouteSwitch()
        let moved: Bool
        switch route {
        case .tunnel: moved = routes.useAddress(for: target)
        case .direct: moved = routes.useTunnel(for: target)
        }
        guard moved else { return }
        routesMoved += 1
        FleetStore.shared.reconnect(target)
    }

    @ViewBuilder
    private func actions(for runner: Runner) -> some View {
        HStack(spacing: 8) {
            if runner.probe?.installable == true {
                // A first install starts a daemon where there was none, and
                // costs nothing because there is nothing there yet to lose. A
                // REINSTALL restarts one that is already running agents, and
                // that is not free — every agent conversation on that runner
                // lives in the daemon's memory and goes with it. See
                // `DaemonRestartCost`, which is the same sentence the sidebar's
                // update card is built from, because a cost worded twice is a
                // cost that will eventually be worded wrongly.
                //
                // This button predates that fact being written down anywhere;
                // it has been restarting daemons silently since it shipped.
                if runner.probe?.isInstalled == true {
                    Button("Reinstall") { confirmingReinstall = runner.target }
                } else {
                    Button("Install") { Task { await install(runner.target) } }
                }
            }

            Menu {
                Button("Check Again") { Task { await probe(runner.target) } }
                Section {
                    notificationItems(for: runner.target, paired: runner.probe?.paired)
                }
                Button("Remove…", role: .destructive) { confirmingRemoval = runner.target }
            } label: {
                Image(systemName: "ellipsis.circle")
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
        }
    }

    /// A runner that doesn't notify yet gets the pairing sheet; one that does
    /// gets "Add to Team…", which is the same sheet for the same sequence, run
    /// again to put it somewhere else.
    @ViewBuilder
    private func notificationItems(for target: String, paired: Bool?) -> some View {
        let purpose = RunnerTeamRequest.Purpose(paired: paired)
        Button(purpose.menuTitle) { teamRequest = RunnerTeamRequest(target: target, purpose: purpose) }
        Button("Stop Notifications from This Runner") { Task { await unpair(target) } }
    }

    private func icon(for runner: Runner) -> String {
        switch runner.probe?.platform {
        case "macos": return "desktopcomputer"
        case "wsl": return "pc"
        case "linux": return "server.rack"
        default: return runner.lastError == nil ? "network" : "exclamationmark.triangle"
        }
    }

    private func subtitle(for runner: Runner) -> String {
        if runner.lastError != nil { return "Couldn’t connect." }
        guard let probe = runner.probe else { return "Checking…" }
        return "\(probe.platformLabel) · \(probe.summary)"
    }

    // MARK: - Doing things to runners

    private func addRunner() {
        let target = newTarget.trimmingCharacters(in: .whitespaces)
        guard !target.isEmpty else { return }
        runners.add(target)
        newTarget = ""
        Task { await probe(target) }
    }

    private func probe(_ target: String) async {
        busy.insert(target)
        defer { busy.remove(target) }
        await runners.probe(target)
    }

    private func unpair(_ target: String) async {
        busy.insert(target)
        defer { busy.remove(target) }
        notices[target] = await runners.unpairNotifications(target)
    }

    private func install(_ target: String) async {
        busy.insert(target)
        log[target] = nil
        notices[target] = nil
        defer { busy.remove(target) }

        // Shown whether it worked or not. An install that failed halfway is
        // exactly when the transcript matters, and it is the only place the
        // reason exists.
        log[target] = await runners.install(target).output
        await runners.probe(target)

        // `runners.probe` only updates this row's own display. The
        // `DaemonClient` everything else reads through — the sidebar, "Add
        // repository", every `store.refusal(for:)` — is a separate object
        // that landed in `.notInstalled` before this install ran, and by
        // design does not recheck for minutes at a time so a runner that
        // genuinely has no Far Cooler is not hammered forever. Without this,
        // an install that just succeeded here still refuses everywhere else
        // until that backoff happens to elapse. The same call "Reconnect
        // all" makes.
        Reachability.shared.retryNow()
    }
}

/// Which runner a settings sheet is about.
///
/// A type rather than a bare `String?`, because `""` is a real target — this Mac
/// — and an optional string could not tell it apart from "no runner chosen".
struct RunnerChoice: Identifiable, Hashable {
    let name: String
    let target: String
    var id: String { target }
}

/// One runner's route in Settings > Runners: the route it takes, and the
/// button to the other (ov-485). Its own view so a capture draws the real row.
struct RunnerRouteRow: View {
    let route: TunnelRoute.Current
    let onSwitch: () -> Void

    var body: some View {
        HStack(spacing: 6) {
            Text("\(TunnelRoute.heading): \(TunnelRoute.label(route))")
                .font(.caption)
                .foregroundStyle(.secondary)
                // Two lines before it truncates: the address is the part a
                // person reads, and a long IPv6 one is the likeliest to be cut.
                .lineLimit(2)
                .truncationMode(.middle)
                .fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button(TunnelRoute.switchLabel(from: route), action: onSwitch)
                .font(.caption)
                .buttonStyle(.borderless)
        }
        .padding(.leading, 28)
    }
}
