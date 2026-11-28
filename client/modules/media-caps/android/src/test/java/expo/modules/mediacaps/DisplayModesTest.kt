package expo.modules.mediacaps

import org.junit.Assert.assertEquals
import org.junit.Test

class DisplayModesTest {
  private val uhd60 = ModeInfo(3840, 2160, 60f)

  // The owner's RK3576 box: no fractional twins, 1080p modes next to the 4K ones.
  private val box = listOf(
    ModeInfo(3840, 2160, 24f), ModeInfo(3840, 2160, 25f), ModeInfo(3840, 2160, 30f),
    ModeInfo(3840, 2160, 50f), uhd60, ModeInfo(1920, 1080, 23.976f), ModeInfo(1920, 1080, 60f)
  )

  @Test
  fun ratesOnlyAtTheCurrentResolutionSorted() {
    assertEquals(listOf(24.0, 25.0, 30.0, 50.0, 60.0), DisplayModes.refreshRatesAt(uhd60, box.reversed()))
  }

  @Test
  fun anotherResolutionHasItsOwnRates() {
    assertEquals(listOf(23.976, 60.0), DisplayModes.refreshRatesAt(ModeInfo(1920, 1080, 60f), box))
  }

  @Test
  fun vsyncRoundingTwinsCollapseButNtscPairsStay() {
    val modes = listOf(ModeInfo(1920, 1080, 59.94006f), ModeInfo(1920, 1080, 59.94f), ModeInfo(1920, 1080, 60f), ModeInfo(1920, 1080, 60.000004f))
    assertEquals(listOf(59.94, 60.0), DisplayModes.refreshRatesAt(ModeInfo(1920, 1080, 60f), modes))
  }

  @Test
  fun snapshotRoundsFloatTails() {
    val snapshot = DisplayModes.snapshot(ModeInfo(1920, 1080, 59.94f), listOf(ModeInfo(1920, 1080, 59.94f), ModeInfo(1920, 1080, 23.976025f)))
    assertEquals(1920, snapshot["width"])
    assertEquals(1080, snapshot["height"])
    assertEquals(59.94, snapshot["refreshRate"])
    assertEquals(listOf(23.976, 59.94), snapshot["refreshRates"])
  }

  @Test
  fun unknownRatesAreDropped() {
    assertEquals(emptyList<Double>(), DisplayModes.refreshRatesAt(uhd60, listOf(ModeInfo(3840, 2160, 0f))))
  }

  @Test
  fun equalSnapshotsCompareEqualSoUnchangedModesSendNothing() {
    assertEquals(DisplayModes.snapshot(uhd60, box), DisplayModes.snapshot(uhd60, box.shuffled()))
  }
}
