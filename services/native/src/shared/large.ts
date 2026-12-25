/// Large text (ov-2095). From this size on, a row's words have its width to themselves, and its age and buttons go under
/// them, as in the systems' own lists. A title isn't cut either: two lines of it would be only a few words.

import { useWindowDimensions } from 'react-native'

import { WEB } from './web'

const LARGE = 1.3
export const isLarge = (fontScale: number): boolean => fontScale > LARGE
const useNative = (): boolean => isLarge(useWindowDimensions().fontScale)
/// Never on the web, whose page is the browser's to size.
export const useLarge: () => boolean = WEB ? () => false : useNative
