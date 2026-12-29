/// The same in a browser, where the app's checks run.

import type { Save } from './local-picture'

export const savePicture: Save = async (bytes, kind) => {
  const uri = URL.createObjectURL(new Blob([bytes as BlobPart], { type: kind === 'jpg' ? 'image/jpeg' : `image/${kind}` }))
  return { uri, remove: () => URL.revokeObjectURL(uri) }
}
