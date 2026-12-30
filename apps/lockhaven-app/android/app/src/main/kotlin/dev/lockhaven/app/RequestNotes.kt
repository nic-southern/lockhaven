package dev.lockhaven.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import org.json.JSONObject
import java.time.Instant

/** The notifications about requests, as both processes of the app use them. */
class RequestNotes(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)

    init {
        manager.createNotificationChannel(
            NotificationChannel(ASKED, "Approval requests", NotificationManager.IMPORTANCE_HIGH),
        )
        manager.createNotificationChannel(
            NotificationChannel(WAITING, "Waiting for requests", NotificationManager.IMPORTANCE_MIN),
        )
    }

    /** What Android wants to see while the app stays connected. */
    fun waiting(): Notification =
        builder(WAITING, "Waiting for approval requests", "")
            .setOngoing(true)
            .build()

    /** [signedIn] says whether the app can approve without opening. */
    fun show(
        request: JSONObject,
        hub: String,
        signedIn: Boolean,
    ) {
        val id = request.getString("id")
        val left = Instant.parse(request.getString("expiresAt")).toEpochMilli() - System.currentTimeMillis()
        if (left <= 0) return
        val reason = if (request.isNull("reason")) "" else request.getString("reason")
        val text = listOf(request.getString("detail"), reason).filter { it.isNotEmpty() }.joinToString("\n")
        val note =
            builder(ASKED, request.getString("title"), text)
                .setStyle(Notification.BigTextStyle().bigText(text))
                .setCategory(Notification.CATEGORY_CALL)
                .setTimeoutAfter(left)
                // For phones that hide private notifications while locked.
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setPublicVersion(builder(ASKED, "Something needs your approval", "").build())
        if (signedIn) {
            note.addAction(answer(id, request.getString("type"), hub, yes = false))
            // Older versions can't make Android ask for the screen lock first.
            if (Build.VERSION.SDK_INT >= 31) {
                note.addAction(answer(id, request.getString("type"), hub, yes = true))
            }
        }
        manager.notify(id, REQUEST, note.build())
    }

    fun gone(id: String) = manager.cancel(id, REQUEST)

    /** Requests that are on screen, also from before a restart. */
    fun shown(): Set<String> =
        manager.activeNotifications.filter { it.id == REQUEST }.mapNotNull { it.tag }.toSet()

    /** Says how an answer went. */
    fun result(
        id: String,
        title: String,
        text: String,
        brief: Boolean,
    ) {
        gone(id)
        val note = builder(ASKED, title, text)
        if (brief) note.setTimeoutAfter(8000)
        manager.notify(id, RESULT, note.build())
    }

    fun ended() {
        val note = builder(ASKED, "Approval notifications stopped", "Open the app and sign in to get them again.")
        manager.notify(ENDED, note.build())
    }

    private fun builder(
        channel: String,
        title: String,
        text: String,
    ): Notification.Builder =
        Notification
            .Builder(context, channel)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(text)
            .setAutoCancel(true)
            .setContentIntent(
                PendingIntent.getActivity(
                    context,
                    1,
                    Intent(context, MainActivity::class.java).setAction(OPEN).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    PendingIntent.FLAG_IMMUTABLE,
                ),
            )

    private fun answer(
        id: String,
        type: String,
        hub: String,
        yes: Boolean,
    ): Notification.Action {
        val word = if (yes) "approved" else "denied"
        val intent =
            Intent(context, AnswerReceiver::class.java)
                // Makes each button's intent a different one.
                .setData(Uri.parse("request:$id/$word"))
                .putExtra("id", id)
                .putExtra("type", type)
                .putExtra("hub", hub)
                .putExtra("decision", word)
        val pending =
            PendingIntent.getBroadcast(
                context,
                0,
                intent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        val action = Notification.Action.Builder(null, if (yes) "Approve" else "Decline", pending)
        if (yes && Build.VERSION.SDK_INT >= 31) action.setAuthenticationRequired(true)
        return action.build()
    }

    companion object {
        const val OPEN = "dev.lockhaven.app.REQUESTS"
        const val WAITING_ID = 3
        private const val REQUEST = 4
        private const val RESULT = 5
        private const val ENDED = 6
        private const val ASKED = "requests"
        private const val WAITING = "waiting"
    }
}
