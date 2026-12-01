package dev.openiptv.tv

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi

@OptIn(UnstableApi::class)
internal fun playbackDynamicRange(format: Format): String? {
    val dolbyVision = format.sampleMimeType == MimeTypes.VIDEO_DOLBY_VISION ||
        format.codecs.orEmpty().split(',').any { codec ->
            val name = codec.trim().substringBefore('.').lowercase()
            name in setOf("dvh1", "dvhe", "dva1", "dav1")
        }
    if (dolbyVision) return "Dolby Vision"
    return when (format.colorInfo?.colorTransfer) {
        C.COLOR_TRANSFER_HLG -> "HLG"
        C.COLOR_TRANSFER_ST2084 ->
            if (format.colorInfo?.hdrStaticInfo != null) "HDR10" else "PQ"
        C.COLOR_TRANSFER_SDR -> "SDR"
        else -> null
    }
}
