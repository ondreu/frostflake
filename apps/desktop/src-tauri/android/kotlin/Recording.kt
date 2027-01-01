package dev.frostflake.Frostflake

import android.content.Context
import android.media.AudioManager
import android.media.MediaRecorder
import android.os.Build
import android.os.SystemClock
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import kotlin.math.log10

/**
 * One recording with Android's own recorder, on the main thread. It writes
 * into [file] as it goes, in a form that plays up to wherever it was cut off.
 * [ended] is called once when it stops by itself: the microphone went to
 * another app for good, or the phone has no room left.
 */
class Recording(context: Context, val file: File, private val ended: () -> Unit) {
    @Suppress("DEPRECATION")
    private val recorder = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else MediaRecorder()
    private var counted = 0L
    private var since = 0L
    private var over = false
    private var size = -1L
    private var grown = 0L
    var paused = false
        private set

    /** Or throws, when the microphone is taken or the recorder refuses. */
    fun start() {
        try {
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            if (Build.VERSION.SDK_INT >= 29) {
                recorder.setOutputFormat(MediaRecorder.OutputFormat.OGG)
                recorder.setAudioEncoder(MediaRecorder.AudioEncoder.OPUS)
                recorder.setAudioSamplingRate(48_000)
                recorder.setAudioEncodingBitRate(48_000)
            } else {
                recorder.setOutputFormat(MediaRecorder.OutputFormat.AAC_ADTS)
                recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                recorder.setAudioSamplingRate(44_100)
                recorder.setAudioEncodingBitRate(64_000)
            }
            recorder.setAudioChannels(1)
            recorder.setOutputFile(file.path)
            recorder.setOnErrorListener { _, _, _ -> if (!over) ended() }
            recorder.prepare()
            recorder.start()
            since = SystemClock.elapsedRealtime()
        } catch (error: Exception) {
            over = true
            recorder.release()
            throw error
        }
    }

    val seconds: Long get() = (counted + if (paused || over) 0 else SystemClock.elapsedRealtime() - since) / 1000

    /** 0 to 100: the loudest since it was asked last. */
    fun level(): Int = if (paused || over) 0 else loudness(recorder.maxAmplitude)

    /** False once nothing reached the file for half a minute: not every phone says that it is full. */
    fun writes(): Boolean {
        val now = SystemClock.elapsedRealtime()
        val length = file.length()
        if (length != size) {
            size = length
            grown = now
        }
        return now - grown < 30_000
    }

    fun pause() {
        if (paused || over) return
        recorder.pause()
        counted += SystemClock.elapsedRealtime() - since
        paused = true
    }

    fun resume() {
        if (!paused || over) return
        recorder.resume()
        since = SystemClock.elapsedRealtime()
        grown = since
        paused = false
    }

    /** True when the file holds sound. */
    fun stop(): Boolean {
        if (!over) {
            over = true
            // Stopped before the first sound, Android throws: the file is empty then.
            try { recorder.stop() } catch (error: RuntimeException) { }
            recorder.release()
        }
        if (file.length() == 0L) {
            file.delete()
            return false
        }
        try { FileInputStream(file).use { it.fd.sync() } } catch (error: IOException) { }
        return true
    }

    companion object {
        val extension = if (Build.VERSION.SDK_INT >= 29) "ogg" else "aac"

        /** Whether this phone has a microphone at all, its own or one that is connected. */
        fun microphone(context: Context): Boolean =
            context.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_MICROPHONE) ||
                context.getSystemService(AudioManager::class.java).getDevices(AudioManager.GET_DEVICES_INPUTS).isNotEmpty()

        /** -60 dB of full scale is nothing, -6 dB is everything, as in the app itself. */
        private fun loudness(amplitude: Int): Int =
            if (amplitude <= 0) 0 else ((20 * log10(amplitude / 32767.0) + 60) / 54 * 100).toInt().coerceIn(0, 100)
    }
}
