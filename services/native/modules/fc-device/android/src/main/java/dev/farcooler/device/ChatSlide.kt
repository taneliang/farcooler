package dev.farcooler.device

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ObjectAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import com.facebook.react.uimanager.events.NativeGestureUtil
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.lang.ref.WeakReference
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min

/// The chat over the work, moved by Android's own views (ov-2271, src/wiring/slide.tsx): after a finger, and by itself with
/// the iPhone's spring (ChatSlide.swift). JavaScript has no part in either, so what it does meanwhile holds up no frame.
/// Moving a view this way draws nothing in it again.
///
/// Down, the chat is invisible and not taken out of the layout: it opens as it is, with nothing to lay out first. An
/// invisible view isn't drawn or read aloud.
@SuppressLint("ViewConstructor")
class ChatSlide(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  /// As the iPhone's says: `touched`, `moves`, `let` and `rests`.
  private val onSlide by EventDispatcher<Map<String, Any>>()

  /// Where JavaScript says it is. What it says of anything else moves nothing: it may not have heard yet that the chat was let go.
  var up = true
    set(value) {
      if (value != field) heard = true
      field = value
    }
  private var heard = false

  /// Animations are off: it is where it goes at once. It still follows a finger.
  var still = false

  /// A test build's: the frames of each move are counted.
  var counts = false

  /// Where it is, or is going; null before JavaScript has said.
  private var goes: Boolean? = null
  private var dragged = false
  private var spring: ObjectAnimator? = null
  private var away = false
    set(value) {
      field = value
      super.setVisibility(if (value) INVISIBLE else told)
    }

  /// What React Native says of it, which it says again each time it lays it out.
  private var told = VISIBLE

  override fun setVisibility(visibility: Int) {
    told = visibility
    super.setVisibility(if (away) INVISIBLE else visibility)
  }

  /// React Native lays out what is in it.
  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    shown = WeakReference(this)
  }

  /// JavaScript has said all it has to.
  fun settle() {
    if (dragged) return
    if (goes == null) {
      goes = up
      away = !up
      translationY = place(up)
    } else if (heard && goes != up) {
      go(up, System.nanoTime())
    }
    heard = false
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    val to = goes ?: return
    if (!dragged && spring == null) translationY = place(to)
  }

  // A finger.

  fun touched() = onSlide(mapOf("what" to "touched"))

  private var from = 0f

  fun began() {
    stop()
    from = translationY
    dragged = true
    away = false
    fast(true)
    if (counts) Frames.start(display?.refreshRate ?: 0f)
    onSlide(mapOf("what" to "moves"))
  }

  fun moved(by: Float) {
    if (dragged) translationY = min(max(0f, from + by), height.toFloat())
  }

  /// `on`, it goes on to where `way` says, or it goes back. `speed` is the finger's, in pixels a second.
  fun ended(way: Boolean, on: Boolean, speed: Float) {
    if (!dragged) return
    dragged = false
    val to = if (on) way else up
    onSlide(mapOf("what" to "let", "up" to to))
    go(to, null, speed)
  }

  // By itself.

  private fun go(to: Boolean, since: Long?, speed: Float = 0f) {
    stop()
    val start = translationY
    val end = place(to)
    goes = to
    away = false
    if (still || abs(end - start) < 1) {
      translationY = end
      return rest()
    }
    if (counts && since != null) Frames.start(display?.refreshRate ?: 0f, since)
    fast(true)
    spring = ObjectAnimator.ofFloat(this, View.TRANSLATION_Y, start, end).apply {
      duration = SPRING_MS
      setInterpolator { springAt(it * SPRING_MS / 1000f, speed / (end - start)) }
      addListener(object : AnimatorListenerAdapter() {
        private var stopped = false
        override fun onAnimationCancel(animation: Animator) {
          stopped = true
        }
        override fun onAnimationEnd(animation: Animator) {
          if (stopped) return
          spring = null
          rest()
        }
      })
      start()
    }
  }

  private fun rest() {
    val to = goes ?: return
    away = !to
    translationY = place(to) // the window may have turned meanwhile
    fast(false)
    onSlide(mapOf<String, Any>("what" to "rests", "up" to to) + if (counts) Frames.stop() else emptyMap())
  }

  private fun stop() {
    spring?.cancel()
    spring = null
  }

  /// All that the display has while it moves. Before Android 15 a view can't say, and Android itself goes faster for one that moves.
  private fun fast(on: Boolean) {
    if (Build.VERSION.SDK_INT >= 35) requestedFrameRate = if (on) REQUESTED_FRAME_RATE_CATEGORY_HIGH else REQUESTED_FRAME_RATE_CATEGORY_DEFAULT
  }

  /// How far down that is.
  private fun place(up: Boolean) = if (up) 0f else height.toFloat()

  companion object {
    /// The one in the window, for the grips: the strip is far from it in the tree.
    var shown = WeakReference<ChatSlide>(null)
    private const val SPRING_MS = 500L

    /// How far a spring of the iPhone's stiffness (380), damping (40) and mass (1) has come after `seconds`, 0 to 1, from
    /// `speed` of the way a second. Any faster than this it would pass its end, and over the top show the work under it.
    internal fun springAt(seconds: Float, speed: Float): Float {
      val slow = 15.53f
      val quick = 24.47f
      val left = (quick - min(24f, max(0f, speed))) / (quick - slow)
      return if (seconds >= SPRING_MS / 1000f) 1f else 1 - (left * exp(-slow * seconds) + (1 - left) * exp(-quick * seconds))
    }
  }
}

