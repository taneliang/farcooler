#!/bin/sh
# export.sh TREE OUT: the web export of a throwaway copy of the repo at TREE, with a stand-in workspace name, as the
# stand-in runner names none. It changes TREE.
set -e
cd "$1/services/native"
python3 - <<'PY'
p='src/screens/Spaces.tsx'; s=open(p).read()
for old, new in [
  ("() => !!source?.workspaces?.some(one => one.id === source.workspace))", "() => true)"),
  ("if (!source || !spaces || !shown) return null", "if (!source || !spaces || !shown) return <View style={[styles.line, style]}><Text numberOfLines={2} maxFontSizeMultiplier={1.3} style={[styles.name, { color: t.textMuted }]}>Main · overnight</Text><Icon of=\"chevrons-up-down\" like={styles.name} color={t.textMuted} /></View>"),
]:
  s=s.replace(old, new)
open(p,'w').write(s)
PY
npx expo export --platform web --output-dir "$2" 2>&1 | tail -3
