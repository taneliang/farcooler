#!/usr/bin/env python3
"""Tests for web-link-soak.py (ov-1518)."""
import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("soak", Path(__file__).with_name("web-link-soak.py"))
soak = importlib.util.module_from_spec(spec)
spec.loader.exec_module(soak)

C = "farcooler-web-0123456789abcdef"
LOG = f"""\
\x1b[2m2026-12-03T14:00:00.1Z\x1b[0m  INFO farcoolerd: farcoolerd listening socket=/x.sock
2026-12-03T14:00:00.3Z  INFO farcooler_rtc::link: listening for web sessions through the relay
2026-12-03T14:00:01.0Z  INFO farcooler_rtc::door: web session connected session=s1
2026-12-03T14:00:02.0Z  INFO farcooler_transport::listener: a device session began client={C} scope=control
2026-12-03T14:30:00.0Z  INFO farcooler_transport::listener: a device session ended client={C} reason=closed cause=socket-close idle_ms=812
2026-12-03T14:30:05.0Z  INFO farcooler_transport::listener: a device session began client={C} scope=control
2026-12-03T14:45:00.0Z  INFO farcooler_rtc::link: listening for web sessions through the relay
2026-12-03T15:00:00.0Z  INFO farcooler_transport::listener: a device session ended client={C} reason=closed cause=probe-timeout idle_ms=7100 client_idle_ms=7003
2026-12-03T15:10:00.0Z  INFO farcooler_transport::listener: a device session began client={C} scope=control
2026-12-03T15:20:00.0Z  INFO farcooler_transport::listener: a device session ended client={C} reason=closed cause=sign-out idle_ms=10
2026-12-03T15:21:00.0Z  INFO farcooler_transport::listener: a device session began client={C} scope=control
2026-12-03T15:40:00.0Z  INFO farcooler_transport::listener: a device session ended client={C} reason=closed cause=socket-close idle_ms=40
2026-12-03T17:00:00.0Z  INFO farcooler_transport::listener: a device session began client={C} scope=control
2026/12/03 14:00:00 helper: noise that has no ISO stamp client=nope
"""


def report_of(log, since, hours=2):
    with tempfile.TemporaryDirectory() as d:
        (Path(d) / "farcoolerd.log").write_text(log)
        s = soak.parse_time(since)
        return soak.report(soak.events(soak.read_logs(Path(d))), s,
                           s + soak.timedelta(hours=hours), 60)


def run(since="2026-12-03T14:00Z", hours=2):
    with tempfile.TemporaryDirectory() as d:
        (Path(d) / "farcoolerd.log").write_text(LOG)
        s = soak.parse_time(since)
        return soak.report(soak.events(soak.read_logs(Path(d))), s,
                           s + soak.timedelta(hours=hours), 60)


