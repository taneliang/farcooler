/// The app's own folder of a name in the system's cache (ov-2264). A phone gives each app a cache of its own. The Mac app
/// isn't sandboxed, so its cache is the person's `~/Library/Caches`, which every program shares: there the folder is
/// under one named for the app, as macOS asks, so that what the app deletes is never another program's.
///
/// That keeps the files apart, not secret: on a Mac any program the person runs can read them.

import { applicationId } from 'expo-application'
import { Directory, Paths } from 'expo-file-system'
import { Platform } from 'react-native'

export function cacheFolder(name: string): Directory {
  if (Platform.OS !== 'ios' || !Platform.isMacCatalyst) return new Directory(Paths.cache, name)
  // Never the shared folder instead: what asks can do without its files.
  if (!applicationId) throw new Error('This app has no bundle ID to name its cache by')
  return new Directory(Paths.cache, applicationId, name)
}
