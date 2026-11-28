package expo.modules.mediacaps

import kotlin.math.abs

/** One display mode as the OS reports it (physical pixels, Hz); pure so the JVM tests need no Display. */
data class ModeInfo(val width: Int, val height: Int, val refreshRate: Float)

/** The app display's current mode and the refresh rates it offers at that resolution, for the player's Info panel. */
object DisplayModes {
  /** Rates closer than this are one rate reported twice (vsync-period rounding of the same mode). */
  private const val SAME_RATE_HZ = 0.005f

  fun refreshRatesAt(current: ModeInfo, modes: List<ModeInfo>): List<Double> =
    modes
      .filter { it.width == current.width && it.height == current.height && it.refreshRate > 0f }
      .map { it.refreshRate }
      .sorted()
      .fold(mutableListOf<Float>()) { kept, rate ->
        if (kept.isEmpty() || abs(kept.last() - rate) > SAME_RATE_HZ) kept.add(rate)
        kept
      }
      .map { round3(it) }

  fun snapshot(current: ModeInfo, modes: List<ModeInfo>): Map<String, Any> = mapOf(
    "width" to current.width,
    "height" to current.height,
    "refreshRate" to round3(current.refreshRate),
    "refreshRates" to refreshRatesAt(current, modes)
  )

  // Float → Double without the binary tail (59.94f reads 59.939998626708984 as a Double).
  private fun round3(rate: Float): Double = Math.round(rate.toDouble() * 1000.0) / 1000.0
}
