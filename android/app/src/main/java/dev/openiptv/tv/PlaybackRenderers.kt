package dev.openiptv.tv

import android.content.Context
import android.os.Build
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory

@OptIn(UnstableApi::class)
internal fun playbackRenderers(context: Context): DefaultRenderersFactory =
    DefaultRenderersFactory(context)
        .setEnableDecoderFallback(true)
        .setExtensionRendererMode(
            // The bundled FFmpeg JNI library must never load on API 23 to 25.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON
            } else {
                DefaultRenderersFactory.EXTENSION_RENDERER_MODE_OFF
            },
        )
