package dev.farcooler.testprovider

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.PersistableBundle
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException

/// Copies what the walk asks for (ov-2385, scripts/parts-walk.mjs), as another app would, and goes: adb has no clipboard.
///
///   am start -W -n dev.farcooler.testprovider/.CopyActivity --es words 'a line' | --ei lines 200 | --es file picture.png|broken.png
class CopyActivity : Activity() {
  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    val words = intent.getStringExtra("words") ?: (1..intent.getIntExtra("lines", 0)).joinToString("\n") { "line $it" }
    val clip = intent.getStringExtra("file")?.let { ClipData.newUri(contentResolver, it, Uri.parse("content://dev.farcooler.testprovider.pictures/$it")) }
      ?: ClipData.newPlainText("words", words)
    // Android's own preview of what was copied would lie over the message box. An emulator leaves it out when asked.
    clip.description.extras = PersistableBundle().apply { putBoolean("com.android.systemui.SUPPRESS_CLIPBOARD_OVERLAY", true) }
    getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
    finish()
  }
}

/// What it copied: a picture, or one that can't be read.
class PictureProvider : ContentProvider() {
  override fun onCreate() = true
  override fun getType(uri: Uri) = "image/png"
  override fun query(uri: Uri, columns: Array<String>?, where: String?, args: Array<String>?, order: String?): Cursor =
    MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME)).apply { addRow(arrayOf(uri.lastPathSegment)) }

  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    if (uri.lastPathSegment != "picture.png") throw FileNotFoundException("this one can't be read")
    val file = File(context!!.cacheDir, "picture.png")
    file.outputStream().use { Bitmap.createBitmap(40, 40, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, it) }
    return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
  }

  override fun insert(uri: Uri, values: ContentValues?): Uri? = null
  override fun update(uri: Uri, values: ContentValues?, where: String?, args: Array<String>?) = 0
  override fun delete(uri: Uri, where: String?, args: Array<String>?) = 0
}
