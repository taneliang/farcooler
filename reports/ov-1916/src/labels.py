"""Hand labels for the 136 landing-check rejections of Dec 3-17 (ov-1916).

Index = position in rejections2.json (sorted by receipt time). Each entry:
(suite, class). Suites: rust, webunit, walk, relay, wire, compile, other.
Classes:
  bug      the check caught a product defect; the repair changed shipped code
  rule     a lint, budget, layer, allow-list or compile rule the change broke
  update   a test's expectation went stale with an intended change (walk
           selector, harness, picture baseline); the repair changed the test
  testbug  the test or its fixture was wrong (temp dirs, socket length, env)
  tooling  the gate's own scripts, maps or self-tests needed a change
  flake    load, timing or infrastructure; the repair loosened a limit or
           nothing changed
"""
L = {}
def put(idx, suite, cls):
    for i in ([idx] if isinstance(idx, int) else idx):
        L[i] = (suite, cls)
put([0, 2, 3, 4, 7, 8, 17, 18, 23, 24, 32, 35, 37, 50, 51, 52, 53, 54, 57, 58, 61, 68, 106, 114, 117, 121, 123], 'wire', 'rule')
put([19, 21, 22, 33], 'other', 'rule')          # test-floor (Swift) and the client's export floor
put([1, 6, 9, 10, 13, 20, 25, 26, 45, 46, 64, 101, 105, 109, 110, 111, 118, 119, 120, 124, 125, 126, 127], 'wire', 'tooling')
put([30, 31], 'rust', 'tooling')               # leak check counted SwiftPM scratch
put([43, 44, 48, 59, 74, 84, 86], 'wire', 'flake')
put([27, 29, 55, 83, 98], 'compile', 'rule')
put([5], 'walk', 'tooling')
put([11, 65, 67, 72, 73, 76, 77, 81, 82, 85, 97, 104, 122], 'walk', 'update')
put(list(range(128, 136)), 'walk', 'update')  # one stories picture baseline, eight rejections
put([28], 'walk', 'testbug')
put([14, 15, 16, 38, 66, 79, 89, 91, 93, 95, 96], 'walk', 'flake')
put([69, 70, 113], 'walk', 'bug')              # ov-1742 first-run takeover hid terminals; ov-1719 copy
put([71], 'wire', 'rule')                      # glacier-lint
put([49], 'webunit', 'rule')                   # glacier-lint's no-module-state rule, reached via npm test
put([62], 'rust', 'bug')                       # ov-1765: rep allow-list test caught an unclassified RPC
put([34, 36, 47, 56, 75, 78, 80, 88, 99, 100, 103], 'rust', 'flake')
put([41, 107, 116], 'rust', 'testbug')
put([115], 'rust', 'update')
put([42, 60, 63, 87, 90, 92, 94, 102, 108], 'relay', 'flake')
put([12], 'other', 'flake')                    # Swift UI test, Mac app since removed
put([39, 40], 'other', 'flake')                # disk full, /tmp refused the queue ticket
put([112], 'wire', 'rule')                     # doc-comment check
assert sorted(L) == list(range(136)), sorted(set(range(136)) - set(L))
