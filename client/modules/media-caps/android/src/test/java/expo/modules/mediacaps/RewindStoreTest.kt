package expo.modules.mediacaps

import expo.modules.video.rewind.RewindMemory
import expo.modules.video.rewind.RewindStore
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val CHUNK = 16

class RewindStoreTest {
  private class HeapMemory(size: Int) : RewindMemory {
    val bytes = ByteArray(size)
    var closed = false
    override fun write(source: ByteArray, sourceOffset: Int, offset: Int, length: Int) {
      source.copyInto(bytes, offset, sourceOffset, sourceOffset + length)
    }
    override fun read(offset: Int, target: ByteArray, targetOffset: Int, length: Int) {
      bytes.copyInto(target, targetOffset, offset, offset + length)
    }
    override fun close() { closed = true }
  }

  private val memory = HeapMemory(4 * CHUNK)
  private val store = RewindStore(memory, 4 * CHUNK, CHUNK)
  private fun media(from: Int, count: Int) = ByteArray(count) { (from + it).toByte() }

  private fun readAll(key: String, position: Long, count: Int): ByteArray {
    val target = ByteArray(count)
    var done = 0
    while (done < count) {
      val read = store.read(key, position + done, target, done, count - done)
      if (read == 0) return target.copyOf(done)
      done += read
    }
    return target
  }

  @Test
  fun `reads back what was written across chunk borders`() {
    store.write("a", 5, media(5, 40), 0, 40)
    assertArrayEquals(media(5, 40), readAll("a", 5, 60))
    assertArrayEquals(media(20, 25), readAll("a", 20, 25))
    assertFalse(store.has("a", 4))
    assertFalse(store.has("a", 45))
    assertFalse(store.has("b", 5))
  }

  @Test
  fun `small appends grow one chunk`() {
    for (at in 0 until 16) store.write("a", at.toLong(), media(at, 1), 0, 1)
    assertArrayEquals(media(0, 16), readAll("a", 0, 16))
  }

  @Test
  fun `a gap inside a chunk keeps only the newer part`() {
    store.write("a", 0, media(0, 4), 0, 4)
    store.write("a", 10, media(10, 4), 0, 4)
    assertFalse(store.has("a", 0))
    assertFalse(store.has("a", 6))
    assertArrayEquals(media(10, 4), readAll("a", 10, 4))
  }

  @Test
  fun `the least recently used chunk goes first`() {
    store.write("a", 0, media(0, 64), 0, 64)
    readAll("a", 0, 16)
    store.write("a", 64, media(64, 16), 0, 16)
    assertTrue(store.has("a", 0))
    assertFalse(store.has("a", 16))
    assertArrayEquals(media(64, 16), readAll("a", 64, 16))
  }

  @Test
  fun `closed it holds nothing and takes nothing`() {
    store.write("a", 0, media(0, 8), 0, 8)
    store.setLength("a", 100)
    store.close()
    store.write("a", 0, media(0, 8), 0, 8)
    assertTrue(memory.closed)
    assertFalse(store.has("a", 0))
    assertEquals(0, store.read("a", 0, ByteArray(8), 0, 8))
    assertEquals(null, store.length("a"))
  }

  @Test
  fun `the rest counts as held only without a gap up to the known end`() {
    store.write("a", 0, media(0, 40), 0, 40)
    assertFalse(store.hasRest("a", 0))
    store.setLength("a", 45)
    assertFalse(store.hasRest("a", 0))
    store.write("a", 40, media(40, 5), 0, 5)
    assertTrue(store.hasRest("a", 0))
    assertTrue(store.hasRest("a", 44))
    assertFalse(store.hasRest("a", 45))
  }

  @Test
  fun `a dropped copy leaves nothing behind and frees its room for others`() {
    store.write("a", 0, media(0, 32), 0, 32)
    store.write("b", 0, media(90, 32), 0, 32)
    store.setLength("a", 32)
    store.drop("a")
    assertFalse(store.has("a", 0))
    assertFalse(store.hasRest("a", 0))
    store.write("a", 0, media(50, 16), 0, 16)
    store.write("c", 0, media(70, 16), 0, 16)
    assertArrayEquals(media(50, 16), readAll("a", 0, 32))
    assertArrayEquals(media(70, 16), readAll("c", 0, 16))
    assertArrayEquals(media(90, 32), readAll("b", 0, 32))
  }
}
