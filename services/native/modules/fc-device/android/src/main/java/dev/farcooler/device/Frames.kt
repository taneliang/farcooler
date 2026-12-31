package dev.farcooler.device

import android.view.Choreographer
import kotlin.math.max
import kotlin.math.roundToInt

/// Counts the frames of one move of the chat (ov-2271), for a test build's walk, as the iPhone's Frames.swift does: by
/// Choreographer, on the thread that lays out and draws. Every call is on that thread.
object Frames : Choreographer.FrameCallback {
  private var on = false
  private var last = 0L
  private var longest = 0L
  private var frames = 0
  private var missed = 0
  private var period = 0.0

  /// `since` is when the move was asked for: what comes before its first frame is part of it.
  fun start(hz: Float, since: Long = System.nanoTime()) {
    last = since
    longest = 0
    frames = 0
    missed = 0
    period = 1e9 / (if (hz > 0) hz else 60f)
    if (!on) Choreographer.getInstance().postFrameCallback(this)
    on = true
  }

  fun stop(): Map<String, Double> {
    if (!on) return emptyMap()
    on = false
    Choreographer.getInstance().removeFrameCallback(this)
    waited(System.nanoTime() - last)
    return mapOf("frames" to frames.toDouble(), "missed" to missed.toDouble(), "longestMs" to longest / 1e6, "hz" to (1e9 / period).roundToInt().toDouble())
  }

  override fun doFrame(at: Long) {
    if (!on) return
    Choreographer.getInstance().postFrameCallback(this)
    // The first may be of a frame that began before the move did.
    if (at <= last) return
    waited(at - last)
    frames++
    last = at
  }

  private fun waited(time: Long) {
    longest = max(longest, time)
    missed += max(0, (time / period).roundToInt() - 1)
  }
}
