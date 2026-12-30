/// A touch on the message box, answered by the whole box with Material's state layer and ripple (ov-2254).
///
/// The words take the touch, and are smaller than the box. So the ripple is on a layer under them that is as large as the
/// box, told of the touch by the two commands that `Pressable` itself gives a view with `android_ripple`.

import { useRef, type ComponentRef, type ReactNode } from 'react'
import { codegenNativeCommands, StyleSheet, TouchableNativeFeedback, View, type HostComponent, type PressableProps, type ViewProps } from 'react-native'

import { useTheme } from '../shared/theme'

type Layer = ComponentRef<typeof View>
type Commands = {
  hotspotUpdate(view: ComponentRef<HostComponent<ViewProps>>, x: number, y: number): void
  setPressed(view: ComponentRef<HostComponent<ViewProps>>, pressed: boolean): void
}
const commands = codegenNativeCommands<Commands>({ supportedCommands: ['hotspotUpdate', 'setPressed'] })

export function useFieldTouch(radius: number): { layer: ReactNode; touch: Pick<PressableProps, 'onPressIn' | 'onPressOut'> } {
  const { ripple } = useTheme()
  const layer = useRef<Layer>(null)
  if (!ripple) return { layer: null, touch: {} }
  const press = (pressed: boolean): void => {
    if (layer.current) commands.setPressed(layer.current as never, pressed)
  }
  return {
    layer: <View ref={layer} pointerEvents="none" collapsable={false} style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
      nativeBackgroundAndroid={TouchableNativeFeedback.Ripple(ripple, false)} />,
    touch: {
      onPressIn: ({ nativeEvent: { pageX, pageY } }) => {
        // The ripple spreads from the finger.
        layer.current?.measure((_x, _y, _width, _height, left, top) => {
          if (layer.current) commands.hotspotUpdate(layer.current as never, pageX - left, pageY - top)
        })
        press(true)
      },
      onPressOut: () => press(false),
    },
  }
}