/// What a finger takes the chat by (ov-2271): the strip, which takes it up, and the chat's own head, down.
@SuppressLint("ViewConstructor")
class ChatGrip(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  /// It takes the chat up, or down.
  var up = false
  var on = false

  private var x = 0f
  private var y = 0f
  private var dragging = false
  private var speed: VelocityTracker? = null

  /// React Native lays out what is in it.
  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit

  /// Until it is a drag, what is pressed in it has the finger.
  override fun onInterceptTouchEvent(event: MotionEvent): Boolean = follow(event)

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    follow(event)
    return on || dragging
  }

  private fun follow(event: MotionEvent): Boolean {
    val slide = ChatSlide.shown.get() ?: return false
    // Where it is on the screen: the chat's head goes with the finger.
    val nowX = event.rawX
    val nowY = event.rawY
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        if (!on) return false
        x = nowX
        y = nowY
        dragging = false
        speed?.recycle()
        speed = VelocityTracker.obtain()
        slide.touched()
      }
      MotionEvent.ACTION_MOVE -> {
        val way = if (up) -1 else 1
        if (!dragging && on && speed != null && (nowY - y) * way > SLOP * resources.displayMetrics.density && abs(nowY - y) > 2 * abs(nowX - x)) {
          dragging = true
          parent?.requestDisallowInterceptTouchEvent(true)
          // The press that the finger began is over.
          NativeGestureUtil.notifyNativeGestureStarted(this, event)
          // From where the finger is now: the chat doesn't jump.
          y = nowY
          slide.began()
        } else if (dragging) {
          slide.moved(nowY - y)
        }
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        if (dragging) {
          track(event)
          dragging = false
          speed?.computeCurrentVelocity(1000)
          val fast = speed?.yVelocity ?: 0f
          val way = if (up) -1 else 1
          val on = event.actionMasked == MotionEvent.ACTION_UP && goesOn((nowY - y) * way / max(1, slide.height), fast * way / resources.displayMetrics.density)
          slide.ended(up, on, fast)
          NativeGestureUtil.notifyNativeGestureEnded(this, event)
          speed?.recycle()
          speed = null
          return true
        }
        speed?.recycle()
        speed = null
      }
    }
    track(event)
    return dragging
  }

  /// By where the finger is on the screen, as this moves under it.
  private fun track(event: MotionEvent) {
    val tracker = speed ?: return
    val at = MotionEvent.obtain(event)
    at.setLocation(event.rawX, event.rawY)
    tracker.addMovement(at)
    at.recycle()
  }

  companion object {
    /// How far a finger goes before it is a drag and not a tap, in dp.
    private const val SLOP = 8

    /// slide.tsx's `goesOn`, with dp a second for its points a millisecond.
    internal fun goesOn(far: Float, fast: Float) = fast > 500 || (far > 0.25f && fast > -500)
  }
}
