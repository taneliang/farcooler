/// The system's own tab bar (ov-2088, ov-2091): UITabBarController, and Material's navigation bar. The web export has
/// neither, and draws ours alone (tab-navigator.web.tsx).

export { createNativeBottomTabNavigator as createTabNavigator } from '@react-navigation/bottom-tabs/unstable'
/// Whether there is a system bar to draw.
export const SYSTEM_BAR: boolean = true
