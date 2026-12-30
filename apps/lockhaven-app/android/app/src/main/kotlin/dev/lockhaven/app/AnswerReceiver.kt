package dev.lockhaven.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import kotlin.concurrent.thread

/** Sends the answer from a notification's button, with the app's sign-in. */
class AnswerReceiver : BroadcastReceiver() {
    override fun onReceive(
        context: Context,
        intent: Intent,
    ) {
        val id = intent.getStringExtra("id") ?: return
        val yes = intent.getStringExtra("decision") == "approved"
        val notes = RequestNotes(context)
        val pending = goAsync()
        thread {
            try {
                val problem = send(context, intent, id)
                when {
                    problem != null -> notes.result(id, "Not answered", problem, brief = false)
                    yes -> notes.result(id, "Approved", "", brief = true)
                    else -> notes.result(id, "Declined", "", brief = true)
                }
            } finally {
                pending.finish()
            }
        }
    }

    /** Returns why it didn't work, or null. */
    private fun send(
        context: Context,
        intent: Intent,
        id: String,
    ): String? {
        val signIn = "Open the app and sign in to answer this."
        try {
            val login = JSONObject(Secrets(context).get("login") ?: return signIn)
            val hub = login.getString("hub")
            // Dart leaves the zone out when it is the phone's own.
            val until = login.getString("expiresAt")
            if (hub != intent.getStringExtra("hub")) return signIn
            if (until.endsWith("Z") && Instant.parse(until).isBefore(Instant.now())) return signIn
            val what = if (intent.getStringExtra("type") == "session") "sessionApprovals" else "accessRequests"
            val connection = URL("$hub/api/trpc/$what.decide").openConnection() as HttpURLConnection
            try {
                // Android gives a receiver about ten seconds.
                connection.connectTimeout = 4000
                connection.readTimeout = 5000
                connection.doOutput = true
                connection.setRequestProperty("Authorization", "Bearer ${login.getString("token")}")
                connection.setRequestProperty("Content-Type", "application/json")
                val body = JSONObject().put("id", id).put("decision", intent.getStringExtra("decision"))
                connection.outputStream.use { it.write(body.toString().toByteArray()) }
                val status = connection.responseCode
                if (status == 401) return signIn
                if (status < 400) return null
                val answer = connection.errorStream?.bufferedReader()?.use { it.readText() }.orEmpty()
                return JSONObject(answer).getJSONObject("error").getString("message")
            } finally {
                connection.disconnect()
            }
        } catch (_: IOException) {
            return "The Console did not answer. Open the app to see whether it still waits."
        } catch (_: Exception) {
            return "Open the app to answer this."
        }
    }
}
