/// `-fcColumns system` puts an iPad's columns in the system's split view (screens/split.ts), so that one build is walked with
/// both: scripts/ios-shoot.mjs's `system` and `app`.
import { Platform, Settings } from 'react-native'

export const systemColumns: boolean = Platform.OS === 'ios' && Settings.get('fcColumns') === 'system'
