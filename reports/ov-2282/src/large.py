# large.py TREE: in a throwaway copy of the repo at TREE, draw the web export's iOS look at 1.3, the most the chat's
# head grows, while localStorage['fc.big'] is set: a browser has no text size of its own for the app to read.
import sys
d = sys.argv[1] + '/services/native'
def sub(p, a, b):
    s = open(p).read()
    assert a in s, (p, a)
    open(p, 'w').write(s.replace(a, b, 1))
p = d + '/src/shared/theme.web.ts'
sub(p, "    ...apple(true, 'monospace'),\n", "    ...grown(apple(true, 'monospace')),\n")
sub(p, "function ios(isDark", "const BIG = typeof localStorage !== 'undefined' && localStorage.getItem('fc.big') ? 1.3 : 1\nconst grown = <T extends ReturnType<typeof apple>>(a: T): T => ({ ...a, type: Object.fromEntries(Object.entries(a.type).map(([k, v]) => [k, { ...v, fontSize: v.fontSize * BIG, lineHeight: v.lineHeight * BIG }])) as T['type'] })\n\nfunction ios(isDark")
sub(d + '/src/wiring/chat.tsx', "const { width, height: windowHeight, fontScale } = useWindowDimensions()", "const { width, height: windowHeight } = useWindowDimensions()\n  const fontScale = localStorage.getItem('fc.big') ? 1.3 : 1")
# The sizes above are grown already, so the head's own sums mustn't grow them again. Before ov-2282 there are none.
p = d + '/src/wiring/chat.tsx'
if 'const by = Math.min(fontScale, GROWS)' in open(p).read():
    sub(p, 'const by = Math.min(fontScale, GROWS)', 'const by = 1')
