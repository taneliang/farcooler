/// Whether the app's columns are the system's own split view (ov-2285, wiring/split.tsx), for as long as the app runs.
/// The Mac and iPhone Duo, folded or open: where ov-2274's pictures show that it works. No other iPhone ever has room for
/// two columns, so none pays for it. The iPad's two walks failed and left no picture, so its columns are ours until one
/// shows otherwise (reports/ov-2285): a test build tries it there, where its launch asks. Before iOS 26 the split view was never tried, and Android and the web have no such part: there the columns are ours.

import { Dimensions, Platform } from 'react-native'

import { SplitColumn, splitsFront } from '../../modules/fc-device/split-column'
import { systemColumns } from '../test-setup/columns'

/// An iPhone that folds, which is known while it is folded too: its cover is 466 by 678 and its open display 669 by 951.
/// Every other iPhone's screen is at least 1.7 times as tall as it is wide. An iPad's is as square as the Duo's, so ask
/// whether it is one first.
export const foldsOpen = ({ width, height }: { width: number; height: number }): boolean => Math.max(width, height) < 1.6 * Math.min(width, height)

const { isPad = false, isMacCatalyst = false } = Platform as { isPad?: boolean; isMacCatalyst?: boolean }
export const SPLIT = Platform.OS === 'ios' && SplitColumn !== null && parseInt(String(Platform.Version), 10) >= 26
  && (isMacCatalyst || (isPad ? systemColumns : foldsOpen(Dimensions.get('screen'))))

/// Whether Workspaces beside the chat is too (ov-2370, wiring/split-front.tsx). Never on an iPad, whose test build tries a tab's columns alone.
export const SPLIT_FRONT = SPLIT && splitsFront && (isMacCatalyst || !isPad)
