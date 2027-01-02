package dev.farcooler.device

import android.annotation.SuppressLint
import android.content.ContentResolver
import android.content.Context
import android.graphics.Rect
import android.net.Uri
import android.provider.OpenableColumns
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.MimeTypeMap
import android.widget.EditText
import androidx.core.view.ContentInfoCompat
import androidx.core.view.OnReceiveContentListener
import androidx.core.view.ViewCompat
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.File
import java.io.IOException
import kotlinx.coroutines.launch

/// The room round a message box's words (ov-2385). It lies under the text view, as large as the part of the field the words
/// are in, and draws nothing.
///
/// - A touch there is the text view's, at the nearest place in it. That is one line tall in a taller field, so a long press
///   just off the words brought no menu.
/// - What is pasted, from the clipboard or a keyboard, or dropped comes here first, by the system's rich content API. Each file
///   is copied and said by `onFiles`, whether or not the box takes any: the box says so in words. The rest is the text view's own.
@SuppressLint("ViewConstructor")
class WordsRoom(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onFiles by EventDispatcher<Map<String, Any>>()
  private var words: EditText? = null
  private val at = Rect()

  private val receives = OnReceiveContentListener { _, payload ->
    val parts = payload.partition { it.text == null && it.uri?.scheme == ContentResolver.SCHEME_CONTENT }
    parts.first?.let(::take)
    parts.second
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    find()
  }

  /// React Native lays this out once what is beside it is there.
  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) { find() }

  private fun find(): EditText? {
    val now = (parent as? ViewGroup)?.let(::textIn)
    if (now != null && now !== words) ViewCompat.setOnReceiveContentListener(now, arrayOf("image/*"), receives)
    words = now
    return now
  }

  private fun textIn(view: View): EditText? {
    if (view is EditText) return view
    if (view is ViewGroup) for (i in 0 until view.childCount) textIn(view.getChildAt(i))?.let { return it }
    return null
  }

  /// What is on the words is theirs before it comes here, as they are over this.
  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    val text = (if (event.actionMasked == MotionEvent.ACTION_DOWN) find() else words)?.takeIf { it.isEnabled && it.width > 0 && it.height > 0 } ?: return false
    at.set(0, 0, text.width, text.height)
    val room = parent as ViewGroup
    room.offsetDescendantRectToMyCoords(text, at)
    val there = MotionEvent.obtain(event)
    // One pixel in: a press on the very edge of an empty line counts as one on its words, of which there are none, and brings no menu.
    there.setLocation((event.x + left - at.left).coerceIn(minOf(1f, text.width - 1f), text.width - 1f), (event.y + top - at.top).coerceIn(0f, text.height - 1f))
    return try { text.dispatchTouchEvent(there) } finally { there.recycle() }
  }

  /// The right to read them lasts as long as `payload` does.
  private fun take(payload: ContentInfoCompat) {
    appContext.backgroundCoroutineScope.launch {
      val files = mutableListOf<Map<String, Any>>()
      var unreadable = 0
      for (i in 0 until payload.clip.itemCount) {
        val uri = payload.clip.getItemAt(i).uri
        val said = payload.clip.description.let { if (it.mimeTypeCount > 0) it.getMimeType(0) else "" }
        try { files += keep(uri, said) } catch (e: IOException) { unreadable++ } catch (e: RuntimeException) { unreadable++ } // another app's provider can throw any
      }
      post { onFiles(mapOf("files" to files, "unreadable" to unreadable)) }
    }
  }

  private fun keep(uri: Uri, said: String): Map<String, Any> {
    val resolver = context.contentResolver
    val type = resolver.getType(uri) ?: said
    val called = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst() && !it.isNull(0)) it.getString(0) else null }
    val name = called?.takeIf { it.isNotBlank() } ?: listOfNotNull(if (type.startsWith("image/")) "Picture" else "File", MimeTypeMap.getSingleton().getExtensionFromMimeType(type)).joinToString(".")
    val copy = File.createTempFile("pasted", null, context.cacheDir)
    try {
      (resolver.openInputStream(uri) ?: throw IOException("nothing to read")).use { from -> copy.outputStream().use { from.copyTo(it) } }
      if (copy.length() == 0L) throw IOException("empty")
      return mapOf("uri" to Uri.fromFile(copy).toString(), "name" to name, "type" to type, "size" to copy.length().toDouble())
    } catch (e: Exception) {
      copy.delete()
      throw e
    }
  }
}
