package dev.frostflake.Frostflake

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * One dictation with Android's own speech recognition, on the main thread. It
 * listens sentence after sentence until [finish], [cancel] or silence.
 * Nothing is recorded here: only the words come back, to [heard] with whether
 * the sentence is final. [ended] is called once, with null when the user
 * stopped it; not after [cancel].
 */
class Dictating(
    context: Context,
    val onPhone: Boolean,
    private val heard: (String, Boolean) -> Unit,
    private val ended: (DictationEnd?) -> Unit,
) : RecognitionListener {
    private val recognizer: SpeechRecognizer =
        if (onPhone && Build.VERSION.SDK_INT >= 31) SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        else SpeechRecognizer.createSpeechRecognizer(context)
    private val request = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
    private val main = Handler(Looper.getMainLooper())
    private var any = false
    private var finishing = false
    private var over = false

    fun start() {
        recognizer.setRecognitionListener(this)
        recognizer.startListening(request)
    }

    /** Closes the microphone; the last words still come. */
    fun finish() {
        if (over || finishing) return
        finishing = true
        recognizer.stopListening()
        // A service that never answers must not hold the microphone.
        main.postDelayed({ end(null) }, LAST_WORDS)
    }

    /** Closes the microphone at once and keeps what was heard so far. */
    fun cancel() {
        if (over) return
        over = true
        close()
    }

    private fun end(how: DictationEnd?) {
        if (over) return
        over = true
        close()
        ended(how)
    }

    private fun close() {
        main.removeCallbacksAndMessages(null)
        recognizer.cancel()
        recognizer.destroy()
    }

    private fun words(results: Bundle?) = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()

    private fun take(results: Bundle?, final: Boolean) {
        val words = words(results)
        if (words.isNotBlank()) any = true
        heard(words, final)
    }

    override fun onPartialResults(results: Bundle?) {
        if (!over) take(results, false)
    }

    override fun onResults(results: Bundle?) {
        if (over) return
        take(results, true)
        // Taking the words may have closed the screen.
        if (over) return
        if (finishing) end(null) else recognizer.startListening(request)
    }

    override fun onError(error: Int) {
        if (finishing) end(null) else end(dictationEnd(error, onPhone, any))
    }

    override fun onReadyForSpeech(params: Bundle?) = Unit
    override fun onBeginningOfSpeech() = Unit
    override fun onRmsChanged(rms: Float) = Unit
    override fun onBufferReceived(buffer: ByteArray?) = Unit
    override fun onEndOfSpeech() = Unit
    override fun onEvent(type: Int, params: Bundle?) = Unit

    companion object {
        private const val LAST_WORDS = 4_000L

        fun onPhone(context: Context) = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
        fun service(context: Context) = SpeechRecognizer.isRecognitionAvailable(context)
    }
}
