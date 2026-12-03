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
2026/12/03 14:00:00 tailcat: noise that has no ISO stamp client=nope
"""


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

    def test_the_window_bounds_what_is_counted(self):
        self.assertEqual(run(since="2026-12-03T18:00Z")["clients"], {})

    def test_the_client_id_is_never_printed_whole(self):
        text = soak.render(run())
        self.assertNotIn(C, text)
        self.assertIn("farcooler-we…", text)
        self.assertNotIn("nope", text)


if __name__ == "__main__":
    unittest.main()
