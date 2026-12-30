/// React Native's LayoutAnimation, which has no web: how often it was asked to animate the next drawing.
export const animated = { count: 0 }
export default { Types: { keyboard: 'keyboard' }, configureNext: (): void => { animated.count++ } }
