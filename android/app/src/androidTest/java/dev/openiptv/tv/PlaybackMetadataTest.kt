package dev.openiptv.tv

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.ColorInfo
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@OptIn(UnstableApi::class)
class PlaybackMetadataTest {
    @Test
    fun dynamicRangeFollowsEachDecodedFormatAndDoesNotInferMissingMetadata() {
        fun format(transfer: Int, staticInfo: ByteArray? = null): Format =
            Format.Builder().setSampleMimeType(MimeTypes.VIDEO_H265)
                .setColorInfo(ColorInfo.Builder().setColorTransfer(transfer)
                    .setHdrStaticInfo(staticInfo).build())
                .build()
        assertEquals("SDR", playbackDynamicRange(format(C.COLOR_TRANSFER_SDR)))
        assertEquals("PQ", playbackDynamicRange(format(C.COLOR_TRANSFER_ST2084)))
        assertEquals("HDR10", playbackDynamicRange(format(C.COLOR_TRANSFER_ST2084, ByteArray(25))))
        assertEquals("HLG", playbackDynamicRange(format(C.COLOR_TRANSFER_HLG)))
        assertEquals("SDR", playbackDynamicRange(format(C.COLOR_TRANSFER_SDR)))
        assertNull(playbackDynamicRange(Format.Builder().build()))
    }

    @Test
    fun dolbyVisionUsesItsCodecOrMimeTypeInsteadOfTheBaseLayerTransfer() {
        val color = ColorInfo.Builder().setColorTransfer(C.COLOR_TRANSFER_ST2084).build()
        assertEquals("Dolby Vision", playbackDynamicRange(
            Format.Builder().setSampleMimeType(MimeTypes.VIDEO_DOLBY_VISION)
                .setColorInfo(color).build(),
        ))
        assertEquals("Dolby Vision", playbackDynamicRange(
            Format.Builder().setCodecs("dvhe.08.06").setColorInfo(color).build(),
        ))
    }
}
