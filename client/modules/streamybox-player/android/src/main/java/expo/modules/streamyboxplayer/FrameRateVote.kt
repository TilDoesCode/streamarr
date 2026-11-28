package expo.modules.streamyboxplayer

import java.util.Locale
import kotlin.math.abs
import kotlin.math.round

/** The video layer's frame-rate vote: the player's container rate, else the server's probe, snapped; pure for JVM tests. */
class FrameRateVote {
  private var playerRate = 0f
  private var serverRate = 0f
  /** What the current surface was last told; 0 = nothing (a fresh surface has no vote). */
  private var told = 0f

  /** The content rate to vote for now; 0 = no preference. */
  val rate: Float get() = if (playerRate > 0f) playerRate else serverRate

  /** Where [rate] comes from, for the log. */
  val source: String get() = when {
    playerRate > 0f -> "player"
    serverRate > 0f -> "server"
    else -> "none"
  }

  /** A new source: only its own rates count, the previous file's must not stay on the layer. */
  fun load(serverFrameRate: Double) {
    playerRate = 0f
    serverRate = snap(serverFrameRate)
  }

  /** A `tracks` event; one without a frame rate keeps what this load already knows. */
  fun tracks(frameRate: Double) {
    snap(frameRate).takeIf { it > 0f }?.let { playerRate = it }
  }

  /** Playback is over (stop, end, fatal error): no preference until the next load. */
  fun end() {
    playerRate = 0f
    serverRate = 0f
  }

  /** A new or resized surface, or the display changed: the next [pending] sends the rate again. */
  fun forget() {
    told = 0f
  }

  /** The vote the surface still has to be told on a display offering [refreshRates] (0 clears it), or null when it has it. */
  fun pending(refreshRates: FloatArray = NO_MODES): Choice? = choose(rate, refreshRates).takeIf { it.rate != told }

  fun sent(rate: Float) {
    told = rate
  }

  /** The `frameRateVote` event Streamarr's Info panel reads: what the surface was told, for which content, why. */
  fun report(choice: Choice): Map<String, Any> = mapOf(
    "type" to "frameRateVote",
    "rate" to choice.rate.toDouble(),
    "content" to choice.content.toDouble(),
    "reason" to choice.code,
    "source" to source
  )

  /** The rate to send for [content] (0 = clear the vote), why for the log, and [code] for the Info panel. */
  data class Choice(val rate: Float, val content: Float, val why: String, val code: String) {
    override fun toString(): String = if (rate > 0f) "$rate for $content content ($why)" else "cleared"
  }

  companion object {
    /** Same table and 1 % window as Streamarr's expo-video patch; never rounds 23.976 to 24. */
    private val RATES = floatArrayOf(23.976f, 24f, 25f, 29.97f, 30f, 50f, 59.94f, 60f)
    private val NO_MODES = FloatArray(0)

    fun snap(rate: Double): Float {
      if (!rate.isFinite() || rate <= 0.0) return 0f
      val value = rate.toFloat()
      return RATES.minBy { abs(it - value) }.takeIf { abs(it - value) < it * 0.01f } ?: value
    }

    /** SurfaceFlinger's exact-multiple test (RefreshRateSelector::getFrameRateDivisor): refresh = n × rate, n ≥ 1. */
    fun isMultiple(refresh: Float, rate: Float): Boolean =
      rate > 0f && (refresh / rate).let { round(it) >= 1f && abs(it - round(it)) <= 0.0009f }

    /** The integer rate an NTSC rate is 1000/1001 of (23.976 → 24), or null for any other rate. */
    fun ntscTwin(rate: Float): Float? =
      round(rate * 1.001f).takeIf { it >= 1f && abs(rate * 1.001f - it) <= it * 0.0001f }

    /** [content] if a mode is a multiple of it, else an NTSC rate's integer twin if a mode is a multiple of that, else [content]. */
    fun choose(content: Float, refreshRates: FloatArray): Choice {
      if (content <= 0f) return Choice(0f, 0f, "no rate", "none")
      if (refreshRates.isEmpty()) return Choice(content, content, "display modes unknown", "unknown")
      refreshRates.filter { isMultiple(it, content) }.minOrNull()?.let { return Choice(content, content, "${hz(it)} Hz available", "multiple") }
      val twin = ntscTwin(content) ?: return Choice(content, content, "no ${hz(content)} mode", "noMode")
      refreshRates.filter { isMultiple(it, twin) }.minOrNull()?.let {
        return Choice(twin, content, "no ${hz(content)} mode; ${hz(it)} Hz available", "twin")
      }
      return Choice(content, content, "no ${hz(content)} or ${hz(twin)} mode", "noMode")
    }

    private fun hz(rate: Float): String = String.format(Locale.ROOT, "%.3f", rate).trimEnd('0').trimEnd('.')
  }
}
