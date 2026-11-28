package expo.modules.streamyboxplayer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FrameRateVoteTest {
  @Test
  fun snapsToTheBroadcastRateItMeans() {
    assertEquals(23.976f, FrameRateVote.snap(23.976), 0f)
    assertEquals(23.976f, FrameRateVote.snap(24000.0 / 1001), 0f)
    assertEquals(24f, FrameRateVote.snap(24.0), 0f)
    assertEquals(25f, FrameRateVote.snap(25.02), 0f)
    assertEquals(29.97f, FrameRateVote.snap(29.97003), 0f)
    assertEquals(59.94f, FrameRateVote.snap(59.94006), 0f)
  }

  @Test
  fun keepsOtherRatesAndRejectsNonsense() {
    assertEquals(48f, FrameRateVote.snap(48.0), 0f)
    assertEquals(0f, FrameRateVote.snap(0.0), 0f)
    assertEquals(0f, FrameRateVote.snap(-24.0), 0f)
    assertEquals(0f, FrameRateVote.snap(Double.NaN), 0f)
    assertEquals(0f, FrameRateVote.snap(Double.POSITIVE_INFINITY), 0f)
  }

  @Test
  fun playerRateWinsOverTheServerProbe() {
    val vote = FrameRateVote()
    vote.load(24.0)
    assertEquals(24f, vote.rate, 0f)
    assertEquals("server", vote.source)
    vote.tracks(23.976)
    assertEquals(23.976f, vote.rate, 0f)
    assertEquals("player", vote.source)
  }

  @Test
  fun tracksWithoutRateKeepTheLoadsRate() {
    val vote = FrameRateVote()
    vote.load(0.0)
    vote.tracks(23.976)
    vote.tracks(0.0)
    vote.tracks(Double.NaN)
    assertEquals(23.976f, vote.rate, 0f)
  }

  @Test
  fun aNewLoadDropsThePreviousFilesRate() {
    val vote = FrameRateVote()
    vote.load(0.0)
    vote.tracks(23.976)
    vote.sent(vote.rate)
    vote.load(0.0)
    assertEquals(0f, vote.rate, 0f)
    assertEquals("none", vote.source)
    assertEquals(0f, vote.pending()?.rate)
  }

  @Test
  fun sendsOnlyWhatTheSurfaceDoesNotHaveYet() {
    val vote = FrameRateVote()
    assertNull(vote.pending())
    vote.load(23.976)
    assertEquals(23.976f, vote.pending()?.rate)
    vote.sent(23.976f)
    assertNull(vote.pending())
    vote.tracks(23.976)
    assertNull(vote.pending())
    vote.forget()
    assertEquals(23.976f, vote.pending()?.rate)
  }

  @Test
  fun theEndClearsTheVote() {
    val vote = FrameRateVote()
    vote.load(25.0)
    vote.sent(25f)
    vote.end()
    assertEquals(0f, vote.pending()?.rate)
    vote.sent(0f)
    assertNull(vote.pending())
  }

  @Test
  fun aFreshSurfaceWithoutRateNeedsNothing() {
    val vote = FrameRateVote()
    vote.load(0.0)
    vote.forget()
    assertNull(vote.pending())
  }

  @Test
  fun aBoxWithoutFractionalModesGetsTheIntegerTwin() {
    assertEquals(24f, vote(23.976f, BOX), 0f)
    assertEquals(30f, vote(29.97f, BOX), 0f)
    assertEquals(60f, vote(59.94f, BOX), 0f)
    assertEquals(25f, vote(25f, BOX), 0f)
    assertEquals(24f, vote(24f, BOX), 0f)
    assertEquals(50f, vote(50f, BOX), 0f)
    assertEquals(48f, vote(47.952f, floatArrayOf(48f, 60f)), 0f)
  }

  @Test
  fun fractionalModesKeepTheExactRate() {
    val all = floatArrayOf(23.976f, 24f, 25f, 29.97f, 30f, 50f, 59.94f, 60f)
    for (rate in all) assertEquals(rate, vote(rate, all), 0f)
    assertEquals(23.976f, vote(23.976f, floatArrayOf(47.952f, 60f)), 0f)
  }

  @Test
  fun readsTheDisplaysOwnRefreshRates() {
    // Display.Mode rates come from vsync periods in ns, never the round table values.
    val box = floatArrayOf(1e9f / 41_666_667f, 1e9f / 40_000_000f, 1e9f / 33_333_333f, 1e9f / 20_000_000f, 1e9f / 16_666_667f)
    assertEquals(24f, vote(23.976f, box), 0f)
    assertEquals(25f, vote(25f, box), 0f)
    assertEquals(23.976f, vote(23.976f, floatArrayOf(1e9f / 41_708_333f, 1e9f / 16_666_667f)), 0f)
  }

  @Test
  fun keepsTheExactRateWhenNoModeIsBetter() {
    assertEquals(23.976f, vote(23.976f, floatArrayOf(60f)), 0f)
    assertEquals(25f, vote(25f, floatArrayOf(60f)), 0f)
    assertEquals(48f, vote(48f, BOX), 0f)
    assertEquals(23.976f, vote(23.976f, FloatArray(0)), 0f)
    assertEquals(25f, vote(25f, FloatArray(0)), 0f)
  }

  @Test
  fun aTwinThatOnlyDividesAHigherModeStillWins() {
    // SF lands on the same mode either way; 24 scores it as an exact multiple, 23.976 only as a fractional pair.
    assertEquals(24f, vote(23.976f, floatArrayOf(120f)), 0f)
    assertEquals(24f, vote(23.976f, floatArrayOf(60f, 120f)), 0f)
    assertEquals(30f, vote(29.97f, floatArrayOf(60f)), 0f)
    assertEquals(60f, vote(59.94f, floatArrayOf(60f)), 0f)
  }

  @Test
  fun matchesSurfaceFlingersExactMultipleRule() {
    assertTrue(FrameRateVote.isMultiple(24f, 24f))
    assertTrue(FrameRateVote.isMultiple(120f, 24f))
    assertTrue(FrameRateVote.isMultiple(60f, 30f))
    assertFalse(FrameRateVote.isMultiple(24f, 23.976f))
    assertFalse(FrameRateVote.isMultiple(120f, 23.976f))
    assertFalse(FrameRateVote.isMultiple(60f, 24f))
    assertFalse(FrameRateVote.isMultiple(30f, 60f))
    assertFalse(FrameRateVote.isMultiple(60f, 0f))
  }

  @Test
  fun findsTheIntegerTwinOfNtscRatesOnly() {
    assertEquals(24f, FrameRateVote.ntscTwin(23.976f))
    assertEquals(30f, FrameRateVote.ntscTwin(29.97f))
    assertEquals(60f, FrameRateVote.ntscTwin(59.94f))
    assertEquals(24f, FrameRateVote.ntscTwin(24000f / 1001))
    assertEquals(120f, FrameRateVote.ntscTwin(119.88f))
    assertNull(FrameRateVote.ntscTwin(24f))
    assertNull(FrameRateVote.ntscTwin(25f))
    assertNull(FrameRateVote.ntscTwin(23.97f))
    assertNull(FrameRateVote.ntscTwin(0f))
  }

  @Test
  fun logsWhatWasVotedAndWhy() {
    assertEquals("24.0 for 23.976 content (no 23.976 mode; 24 Hz available)", FrameRateVote.choose(23.976f, BOX).toString())
    assertEquals("25.0 for 25.0 content (25 Hz available)", FrameRateVote.choose(25f, BOX).toString())
    assertEquals("23.976 for 23.976 content (no 23.976 or 24 mode)", FrameRateVote.choose(23.976f, floatArrayOf(60f)).toString())
    assertEquals("48.0 for 48.0 content (no 48 mode)", FrameRateVote.choose(48f, BOX).toString())
    assertEquals("23.976 for 23.976 content (display modes unknown)", FrameRateVote.choose(23.976f, FloatArray(0)).toString())
    assertEquals("cleared", FrameRateVote.choose(0f, BOX).toString())
  }

  @Test
  fun sendsTheModeAwareRateOnceAndAgainWhenTheModesChange() {
    val vote = FrameRateVote()
    vote.load(0.0)
    vote.tracks(24000.0 / 1001)
    assertEquals(24f, vote.pending(BOX)?.rate)
    vote.sent(24f)
    assertNull(vote.pending(BOX))
    vote.tracks(23.976)
    assertNull(vote.pending(BOX))
    assertEquals(23.976f, vote.pending(floatArrayOf(60f))?.rate)
    vote.forget()
    assertEquals(24f, vote.pending(BOX)?.rate)
  }

  @Test
  fun theEndClearsAModeAwareVote() {
    val vote = FrameRateVote()
    vote.load(23.976)
    vote.sent(vote.pending(BOX)!!.rate)
    vote.end()
    assertEquals(0f, vote.pending(BOX)?.rate)
  }

  private fun vote(rate: Float, refreshRates: FloatArray): Float = FrameRateVote.choose(rate, refreshRates).rate

  private companion object {
    /** The RK3576 box at 3840x2160: no 23.976 / 29.97 / 59.94 modes. */
    val BOX = floatArrayOf(24f, 25f, 30f, 50f, 60f)
  }

  @Test
  fun reasonCodesNameTheChoiceForTheInfoPanel() {
    val box = floatArrayOf(24f, 25f, 30f, 50f, 60f)
    assertEquals("twin", FrameRateVote.choose(23.976f, box).code)
    assertEquals("multiple", FrameRateVote.choose(25f, box).code)
    assertEquals("noMode", FrameRateVote.choose(23.976f, floatArrayOf(50f)).code)
    assertEquals("noMode", FrameRateVote.choose(48f, floatArrayOf(60f)).code)
    assertEquals("unknown", FrameRateVote.choose(23.976f, FloatArray(0)).code)
    assertEquals("none", FrameRateVote.choose(0f, box).code)
  }

  @Test
  fun reportsWhatTheSurfaceWasTold() {
    val vote = FrameRateVote()
    vote.load(23.976)
    val choice = vote.pending(floatArrayOf(24f, 60f))!!
    val report = vote.report(choice)
    assertEquals("frameRateVote", report["type"])
    assertEquals(24.0, report["rate"] as Double, 0.0)
    assertEquals(23.976, report["content"] as Double, 0.0001)
    assertEquals("twin", report["reason"])
    assertEquals("server", report["source"])
    vote.sent(choice.rate)
    vote.end()
    val cleared = vote.report(vote.pending(floatArrayOf(24f, 60f))!!)
    assertEquals(0.0, cleared["rate"] as Double, 0.0)
    assertEquals("none", cleared["reason"])
  }
}
