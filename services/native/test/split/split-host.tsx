/// A stand-in for react-native-screens' Split.Host (4.31.0) in Chrome, for the trial's own JavaScript (ov-2274). It keeps
/// what its iOS source says of folding, and says nothing of what UIKit does: that is the CI Mac's to show.
///
/// - Every column is made once and stays made, on show or not.
/// - Narrow, it shows one column: the one named for it as it folds (`topColumnForCollapsing`), then the one `show` asks for.
///   Its bar's Back goes to the column before, and only the columns say so, as they come and go.
/// - The inspector is beside the rest where there is room, else over them.

import { Children, useEffect, useImperativeHandle, useRef, useState, type ReactElement, type ReactNode, type Ref } from 'react'
import { Pressable, StyleSheet, Text, useWindowDimensions, View, type ViewProps } from 'react-native'

export const SafeAreaView = ({ edges: _, style, ...props }: ViewProps & { edges?: object }): ReactNode => <View {...props} style={[{ flex: 1 }, style]} />

type Column = 'primary' | 'supplementary' | 'secondary'
const COLUMNS: Column[] = ['primary', 'supplementary', 'secondary']
interface PartProps { children?: ReactNode; onDidAppear?(): void; onDidDisappear?(): void }
const Part = ({ children }: PartProps): ReactNode => children
const Side = ({ children }: PartProps): ReactNode => children

function Shown({ on, part, style }: { on: boolean; part: ReactElement<PartProps>; style: object }): ReactNode {
  const said = useRef(part.props)
  said.current = part.props
  const was = useRef(false)
  useEffect(() => {
    if (on !== was.current) (on ? said.current.onDidAppear : said.current.onDidDisappear)?.()
    was.current = on
  }, [on])
  return <View style={on ? [styles.part, style] : styles.gone}>{part}</View>
}

function Host({ ref, children, columnMetrics: metrics, showInspector, topColumnForCollapsing: top, onCollapse, onExpand, onInspectorHide }: {
  ref?: Ref<object>; children: ReactNode; columnMetrics: Record<string, number>; showInspector: boolean; topColumnForCollapsing: Column
  onCollapse(): void; onExpand(): void; onInspectorHide(): void
}): ReactNode {
  const { width } = useWindowDimensions(), narrow = width < 620
  const [at, setAt] = useState<Column>(top)
  useImperativeHandle(ref, () => ({ show: setAt, hide: () => {} }), [])
  const first = useRef(true)
  useEffect(() => {
    if (first.current && !narrow) { first.current = false; return }
    first.current = false
    if (narrow) { setAt(top); onCollapse() } else onExpand()
  }, [narrow])
  const parts = Children.toArray(children) as ReactElement<PartProps>[]
  const wide = { primary: metrics.preferredPrimaryColumnWidthOrFraction, supplementary: metrics.preferredSupplementaryColumnWidthOrFraction, secondary: undefined }
  const room = width - (showInspector && width >= 1200 ? metrics.preferredInspectorColumnWidthOrFraction : 0)
  const shows = (column: Column): boolean => narrow ? at === column : column !== 'primary' || room >= 1000
  return (
    <View style={styles.host}>
      {narrow && at !== 'primary' && <Pressable testID="system-back" onPress={() => setAt(COLUMNS[COLUMNS.indexOf(at) - 1])}><Text>Back</Text></Pressable>}
      <View style={styles.row}>
        {parts.filter(({ type }) => type === Part).map((part, i) => <Shown key={COLUMNS[i]} part={part} on={shows(COLUMNS[i])} style={narrow || !wide[COLUMNS[i]] ? styles.fill : { width: wide[COLUMNS[i]] }} />)}
        {parts.filter(({ type }) => type === Side).map(part => <Shown key="inspector" part={part} on={showInspector} style={width >= 1200 ? { width: metrics.preferredInspectorColumnWidthOrFraction } : StyleSheet.absoluteFill} />)}
      </View>
      {showInspector && width < 1200 && <Pressable testID="system-dismiss" onPress={onInspectorHide} style={styles.dismiss}><Text>Dismiss</Text></Pressable>}
    </View>
  )
}
export const Split = { Host, Column: Part, Inspector: Side }

const styles = StyleSheet.create({
  host: { flex: 1, minHeight: 0 }, row: { flex: 1, minHeight: 0, flexDirection: 'row' }, fill: { flex: 1, minWidth: 0 },
  part: { minHeight: 0, borderRightWidth: 1, borderRightColor: '#8884', backgroundColor: 'Canvas' }, gone: { display: 'none' }, dismiss: { position: 'absolute', top: 0, right: 0, zIndex: 9 },
})
