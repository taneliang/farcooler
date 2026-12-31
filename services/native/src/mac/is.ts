/// Whether this is the Mac app (Mac Catalyst, mac-catalyst.js). An iPad, an iPhone and the web are not.
import { Platform } from 'react-native'

export const MAC: boolean = Platform.OS === 'ios' && (Platform as { isMacCatalyst?: boolean }).isMacCatalyst === true