class Soak(unittest.TestCase):
    def test_counts_each_client_with_cause_and_idle(self):
        r = run()
        (name, c), = r["clients"].items()
        self.assertEqual((c["began"], c["ended"]), (4, 4))
        self.assertEqual(c["causes"], {"socket-close": 2, "probe-timeout": 1, "sign-out": 1})
        self.assertEqual(c["idle_ms"], [812, 7100, 10, 40])
        self.assertEqual((r["restarts"], r["web_connected"]), (1, 1))

    def test_a_relay_reconnect_is_told_apart_from_a_restart(self):
        r = run()
        self.assertEqual((r["relay_listening"], r["relay_reconnects"]), (2, 1))
        self.assertEqual(r["relay_reconnect_at"], ["2026-12-03T14:45:00Z"])
        self.assertIn("1 without a restart", soak.render(r))
        self.assertEqual(run(since="2026-12-03T14:40Z", hours=1)["relay_reconnects"], 1)

    def test_a_drop_is_giving_up_or_coming_straight_back(self):
        drops = run()["drops"]
        self.assertEqual([(d["cause"], d["came_back"]) for d in drops],
                         [("socket-close", True), ("probe-timeout", False)])
        self.assertEqual(drops[1]["client_idle_ms"], "7003")

    def test_a_closed_page_and_a_sign_out_are_not_drops(self):
        r = run(since="2026-12-03T15:05Z", hours=1)
        self.assertEqual(r["drops"], [])

    def test_a_link_the_page_replaced_is_a_drop(self):
        # The order seen on the owner's Mac (18:22Z, Dec 3): the page began a
        # new link, then the old one closed after ~30 s of silence.
        log = f"""\
2026-12-03T18:21:11.0Z  INFO farcooler_transport::listener: a device session began client={C} scope=control
2026-12-03T18:22:08.0Z  INFO farcooler_transport::listener: a device session began client={C} scope=control
2026-12-03T18:22:13.0Z  INFO farcooler_transport::listener: a device session ended client={C} reason=closed cause=socket-close idle_ms=31644
"""
        r = report_of(log, since="2026-12-03T18:15Z")
        (d,) = r["drops"]
        self.assertEqual((d["came_back"], d["replaced"], d["silent"]), (False, True, True))
        (c,) = r["clients"].values()
        self.assertEqual((c["silent"], c["open_at_end"]), (1, 1))
        self.assertIn("replaced=True silent=True", soak.render(r))

    def test_a_links_own_begin_never_makes_it_a_drop(self):
        log = f"""\
2026-12-03T18:21:11.0Z  INFO farcooler_transport::listener: a device session began client={C} scope=control
2026-12-03T18:21:40.0Z  INFO farcooler_transport::listener: a device session ended client={C} reason=closed cause=socket-close idle_ms=200
"""
        r = report_of(log, since="2026-12-03T18:15Z")
        self.assertEqual(r["drops"], [])
        (c,) = r["clients"].values()
        self.assertEqual((c["silent"], c["open_at_end"]), (0, 0))

    def test_a_restart_closes_every_link_it_saw(self):
        # A restart ends every link without an end line, so a link begun after
        # it is the only one open: its own socket-close is no replacement.
        log = f"""\
2026-12-03T18:20:00.0Z  INFO farcooler_transport::listener: a device session began client={C} scope=control
2026-12-03T18:21:00.0Z  INFO farcoolerd: farcoolerd listening socket=/x.sock
2026-12-03T18:21:30.0Z  INFO farcooler_transport::listener: a device session began client={C} scope=control
2026-12-03T18:22:00.0Z  INFO farcooler_transport::listener: a device session ended client={C} reason=closed cause=socket-close idle_ms=200
"""
        r = report_of(log, since="2026-12-03T18:15Z")
        self.assertEqual(r["drops"], [])
        (c,) = r["clients"].values()
        self.assertEqual(c["open_at_end"], 0)

    def test_a_link_begun_before_the_window_counts_as_open(self):
        # The old link began before --since; the page replaced it inside the
        # window, and the old one closed after the silence.
        log = f"""\
2026-12-03T18:00:00.0Z  INFO farcoolerd: farcoolerd listening socket=/x.sock
2026-12-03T18:10:00.0Z  INFO farcooler_transport::listener: a device session began client={C} scope=control
2026-12-03T18:22:08.0Z  INFO farcooler_transport::listener: a device session began client={C} scope=control
2026-12-03T18:22:13.0Z  INFO farcooler_transport::listener: a device session ended client={C} reason=closed cause=socket-close idle_ms=31644
"""
        r = report_of(log, since="2026-12-03T18:15Z")
        (d,) = r["drops"]
        self.assertEqual((d["came_back"], d["replaced"]), (False, True))
        (c,) = r["clients"].values()
        self.assertEqual((c["began"], c["ended"], c["open_at_end"], c["open_at_start"]), (1, 1, 1, 1))
        self.assertEqual(r["restarts"], 0)

    def test_a_restart_just_before_the_window_is_no_relay_reconnect(self):
        log = """\
2026-12-03T18:14:59.0Z  INFO farcoolerd: farcoolerd listening socket=/x.sock
2026-12-03T18:15:01.0Z  INFO farcooler_rtc::link: listening for web sessions through the relay
"""
        r = report_of(log, since="2026-12-03T18:15Z")
        self.assertEqual((r["relay_listening"], r["relay_reconnects"]), (1, 0))

    def test_a_relay_reconnect_names_what_closed_the_socket(self):
        listening = "INFO farcooler_rtc::link: listening for web sessions through the relay"
        closed = "INFO farcooler_rtc::link: the relay socket closed"
        log = f"""\
2026-12-03T18:00:00.0Z  INFO farcoolerd: farcoolerd listening socket=/x.sock
2026-12-03T18:00:01.0Z  {listening}
2026-12-03T18:14:59.0Z  {closed} cause=pong-timeout up_ms=898000
2026-12-03T18:15:20.0Z  {closed} cause=dial-timeout up_ms=0
2026-12-03T18:15:22.0Z  {listening}
2026-12-03T18:20:22.0Z  {closed} cause=relay-close up_ms=300000 code=1001
2026-12-03T18:20:23.0Z  {listening}
2026-12-03T18:30:00.0Z  {listening}
2026-12-03T18:40:00.0Z  {closed} cause=http-503 up_ms=0
"""
        r = report_of(log, since="2026-12-03T18:15Z")
        # The close just before the window still explains the first reconnect,
        # but only closes inside the window are counted.
        self.assertEqual([[c["cause"] for c in x["after"]] for x in r["relay_reconnect_after"]],
                         [["pong-timeout", "dial-timeout"], ["relay-close"], []])
        self.assertEqual(r["relay_close_causes"], {"dial-timeout": 1, "relay-close": 1, "http-503": 1})
        text = soak.render(r)
        self.assertIn("relay reconnect at 2026-12-03T18:20:23Z after "
                      "relay-close code 1001 at 2026-12-03T18:20:22Z (up 300 s)", text)
        self.assertIn("relay reconnect at 2026-12-03T18:30:00Z after a close with no logged cause", text)

    def test_the_window_bounds_what_is_counted(self):
        self.assertEqual(run(since="2026-12-03T18:00Z")["clients"], {})

    def test_the_client_id_is_never_printed_whole(self):
        text = soak.render(run())
        self.assertNotIn(C, text)
        self.assertIn("farcooler-we…", text)
        self.assertNotIn("nope", text)


if __name__ == "__main__":
    unittest.main()
