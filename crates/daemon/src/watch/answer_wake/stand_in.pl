#!/usr/bin/perl
# A stand-in for claude's, codex's or cursor's TUI, for answer_wake's tests: never the
# real agent. Run as a copy of perl named `claude` or `codex`, so the pane's
# foreground process carries that name as the real one does.
#
#   <agent> stand_in.pl <claude|codex> <control-file> <log-file>
#
# It draws the agent's idle box (claude: `❯` between two `─` rules; codex:
# `›` over a blank line and the model footer, the placeholder dim), turns on
# bracketed paste, appends a paste or typed characters to its box, and on
# Enter logs `SUBMIT <box>` and clears it. The control file picks what it
# shows: idle, working, menu (a permission prompt; working-menu, one the
# registry still calls busy; working-waiting, the registry's dialog not
# drawn yet), background (claude 2.1.296 between turns with two background
# agents running, its registry busy for them, ov-468; working-background, a
# turn running beside them; shells, claude 2.1.309 between turns with two
# background shells and no agent, its registry `shell`, ov-795; shells-busy,
# the same screen with the registry `busy`, a turn begun before its spinner;
# agents-shells, claude 2.1.309 between turns with background agents and
# shells on a short pane, its registry busy for the agents, the agent rows
# drawn only while the box is empty, as a tall box leaves them no room
# (ov-808);
# working-cleared, working with its box emptied, as
# a person clearing a draft leaves it), picker (a menu with no
# box), mangle (a paste shows as `[Pasted text #1]`), slow (a paste shows
# a second late), nobracket (bracketed paste off), draft:<text> (a box
# already holding <text>), or <mode>-on-paste (idle until a paste arrives,
# then <mode>: menu, working, working-hidden…, drawn in the same pass that
# logs PASTE, so a test never races it against the read-back), or quit
# (clears the screen and exits, as claude quitting to the shell leaves it).
#
# In menu, working-menu or menu-lagging (the menu drawn, the registry still
# idle, ov-827), a typed key is the dialog's answer: it logs
# `ANSWERED <key>`, and the box keeps what it held (ov-816). `2` (No) or a
# lone Esc refuses it: an interrupt record, and the mode back to idle.
#
# box-menu is claude 2.1.358's dialog over a box holding text (ov-391): the
# box stays and takes every key but a lone Esc, and Enter queues it. With the
# box empty it is `menu`, and Enter, too, answers it.
#
# While working, Enter queues the box as the real agents do (ov-360): it
# logs `QUEUED <box>`, draws it above the box as claude 2.1.290 or codex
# 0.153.4 does, and submits it when the mode next turns idle. A claude
# stand-in with CLAUDE_CONFIG_DIR set keeps claude's session registry and
# transcript there, an `enqueue` record per queued message; working-quiet
# works the same and records nothing.
#
# A lone Esc logs `ESC`; working, it stops the turn as claude 2.1.290 does
# (ov-368): an `[Request interrupted by user]` record, the mode back to idle
# (the control file rewritten), and anything queued submitted at once. A
# ctrl+x ctrl+s logs `SENDNOW`; working, it sends every queued message as
# the next turn, a `dequeue` record for each, and stays working; idle, it
# submits a draft in the box, as claude does.
#
# A claude stand-in draws a paste as claude 2.1.290 does (ov-367): an image's
# path alone as `[Image #N]`, a paste past 800 UTF-16 units or with three
# line breaks as `[Pasted text #N +K lines]`, sent whole; a box starting
# with `/` opens a command popup above it, its best match highlighted (an
# alias too: `/cost` highlights `/usage`), and Enter on it runs that and logs
# `COMMAND /usage`. A submitted line break is logged as `\n`.
#
# With STAND_IN_DRAFT set, a claude stand-in draws its box as claude 2.1.292
# does for Bring Here (ov-369): wrapped at the pane's width less 4, its cursor
# a reverse-video space after the last character, and a box taller than half
# the pane less 5 rows windowed to its last rows, `❯` on the first shown.
# ctrl+u deletes back to the start of the last row (with the line break
# before an empty one), logging `CLEARROW`; ctrl+y puts back all a run of
# ctrl+u's took, logging `PUTBACK`. While `<control>.deaf` exists, a ctrl+u
# is logged and takes nothing. ctrl+s puts the box aside, logging `STASH`, and
# says so below it, as claude 2.1.358 does; the next message sent, or ctrl+s
# in an empty box, brings it back (ov-2235).
#
# Mode `trust` draws the screen in the file STAND_IN_TRUST names, claude's
# folder-trust prompt as captured (ov-493), and nothing else; Enter there
# logs `TRUSTED` and turns the mode to working, as claude starts its turn.
# STAND_IN_TRUST_PAUSE: its first draw sends the last line (the footer) that
# many milliseconds after the rest, as a pty read can split one write and
# tmux show the half it has (ov-1066).
# With STAND_IN_TRUST_BYTES and STAND_IN_TRUST_DOWN, `trust` replays claude
# 2.1.337's own bytes instead (ov-1705): `No, exit` first with the cursor, and
# what it wrote after a Down. Up and Down move the cursor, logging `UP` and
# `DOWN`; Enter on `No, exit` logs `EXITED`. STAND_IN_DEAF: the arrows are
# logged and move nothing. Mode `chrome` is its Chrome prompt from the file
# STAND_IN_CHROME names; Enter there logs `CHROME on` or `CHROME off`.
# Mode `trust-menu` is a permission dialog whose command quotes that prompt's
# every line, which must never be taken for it.
#
# A codex stand-in draws a paste as codex 0.153.4 does (ov-416): an image's
# path alone as `[Image #N] `, N from 1 in each message, and a paste past
# 1,000 characters as `[Pasted Content N chars]`, sent whole. With
# STAND_IN_ROLLOUT set it records each message it takes, between turns, in
# that rollout as codex does (`task_started`, the `UserMessage`,
# `task_complete`), holding the file open; with STAND_IN_ROLLOUT_LATE too, it
# opens the file only at its first message, as codex does, its head from
# `<rollout>.head`.
use strict;
use warnings;
use utf8;
use Encode qw(decode_utf8);
use Time::HiRes ();

