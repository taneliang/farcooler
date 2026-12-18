# ov-1980: board hygiene, Dec 18

Research and board edits only. Evidence: the board's own record (63 landings since Dec 15, each through the
area-selected landing check and main CI; CI red only for ov-1984 and ov-1960, both browser walks), the card
histories (last gate finding per test), and the code on main at b2fb6869a. GitHub was not reachable from the
session (the agent token is a placeholder), so no run was read there.

**What this pass could not do:** the board refused this session's status writes ("this client may read the
board but not write to it"). Notes, theme moves, theme stories and one new ticket (ov-1986) went through.
Every card below marked CLOSE has a note saying so, and still needs its status set by someone who can.

## Closed (recommend: set the status)

Cancelled, fixtures: ov-1809 to ov-1814 (gate-flaky self-test data, candidate c0ffee; filed ov-1986 for the leak).

Cancelled, no repeat since Dec 15: ov-1818, ov-1822, ov-1823, ov-1828, ov-1830, ov-1839, ov-1866 (folded into ov-1851).

Cancelled, agent-session artefact (pass with FARCOOLER_* unset): ov-1837, ov-1838, ov-1840.

Done: ov-1177 (area-selected landing check), ov-1696 (canary-gate follows re-runs), ov-1706 (ov-1785), ov-1761
(ov-1958), ov-1792 (red-main-fix base rule). Lean tests duplicates, landed under other keys: ov-1795 (ov-1851),
ov-1797 (ov-1852, 1859, 1860), ov-1798 (ov-1879), ov-1799 (ov-1882), ov-1800 (ov-1883), ov-1802 (ov-1886),
ov-1803 (ov-1884), ov-1804 (ov-1890).

Cancelled, superseded or gone: ov-1370, ov-1433 (no Android CI job), ov-1459 (Glacier), ov-1639 (owner: no WSL),
ov-1658, ov-1664, ov-1675, ov-1676 (throwaway probes), ov-1695, ov-1698, ov-1708 (into ov-1714), ov-1750,
ov-1752 (into ov-1913), ov-1780.

## Kept, with a theme

Fast iteration: ov-1728, ov-1787. Orchestrator runs the engine: ov-1703, ov-1713, ov-1714, ov-1718, ov-1701,
ov-1749, ov-1877, ov-1912, ov-1975. Work from any device: ov-1688, ov-1957. Engineering health: ov-1611.
Calm web UI: ov-1928, ov-1929. Lean tests: ov-1967, ov-1969, ov-1986.

## Themes

Story and Next rewritten for every active theme so they name only open tickets; Web first and Linux dev box
now say Done (no open cards once the closes above are applied).
