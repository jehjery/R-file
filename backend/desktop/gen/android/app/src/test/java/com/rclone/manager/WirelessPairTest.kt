package com.rclone.manager

import org.junit.Assert.*
import org.junit.Test
import org.junit.Rule
import org.junit.rules.TemporaryFolder
import java.io.File

class WirelessPairTest {
  @Test fun localControlDoesNotDependOnAccessibilityBeingBound() {
    assertTrue(useWindowTouch(true, true, false))
    assertFalse(useWindowTouch(false, true, false))
    assertFalse(useWindowTouch(true, false, false))
    assertFalse(useWindowTouch(true, true, true))
  }

  @Test fun mapsGesturesToSourcePixelsBeforeVideoDownscaling() {
    assertEquals(0f, touchPixel(0.0, 1280), 0f)
    assertEquals(2771f, touchPixel(1.0, 2772), 0f)
    assertEquals(639.5f, touchPixel(0.5, 1280), 0f)
    assertEquals(0f, touchPixel(1.0, 1), 0f)
  }

  @Test fun touchCoordinatesMustStayInsideDisplay() {
    assertTrue(validTouch(0.0, 1.0, 0.5, 0.2))
    assertFalse(validTouch(Double.NaN, 0.0, 0.0, 1.0))
    assertFalse(validTouch(0.0, -0.1, 0.0, 1.0))
    assertFalse(validTouch(0.0, 0.0, 1.1, 0.0))
    assertFalse(validTouch(0.0, 0.0, 0.0, Double.POSITIVE_INFINITY))
  }

  @get:Rule val data = TemporaryFolder()
  private val valid = "RFILE1|192.168.10.101|32000|" + "a".repeat(64) + "|" + "b".repeat(32)

  @Test fun acceptsOnlyCompleteLocalOffers() {
    val pair = WirelessPair.parse(valid)
    assertEquals(32000, pair.port)
    assertEquals("192.168.10.101", pair.address.hostAddress)
    for (host in listOf("", "host", "127.0.0.1", "fe80::1", "192.168.300.1", "8.8.8.8", "10.00.0.4"))
      assertThrows(IllegalArgumentException::class.java) {
        WirelessPair.parse(valid.replace("192.168.10.101",host))
      }
    for (text in listOf("", valid+"|", valid.dropLast(1), valid.replace("32000","80"),
        valid.replace("32000","70000"),valid.replace("a","g")))
      assertThrows(IllegalArgumentException::class.java) { WirelessPair.parse(text) }
  }

  @Test fun usbInvitesRequireLoopbackAndCannotBeScanned() {
    val local = valid.replace("192.168.10.101","127.0.0.1")
    assertTrue(WirelessPair.parse(local,true).address.isLoopbackAddress)
    assertThrows(IllegalArgumentException::class.java) { WirelessPair.parse(local) }
    assertThrows(IllegalArgumentException::class.java) { WirelessPair.parse(valid,true) }
    assertThrows(IllegalArgumentException::class.java) { WirelessPair.parse(local.replace("127.0.0.1","127.0.0.2"),true) }
  }

  @Test fun scalesFramesWithinBudgetAndPreservesOrientation() {
    assertEquals(480 to 960,captureSize(480,960))
    assertEquals(472 to 1024,captureSize(1280,2772))
    assertEquals(1024 to 472,captureSize(2772,1280))
    assertThrows(IllegalArgumentException::class.java) { captureSize(0,1200) }
  }

  @Test fun separateDisplayConsentRequiresFreshRequest() {
    val gate = ScreenRequest()
    assertFalse(gate.prompt())
    assertFalse(gate.request(-1))
    assertTrue(gate.request(1))
    assertTrue(gate.prompt())
    assertFalse(gate.prompt())
    assertFalse(gate.request(2))
    gate.clear()
    assertFalse(gate.current(1))
    assertFalse(gate.current(0))
    assertFalse(gate.request(1))
    assertTrue(gate.request(2))
    assertFalse(gate.current(1))
    assertTrue(gate.current(2))
    assertTrue(gate.prompt())
  }

  @Test fun confinesFilesToChosenTree() {
    val base = data.newFolder().canonicalFile
    assertEquals(File(base,"Tân/a.txt"),confinedFile(base,"Tân/a.txt"))
    for (name in listOf("", "..", "../data", "foo//bar", "dir/../file", "a/.private", "a\\b", "/root", "a\u0000b"))
      assertThrows(IllegalArgumentException::class.java) { confinedFile(base,name) }
  }
}
