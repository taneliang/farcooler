/// The system's pickers (ov-2112): photos from the library, and files. Each
/// answers what was chosen, none when it was closed, and each file is read
/// only when its bytes are asked for, so one too large never is
/// (glacier-core's sync/attach.ts).
///
/// The camera (ov-2236) is the system's too, and does ask, the first time it is chosen. The other two don't: the picker is the system's own, and the app
/// gets only what was chosen. A picker leaves a copy in the app's cache, which
/// goes once it has been read, or refused. On a Mac that cache is `~/Library/Caches`, every program's: the pickers name
/// their own folders there, and only the copy itself is deleted (cache-folder.ts).

import { getDocumentAsync } from 'expo-document-picker'
import { File as LocalFile } from 'expo-file-system'
import { launchCameraAsync, launchImageLibraryAsync, requestCameraPermissionsAsync, UIImagePickerPreferredAssetRepresentationMode } from 'expo-image-picker'
import { Platform } from 'react-native'

import type { Attachable } from '@farcooler/glacier-core/protocol/transport'

/// One chosen file, and how to let its copy go.
export interface Picked extends Attachable { drop(): void }

export async function pickPhotos(most: number): Promise<Picked[]> {
  const { assets } = await launchImageLibraryAsync({
    mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: most, orderedSelection: true,
    // An iPhone's own format is one no agent reads: JPEG, as Safari gives a page. At full quality that is larger than
    // the photo was. Android gives the file as it is.
    quality: Platform.OS === 'ios' ? 0.9 : 1,
    preferredAssetRepresentationMode: UIImagePickerPreferredAssetRepresentationMode.Compatible,
  })
  return (assets ?? []).map(({ uri, fileName, mimeType, fileSize, file }) =>
    picked(uri, fileName || `Photo${/\.\w+$/.exec(uri)?.[0] ?? ''}`, mimeType, fileSize, file))
}

/// Older Androids give the camera a place to write only with a permission to the phone's storage, which the app never asks for.
export const HAS_CAMERA = Platform.OS !== 'android' || Number(Platform.Version) >= 29

/// The person has said no to the camera, here or in Settings.
export class NoCamera extends Error {}

export async function takePhoto(): Promise<Picked[]> {
  if (!(await requestCameraPermissionsAsync()).granted) throw new NoCamera()
  const { assets } = await launchCameraAsync({ mediaTypes: ['images'], quality: 0.9 })
  return (assets ?? []).map(({ uri, mimeType, fileSize, file }) => picked(uri, `Photo${/\.\w+$/.exec(uri)?.[0] ?? '.jpg'}`, mimeType, fileSize, file))
}

export async function pickFiles(): Promise<Picked[]> {
  const { assets } = await getDocumentAsync({ multiple: true, base64: false })
  return (assets ?? []).map(({ uri, name, mimeType, size, file }) => picked(uri, name, mimeType, size, file))
}

/// `file` is there only in a browser, where the app's checks run.
export function picked(uri: string, name: string, type = '', size: number | undefined, file: File | undefined): Picked {
  if (file) return { name, type, size: file.size, arrayBuffer: () => file.arrayBuffer(), drop() {} }
  const copy = new LocalFile(uri)
  return {
    name, type, size: size ?? copy.size,
    arrayBuffer: () => copy.arrayBuffer(),
    drop() { try { copy.delete() } catch { /* the system clears its cache */ } },
  }
}
