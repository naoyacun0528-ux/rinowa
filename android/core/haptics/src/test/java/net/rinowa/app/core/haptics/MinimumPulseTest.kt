package net.rinowa.app.core.haptics

import org.junit.Assert.assertEquals
import org.junit.Test

class MinimumPulseTest {
    @Test
    fun aShortSinglePulseIsStretchedToTheMinimum() {
        val shape = WaveformSpec(timings = listOf(8), amplitudes = listOf(40))
        assertEquals(listOf(30L), shape.withMinimumPulse(30).timings)
    }

    @Test
    fun aLongEnoughPulseIsLeftAlone() {
        val shape = WaveformSpec(timings = listOf(35), amplitudes = listOf(200))
        assertEquals(shape, shape.withMinimumPulse(30))
    }

    @Test
    fun consecutiveOnSegmentsCountAsOnePulse() {
        // 8ms と 16ms は続けて振るので、足して24ms。あと6ms だけ最後の区間を延ばす。
        val shape = WaveformSpec(timings = listOf(8, 16), amplitudes = listOf(100, 200))
        assertEquals(listOf(8L, 22L), shape.withMinimumPulse(30).timings)
    }

    @Test
    fun gapsAndEachPulseAreHandledSeparately() {
        val shape = WaveformSpec(timings = listOf(12, 60, 14), amplitudes = listOf(110, 0, 190))
        assertEquals(listOf(30L, 60L, 30L), shape.withMinimumPulse(30).timings)
    }

    @Test
    fun everyTokenWithoutAnOnOffShapeIsFeltOnAWeakMotor() {
        // 振幅制御が無い端末で鳴らす形が、どの触覚でも最短を満たすこと。
        for (token in HapticToken.entries) {
            val spec = HapticTokens[token]
            if (spec.onOff != null) continue
            val shape = spec.waveform.withMinimumPulse(MIN_ON_OFF_PULSE_MS)
            var run = 0L
            shape.timings.forEachIndexed { index, ms ->
                if (shape.amplitudes[index] > 0) run += ms
                else {
                    if (run > 0) assertEquals("$token", true, run >= MIN_ON_OFF_PULSE_MS)
                    run = 0
                }
            }
            if (run > 0) assertEquals("$token", true, run >= MIN_ON_OFF_PULSE_MS)
        }
    }
}