my ($agent, $control, $log) = @ARGV;
# STAND_IN_HOLD names a file to hold open, as codex holds its rollout.
my $held;
open($held, '<', $ENV{STAND_IN_HOLD}) or die "can't hold $ENV{STAND_IN_HOLD}" if $ENV{STAND_IN_HOLD};
binmode STDOUT, ':utf8';
$| = 1;
system("stty raw -echo 2>/dev/null");
print "\e[?2004h";

my ($composer, $mode, $pasting, $late, $late_at, @said, @queued) = ("", "", 0, "", 0);
my ($pasted, %whole) = (0);
# Bring Here's box (STAND_IN_DRAFT): the pane's size, and what ctrl+u took.
my $draft = ($ENV{STAND_IN_DRAFT} // '') ne '' && $agent eq 'claude';
my ($rows_tall, $cols_wide) = split ' ', (`stty size 2>/dev/null` || "24 80");
my ($killed, $stash) = ("", "");
my @commands = (["/init", "", "Initialize a new CLAUDE.md file"], ["/usage", "cost", "Show session cost"],
    ["/model", "", "Set the AI model"], ["/compact", "", "Free up context"]);
my ($transcript, $registry, $registry_cwd);
my ($rollout, $turns, @images) = (undef, 0);
open_rollout() if $agent eq 'codex' && ($ENV{STAND_IN_ROLLOUT} // '') ne '' && !$ENV{STAND_IN_ROLLOUT_LATE};
# This process's start, as claude writes `procStart`: a UTC date on macOS; on
# Linux, clock ticks since boot, field 22 of its stat (ov-1729).
my $started;
if ($^O eq 'linux') {
    open(my $stat, '<', "/proc/$$/stat") or die;
    (my $fields = <$stat>) =~ s/^.*\)\s+//s;
    $started = (split ' ', $fields)[19];
} else {
    $started = `TZ=UTC ps -o lstart= -p $$`;
    $started =~ s/^\s+|\s+$//g;
}
if ($agent eq 'claude' && ($ENV{CLAUDE_CONFIG_DIR} // '') ne '') {
    use Cwd qw(getcwd);
    my ($config, $cwd) = ($ENV{CLAUDE_CONFIG_DIR}, getcwd());
    (my $project = $cwd) =~ s/[^A-Za-z0-9]/-/g;
    mkdir "$config/sessions";
    mkdir "$config/projects";
    mkdir "$config/projects/$project";
    $transcript = "$config/projects/$project/stand-in.jsonl";
    $registry = "$config/sessions/$$.json";
    $registry_cwd = $cwd;
    registry("idle");
}

# claude's session registry, with its status: `busy` while a turn runs.
# Written whole to a sibling and renamed over the old, never truncated in
# place: the daemon reads this file while a test changes the mode, and a read
# between the truncate and the write sees "no live entry", which drops a
# held message as unconfirmable (ov-640: compose_held's flake on a loaded CI
# runner).
# The session the registry names: `stand-in`, or what `<control>.session`
# holds, as a /clear or /resume moves claude to another (ov-827).
sub session {
    open(my $f, '<', "$control.session") or return "stand-in";
    my $s = <$f> // "stand-in";
    close $f;
    chomp $s;
    return $s;
}

sub registry {
    return unless defined $registry;
    # STAND_IN_TORN_REGISTRY seconds: written in place, as a claude that
    # doesn't rename would, the file empty for that long (ov-645).
    if ($ENV{STAND_IN_TORN_REGISTRY}) {
        open(my $f, '>:utf8', $registry) or die;
        select(undef, undef, undef, $ENV{STAND_IN_TORN_REGISTRY});
        print $f '{"pid":' . $$ . ',"sessionId":"' . session() . '","cwd":' . json($registry_cwd) . ',"procStart":' . json($started)
            . ',"status":"' . $_[0] . '"}';
        close $f;
        return;
    }
    my $tmp = "$registry.tmp";
    open(my $f, '>:utf8', $tmp) or die;
    # A slow writer, as a loaded runner makes one (STAND_IN_SLOW_REGISTRY seconds).
    select(undef, undef, undef, $ENV{STAND_IN_SLOW_REGISTRY}) if $ENV{STAND_IN_SLOW_REGISTRY};
    print $f '{"pid":' . $$ . ',"sessionId":"' . session() . '","cwd":' . json($registry_cwd) . ',"procStart":' . json($started)
        . ',"status":"' . $_[0] . '"}';
    close $f;
    rename($tmp, $registry) or die;
}

sub json {
    my ($s) = @_;
    $s =~ s/(["\\])/\\$1/g;
    $s =~ s/([\x00-\x1f])/sprintf("\\u%04x", ord($1))/ge;
    return "\"$s\"";
}

# codex's rollout, opened to append and held open; late, with its head.
sub open_rollout {
    my $path = $ENV{STAND_IN_ROLLOUT};
    if ($ENV{STAND_IN_ROLLOUT_LATE} && open(my $h, '<', "$path.head")) {
        local $/;
        my $head = <$h>;
        close $h;
        open(my $f, '>', $path) or die;
        print $f $head;
        close $f;
    }
    open($rollout, '>>:utf8', $path) or die "can't open $path";
    $rollout->autoflush(1);
}

# A message codex took between turns, as a turn of its own in its rollout.
sub codex_turn {
    my ($text) = @_;
    return if ($ENV{STAND_IN_ROLLOUT} // '') eq '';
    open_rollout() unless defined $rollout;
    use POSIX qw(strftime);
    use Time::HiRes qw(gettimeofday);
    my ($sec, $usec) = gettimeofday;
    my $at = strftime("%Y-%m-%dT%H:%M:%S", gmtime($sec)) . sprintf(".%03dZ", $usec / 1000);
    my $turn = "stand-in-turn-" . ++$turns;
    my $parts = join(",", (map { '{"type":"local_image","path":' . json($_) . '}' } @images),
        '{"type":"text","text":' . json($text) . ',"text_elements":[]}');
    print $rollout '{"timestamp":"' . $at . '","type":"event_msg","payload":{"type":"task_started","turn_id":"' . $turn . '"}}' . "\n";
    print $rollout '{"timestamp":"' . $at . '","type":"event_msg","payload":{"type":"item_completed","turn_id":"' . $turn
        . '","item":{"type":"UserMessage","id":"u' . $turns . '","content":[' . $parts . ']}}}' . "\n";
    print $rollout '{"timestamp":"' . $at . '","type":"event_msg","payload":{"type":"task_complete","turn_id":"' . $turn . '"}}' . "\n";
}

sub record {
    return unless defined $transcript;
    open(my $f, '>>:utf8', $transcript) or return;
    print $f "$_[0]\n";
    close $f;
}

# What the registry says in `mode`: busy while working, but idle for
# working-lagging (the screen works, the registry still says idle);
# `waiting` under a dialog, as claude 2.1.290 writes it (ov-368), but busy
# for working-menu (a dialog drawn before the registry says so).
sub status_of {
    my ($m) = @_;
    return "waiting" if $m eq 'working-waiting';
    return "shell" if $m eq 'shells';
    return "busy" if $m eq 'shells-busy' || $m eq 'agents-shells';
    return "busy" if $m eq 'working-menu' || $m eq 'background' || (working($m) && $m ne 'working-lagging');
    return $m =~ /^(box-)?menu$/ ? "waiting" : "idle";
}

# A permission dialog drawn: menu, working-menu, or menu-lagging (drawn
# before claude's registry says so, which still says idle, ov-827).
# box-menu is one only while the box is empty.
sub menu { return $_[0] eq 'box-menu' ? $composer eq "" : $_[0] =~ /^(working-)?menu(-lagging)?$/ }
sub boxed { return $_[0] eq 'box-menu' && $composer ne "" }

# working-lagging: the screen works, the registry still says idle.
# working-waiting: the screen works, the registry says a dialog is up.
sub working { return $_[0] =~ /^working(-quiet|-hidden|-long|-lagging|-waiting|-background|-cleared)?$/ }

# The command claude's popup highlights for the box, or undef with no popup.
sub highlighted {
    return undef unless $agent eq 'claude' && $composer =~ m{^/([^\s]*)$};
    my $typed = $1;
    for my $c (@commands) {
        return $c->[0] if substr($c->[0], 1, length $typed) eq $typed;
    }
    for my $c (@commands) {
        return $c->[0] if $c->[1] ne '' && substr($c->[1], 0, length $typed) eq $typed;
    }
    return undef;
}

# The box with each placeholder's whole paste back in it, as claude sends it.
sub whole {
    my ($text) = @_;
    $text =~ s/(\[Pasted (?:text #\d+(?: \+\d+ lines)?|Content \d+ chars)\])/exists $whole{$1} ? $whole{$1} : $1/ge;
    return $text;
}

sub logged { my ($t) = @_; $t =~ s/\n/\\n/g; return $t }

# A paste as claude draws it: a long one as its placeholder.
sub collapsed {
    my ($text) = @_;
    my $breaks = () = $text =~ /\n/g;
    return $text unless $agent eq 'claude' && ($breaks >= 3 || units($text) > 800);
    $pasted++;
    my $shown = $breaks ? "[Pasted text #$pasted +$breaks lines]" : "[Pasted text #$pasted]";
    $whole{$shown} = $text;
    return $shown;
}
sub units { my ($t) = @_; my $n = length $t; $n++ while $t =~ /[^\x{0}-\x{ffff}]/g; return $n }

sub mode {
    open(my $f, '<', $control) or return "idle";
    local $/;
    my $m = <$f> // "";
    close $f;
    $m = decode_utf8($m);
    $m =~ s/\s+\z//;
    return $m eq "" ? "idle" : $m;
}

sub logit {
    open(my $f, '>>:utf8', $log) or return;
    print $f "$_[0]\n";
    close $f;
}

sub wrap {
    my ($text, $width) = @_;
    my @lines = ("");
    for my $word (split / /, $text) {
        if ($lines[-1] ne "" && length($lines[-1]) + 1 + length($word) > $width) {
            push @lines, $word;
        } else {
            $lines[-1] = $lines[-1] eq "" ? $word : "$lines[-1] $word";
        }
    }
    return @lines;
}

# The box's rows as claude draws them: wrapped at 60, or for Bring Here at
# the pane's width less 4.
sub box_rows {
    my @box = map { wrap($_, $draft ? $cols_wide - 4 : 60) } split(/\n/, $composer, -1);
    return @box ? @box : ("");
}

# ctrl+u: the last row's text, or an empty last row's line break and the
# row before it, kept for ctrl+y.
sub clear_row {
    my @box = box_rows();
    my $last = $box[-1];
    my $took;
    if ($last eq "" && $composer =~ /\n\z/) {
        $composer =~ s/\n\z//;
        my @before = box_rows();
        $took = "\n";
        $last = $before[-1];
    }
    $composer = substr($composer, 0, length($composer) - length($last));
    $killed = $last . ($took // "") . $killed;
}

# Whether a first-run prompt's cursor is on its second option.
my $second = 0;

sub slurp {
    open(my $f, '<:raw', $_[0]) or die "can't read $_[0]";
    local $/;
    my $all = <$f>;
    close $f;
    return $all;
}

sub draw {
    if ($mode eq 'chrome') {
        my $screen = decode_utf8(slurp($ENV{STAND_IN_CHROME}));
        $screen =~ s/\s+\z//;
        $screen =~ s/ \x{276f} (No, keep browser tools off)\n   (Yes, use my browser)/   $1\n \x{276f} $2/ if $second;
        print "\e[H\e[2J" . join("\r\n", split(/\n/, $screen));
        return;
    }
    if ($mode eq 'trust' && $ENV{STAND_IN_TRUST_BYTES}) {
        # Up to its queries of the terminal, whose replies would come back as keys.
        my ($drawn_bytes) = split /\e\[>0q/, slurp($ENV{STAND_IN_TRUST_BYTES});
        binmode STDOUT, ':raw';
        print "\e[H\e[2J" . $drawn_bytes . ($second ? slurp($ENV{STAND_IN_TRUST_DOWN}) : "");
        binmode STDOUT, ':utf8';
        return;
    }
    if ($mode eq 'trust') {
        open(my $f, '<:utf8', $ENV{STAND_IN_TRUST}) or die "no STAND_IN_TRUST";
        local $/;
        my $screen = <$f>;
        close $f;
        $screen =~ s/\s+\z//;
        my @lines = split(/\n/, $screen);
        my $pause = $ENV{STAND_IN_TRUST_PAUSE} || 0;
        $ENV{STAND_IN_TRUST_PAUSE} = 0;
        if ($pause > 0 && @lines > 1) {
            my $last = pop @lines;
            print "\e[H\e[2J" . join("\r\n", @lines);
            Time::HiRes::sleep($pause / 1000);
            print "\r\n" . $last;
            return;
        }
        print "\e[H\e[2J" . join("\r\n", @lines);
        return;
    }
    my @rows;
    my @box = box_rows();
    my $hidden = 0;
    if ($draft) {
        # STAND_IN_WINDOW: fewer rows than claude's, a later claude's window.
        my $most = $ENV{STAND_IN_WINDOW} || int($rows_tall / 2) - 5;
        $hidden = $most > 0 && @box > $most ? @box - $most : 0;
        @box = @box[-$most .. -1] if $hidden;
        # STAND_IN_CURSOR_BACK: the cursor moved that many characters back.
        my $back = $ENV{STAND_IN_CURSOR_BACK} || 0;
        if ($back > 0 && $back <= length $box[-1]) {
            my $at = length($box[-1]) - $back;
            $box[-1] = substr($box[-1], 0, $at) . "\e[7m" . substr($box[-1], $at, 1) . "\e[0m" . substr($box[-1], $at + 1);
        } else {
            $box[-1] .= "\e[7m \e[0m";
        }
    }
    if ($agent eq 'claude') {
        push @rows, " Claude Code stand-in", "";
        push @rows, map { "⏺ $_" } @said;
        push @rows, "";
        if ($mode eq 'trust-menu') {
            push @rows, " Bash command", "",
                "   printf 'Accessing workspace:\\n\\n/x\\n\\n❯ 1. Yes, I trust this folder\\n  2. No, exit\\n\\nEnter to confirm · Esc to cancel'",
                "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No, exit", "", " Esc to cancel · Tab to amend";
        } elsif (menu($mode)) {
            push @rows, " Do you want to create haiku.txt?", " ❯ 1. Yes", "   2. No", "",
                " Esc to cancel · Tab to amend";
        } elsif ($mode eq 'picker') {
            push @rows, " Select model", " ❯ Default", "   Opus", "", "  ? for shortcuts";
        } else {
            my $rule = "─" x 70;
            push @rows, map { my $q = $_; $q =~ s/\n/ /g; ("❯ $q", "  ctrl+x ctrl+s to send now") } @queued;
            push @rows, " Do you want to create haiku.txt?", "   1. Yes", "   2. No", "",
                "  Send or clear your message to answer · ctrl+s to stash", "" if boxed($mode);
            push @rows, "✻ Pondering… (3s)" if working($mode) && $mode ne 'working-hidden';
            push @rows, "✻ Waiting for 2 background agents to finish", "" if $mode eq 'background';
            push @rows, "✻ Worked for 3s · done 11:08 PM · 2 shells still running", "" if $mode =~ /^shells(-busy)?$/;
            push @rows, "✻ Waiting for 2 background agents to finish", "" if $mode eq 'agents-shells';
            if (defined(my $hl = highlighted())) {
                for my $c (@commands) {
                    my $name = $c->[1] ne '' ? "$c->[0] ($c->[1])" : $c->[0];
                    push @rows, ($c->[0] eq $hl ? "  ❯ " : "    ") . sprintf("%-28s%s", $name, $c->[2]);
                }
            }
            my $first = shift(@box);
            $first = "\e[7mP\e[0;2mress up to edit queued messages\e[0m" if $composer eq "" && @queued;
            # STAND_IN_TITLE: claude 2.1.358 in a named session: the title in
            # the box's top rule, after the rows out of sight, and no `❯` then
            # (ov-2380).
            my ($top, $marker) = ($rule, "❯\x{a0}");
            if (defined $ENV{STAND_IN_TITLE}) {
                $top = ($hidden ? "─── ↑ $hidden more " : "") . "─" x 20 . " $ENV{STAND_IN_TITLE} ─";
                $marker = "  " if $hidden;
            }
            push @rows, $top, $marker . $first, (map { "  $_" } @box), $rule;
            # claude drops `esc to interrupt` while its box holds something.
            # After a long paste claude 2.1.290 keeps `paste again to expand`
            # there, working or not: `working-long`, with its spinner row
            # above the box, as claude draws it; `working-hidden`, with none.
            # STAND_IN_VIM=INSERT: vim's insert mode, named below the box.
            push @rows, "  › draft stashed" if $stash ne "";
            push @rows, "  -- INSERT --" if ($ENV{STAND_IN_VIM} // "") eq "INSERT";
            push @rows, $mode =~ /^working-(hidden|long)$/ ? "  paste again to expand"
                : working($mode) && $composer eq "" ? "  ⏸ manual mode on · esc to interrupt"
                : working($mode) || boxed($mode) || ($mode eq 'background' && $composer ne "") ? "  ⏸ manual mode on"
                : $mode eq 'background' ? "  ⏸ manual mode on · ? for shortcuts · ← for agents · ↓ to manage"
                # claude 2.1.309 keeps its shells' count, and drops the hint,
                # once its box holds something (ov-795).
                : $mode =~ /^(agents-)?shells(-busy)?$/ ? "  ⏸ manual mode on · 2 shells" . ($composer eq "" ? " · ↓ to manage" : "")
                : "  ⏸ manual mode on · ? for shortcuts";
            push @rows, "", "  ⏺ main", map { "  ◯ general-purpose  Sleeper $_" . (" " x 40) . "19s · ↓ 23 tokens" } 1, 2
                if $mode =~ /background$/ || ($mode eq 'agents-shells' && $composer eq "");
        }
    } elsif ($agent eq 'cursor') {
        # cursor-agent 2026.08.11's screens (`captures/cursor-*.txt`, R-47):
        # one `  → ` row, a blank row, the model footer; `ctrl+c to stop` at
        # the row's right while it works; its permission menu under the same
        # arrow.
        push @rows, "  Cursor Agent stand-in", "";
        push @rows, map { "  $_" } @said;
        push @rows, "";
        if (menu($mode)) {
            push @rows, " Run this command?", " Not in allowlist: echo", "  → Run (once) (y)",
                "    Skip & tell the agent what to do instead (esc or n)";
        } else {
            push @rows, " Running  71 tokens", "" if working($mode);
            # A long draft wraps four columns in, under its first row's text.
            my @box = $composer eq "" ? ("\e[2mAdd a follow-up\e[0m") : box_rows();
            my $first = shift(@box);
            push @rows, "  → $first" . (working($mode) ? "      ctrl+c to stop" : ""), (map { "    $_" } @box),
                "", "  Auto · 7.9%", "  ~/src";
        }
    } else {
        push @rows, " OpenAI Codex stand-in", "";
        push @rows, map { "• $_" } @said;
        push @rows, "";
        if ($mode eq 'menu') {
            # Approval shape from core/captures/codex-blocked.txt. The
            # composer stays in memory while the dialog covers it.
            push @rows, "  Would you like to run the following command?", "",
                "  \$ echo banana > fruit.txt", "", "› 1. Yes, proceed (y)",
                "  2. Yes, and don't ask again (p)", "  3. No, and tell Codex what to do differently (esc)",
                "", "  Press enter to confirm or esc to cancel";
        } else {
            push @rows, "• Working (3s • esc to interrupt)" if working($mode);
            if (@queued) {
                push @rows, "• Messages to be submitted after next tool call (press esc to interrupt and send immediately)";
                push @rows, map { "  ↳ $_" } @queued;
            }
            if ($composer eq "") {
                push @rows, "› \e[2mExplain this codebase\e[0m";
            } else {
                push @rows, "› " . shift(@box), map { "  $_" } @box;
            }
            push @rows, "", working($mode) && $composer ne "" ? "  \e[2mtab to queue message\e[0m" : "  gpt-5 high · ~/src";
        }
    }
    print "\e[H\e[2J" . join("\r\n", @rows);
}

# A permission dialog answered No or Esc, as claude 2.1.309 records it: the
# tool's refusal, then the turn stopped, and back between turns (ov-816).
# Now, as claude stamps a record: `2026-10-27T05:03:04.123Z`.
sub stamp {
    my $t = Time::HiRes::time();
    my @g = gmtime(int $t);
    return sprintf('%04d-%02d-%02dT%02d:%02d:%02d.%03dZ', $g[5] + 1900, $g[4] + 1, $g[3], $g[2], $g[1], $g[0], int(($t - int $t) * 1000));
}

sub dialog_refused {
    record('{"type":"user","timestamp":"' . stamp() . '","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user for tool use]"}]}}');
    open(my $f, '>', $control) or die;
    print $f "idle";
    close $f;
}

# Each queued message as the next turn's prompt, as claude runs its queue.
sub run_queue {
    for my $q (@queued) {
        logit("SUBMIT " . logged($q));
        record('{"type":"user","message":{"role":"user","content":' . json($q) . '},"promptSource":"queued"}')
            if $mode ne 'working-quiet';
        (my $shown = $q) =~ s/\n/ /g;
        push @said, $shown;
    }
    @queued = ();
}

sub take {
    my ($text) = @_;
    $composer .= $text;
}

logit("START $$");
draw();
my $buf = "";
my $drawn = 0;    # screens sent so far, shown as the pane title
my $fired = "";   # an X-on-paste's paste has arrived: X stays up
while (1) {
    my $now = mode();
    $fired = "" if $now !~ /-on-paste$/;
    $now = $fired if $fired ne "";
    # quit: claude gone to the shell, the screen cleared as it goes, so
    # nothing of it is left to read (ov-823).
    if ($now eq 'quit') {
        print "\e[2J\e[H\e[?2004l";
        logit("MODE quit");
        exit 0;
    }
    if ($now ne $mode) {
        run_queue() if working($mode) && !working($now);
        $mode = $now;
        # Not when a test took the registry away.
        registry(status_of($mode)) if defined $registry && -e $registry;
        $composer = $1 if $mode =~ /^draft:(.*)$/s;
        $composer = "" if $mode eq 'working-cleared';
        print($mode eq 'nobracket' ? "\e[?2004l" : "\e[?2004h");
        draw();
        logit("MODE $mode");
        # Past the screen on the same pty, so tmux has drawn it when its
        # pane title says so: a test waits on this, not on the log
        # (`StandIn::show`).
        print "\e]2;stand-in $$ " . ++$drawn . "\a";
    }
    if ($late ne "" && Time::HiRes::time() >= $late_at) {
        take($late);
        $late = "";
        draw();
    }
    my $rin = "";
    vec($rin, fileno(STDIN), 1) = 1;
    next unless select(my $rout = $rin, undef, undef, 0.05);
    my $got = sysread(STDIN, my $chunk, 4096);
    last unless $got;
    $buf .= $chunk;
    while (length $buf) {
        if ($pasting) {
            my $end = index($buf, "\e[201~");
            if ($end < 0) { last }
            my $text = decode_utf8(substr($buf, 0, $end));
            $buf = substr($buf, $end + 6);
            $pasting = 0;
            if ($mode eq 'slow') {
                ($late, $late_at) = (collapsed($text), Time::HiRes::time() + 1);
            } elsif ($agent eq 'claude' && $mode ne 'mangle' && $text =~ m{^'?(/.*\.(?:png|jpe?g|gif|webp))'?$} && -f $1) {
                $pasted++;
                take("[Image #$pasted]");
            } elsif ($agent eq 'codex' && $mode ne 'mangle' && $text =~ m{^'?(/.*\.(?:png|jpe?g|gif|webp))'?$} && -f $1) {
                push @images, $1;
                take("[Image #" . scalar(@images) . "] ");
            } elsif ($agent eq 'codex' && $mode ne 'mangle' && length($text) > 1000) {
                my $shown = "[Pasted Content " . length($text) . " chars]";
                $whole{$shown} = $text;
                take($shown);
            } else {
                take($mode eq 'mangle' ? "[Pasted text #1]" : collapsed($text));
            }
            logit("PASTE " . logged($text));
            if ($mode =~ /^(.+)-on-paste$/) {
                ($fired, $mode) = ($1, $1);
                if ($1 eq 'torn') {
                    # Idle on screen, and the registry caught mid-write
                    # from now on (ov-645).
                    ($fired, $mode) = ('idle', 'idle');
                    open(my $t, '>', $registry) or die;
                    print $t '{"pid":';
                    close $t;
                } else {
                    registry(status_of($mode)) if defined $registry && -e $registry;
                }
            }
        } elsif (($mode eq 'chrome' || $mode eq 'trust') && $buf =~ s/^\e\[([AB])//) {
            my $down = $1 eq 'B';
            logit($down ? "DOWN" : "UP");
            $second = $down ? 1 : 0 unless $ENV{STAND_IN_DEAF};
        } elsif (substr($buf, 0, 6) eq "\e[200~") {
            $buf = substr($buf, 6);
            $pasting = 1;
        } elsif (substr($buf, 0, 1) eq "\r") {
            # A fenced Enter is said by the daemon's marker file (`fence_marker`).
            logit(-e "$control.fence" ? "ENTER fenced" : "ENTER");
            $buf = substr($buf, 1);
            my $sent = whole($composer);
            if ($mode eq 'chrome' || ($mode eq 'trust' && $ENV{STAND_IN_TRUST_BYTES} && !$second)) {
                logit($mode eq 'chrome' ? "CHROME " . ($second ? "on" : "off") : "EXITED");
                open(my $f, '>', $control) or die;
                print $f "working";
                close $f;
            } elsif ($mode eq 'trust') {
                logit("TRUSTED");
                open(my $f, '>', $control) or die;
                print $f "working";
                close $f;
            } elsif (defined(my $hl = highlighted())) {
                logit("COMMAND $hl");
                $composer = "";
            } elsif ($mode eq 'box-menu' && $composer eq "") {
                logit("ANSWERED enter");
            } elsif ($composer ne "" && (working($mode) || boxed($mode))) {
                logit("QUEUED " . logged($sent));
                record('{"type":"queue-operation","operation":"enqueue","content":' . json($sent) . ',"timestamp":"' . stamp() . '"}')
                    if $mode ne 'working-quiet';
                push @queued, $sent;
                $composer = "";
            } elsif ($composer ne "") {
                logit("SUBMIT " . logged($sent));
                record('{"type":"user","message":{"role":"user","content":' . json($sent) . '}}');
                if ($agent eq 'codex') {
                    codex_turn($sent);
                    @images = ();
                }
                (my $shown = $composer) =~ s/\n/ /g;
                push @said, $shown;
                ($composer, $stash) = ($stash, "");
            }
        } elsif ($buf eq "\e" && (menu($mode) || boxed($mode))) {
            # Esc on a permission dialog: claude 2.1.309 ends the turn as the
            # person stopping it, and keeps its box (ov-816).
            $buf = "";
            logit("ESC");
            dialog_refused();
        } elsif ($buf eq "\e") {
            $buf = "";
            logit("ESC");
            if (working($mode)) {
                record('{"type":"user","timestamp":"' . stamp() . '","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}');
                open(my $f, '>', $control) or die;
                print $f "idle";
                close $f;
            }
        } elsif (substr($buf, 0, 2) eq "\x18\x13") {
            $buf = substr($buf, 2);
            logit("SENDNOW");
            if (working($mode) && @queued) {
                record('{"type":"queue-operation","operation":"dequeue"}') for @queued;
                run_queue();
            } elsif (!working($mode) && $composer ne "") {
                logit("SUBMIT " . logged($composer));
                $composer = "";
            }
        } elsif ($draft && substr($buf, 0, 1) eq "\x15") {
            $buf = substr($buf, 1);
            logit("CLEARROW");
            clear_row() unless -e "$control.deaf";
        } elsif ($draft && substr($buf, 0, 1) eq "\x13") {
            $buf = substr($buf, 1);
            logit("STASH");
            ($composer, $stash) = ($stash, $composer) if $composer ne "" || $stash ne "";
        } elsif ($draft && substr($buf, 0, 1) eq "\x19") {
            $buf = substr($buf, 1);
            logit("PUTBACK");
            $composer .= $killed;
            $killed = "";
        } elsif (substr($buf, 0, 1) eq "\e") {
            # An escape that isn't a paste: drop it whole, a mouse report
            # (`ESC [ < 0 ; 41 ; 13 M`) or a reply (`ESC [ ? 6 c`) too.
            $buf =~ s/^\e\[?[<?>]?[0-9;]*\$?[A-Za-z~]?//;
        } elsif (menu($mode)) {
            # A key on a dialog picks its option, and the box keeps what it
            # held (ov-816); `2`, No, stops the turn as Esc does.
            $buf =~ s/^(.)//s;
            logit("ANSWERED " . decode_utf8($1));
            dialog_refused() if $1 eq '2';
        } else {
            $buf =~ s/^([^\e\r\x13\x15\x19]+)// or $buf =~ s/^(.)//s;
            $killed = "";
            take(decode_utf8($1));
            logit("TYPED " . decode_utf8($1));
        }
    }
    draw();
}
