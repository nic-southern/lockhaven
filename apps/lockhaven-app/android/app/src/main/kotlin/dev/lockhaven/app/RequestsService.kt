package dev.lockhaven.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Keeps one connection to the Console open and shows what needs the person's
 * approval. It takes the place of a push service, so the phone needs neither
 * Google's nor another app. Its token can only read what is waiting.
 */
class RequestsService : Service() {
    private lateinit var notes: RequestNotes
    private lateinit var secrets: Secrets
    private lateinit var wakeLock: PowerManager.WakeLock
    private val lock = Object()

    // Guarded by lock.
    private var listener: Thread? = null
    private var connection: HttpURLConnection? = null
    private var failures = 0
    private var kicked = false

    @Volatile private var heardAt = 0L

    /** Shown since the start, so that one swiped away doesn't come back. */
    private val told = mutableSetOf<String>()

    private val network =
        object : ConnectivityManager.NetworkCallback() {
            // A connection doesn't survive the change to another network.
            override fun onAvailable(network: Network) = kick()
        }

    override fun onBind(intent: Intent?) = null

    override fun onCreate() {
        super.onCreate()
        notes = RequestNotes(this)
        secrets = Secrets(this, "requests")
        wakeLock =
            getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "keyonloan:requests")
                .apply { setReferenceCounted(false) }
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(network)
    }

    override fun onStartCommand(
        intent: Intent?,
        flags: Int,
        startId: Int,
    ): Int {
        val note = notes.waiting()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(RequestNotes.WAITING_ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(RequestNotes.WAITING_ID, note)
        }
        when (intent?.action) {
            STOP -> {
                secrets.delete(SAVED)
                notes.shown().forEach(notes::gone)
                // With the number, so that a start right after this one counts.
                stopSelf(startId)
                return START_NOT_STICKY
            }
            START -> {
                val before = secrets.get(SAVED)
                val next = intent.getStringExtra(SAVED)!!
                secrets.set(SAVED, next)
                if (before != next) kick()
            }
        }
        if (secrets.get(SAVED) == null) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        // A sleeping phone doesn't run timers, so an alarm notices when the
        // connection went quiet.
        if (SystemClock.elapsedRealtime() - heardAt > QUIET_MS && intent?.action == CHECK) kick()
        getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(
            AlarmManager.ELAPSED_REALTIME_WAKEUP,
            SystemClock.elapsedRealtime() + CHECK_MS,
            check(),
        )
        synchronized(lock) {
            if (listener == null) listener = thread(name = "requests") { listen() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        getSystemService(AlarmManager::class.java).cancel(check())
        getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(network)
        val old =
            synchronized(lock) {
                listener = null
                lock.notifyAll()
                connection
            }
        // Closing it can wait for the network, which this thread may not.
        thread { old?.disconnect() }
        super.onDestroy()
    }

    private fun check(): PendingIntent =
        PendingIntent.getService(
            this,
            0,
            Intent(this, RequestsService::class.java).setAction(CHECK),
            PendingIntent.FLAG_IMMUTABLE,
        )

    /** Connects again right away. */
    private fun kick() {
        wakeLock.acquire(30_000)
        val old =
            synchronized(lock) {
                failures = 0
                kicked = true
                lock.notifyAll()
                connection
            }
        if (old != null) thread { old.disconnect() }
    }

    private fun running() = synchronized(lock) { listener === Thread.currentThread() }

    private fun listen() {
        while (running()) {
            val text =
                synchronized(lock) {
                    // The next start makes a new thread.
                    secrets.get(SAVED).also { if (it == null) listener = null }
                } ?: return
            val saved = JSONObject(text)
            val status =
                try {
                    follow(saved)
                } catch (_: IOException) {
                    0
                } catch (_: RuntimeException) {
                    0
                }
            if (!running()) return
            if (status == 401) {
                // Removed in the Console, or signed out everywhere. A new
                // token may have arrived in the meantime.
                if (secrets.get(SAVED) != text) continue
                secrets.delete(SAVED)
                notes.shown().forEach(notes::gone)
                notes.ended()
                stopSelf()
                return
            }
            synchronized(lock) {
                if (!kicked) lock.wait(minOf(MAX_WAIT_MS, 5000L shl minOf(failures, 6)))
                failures++
                kicked = false
            }
        }
    }

    /** Follows the Console's list until the connection ends. */
    private fun follow(saved: JSONObject): Int {
        val hub = saved.getString("hub")
        val open = URL("$hub/api/app/requests").openConnection() as HttpURLConnection
        synchronized(lock) {
            connection = open
            kicked = false
        }
        try {
            open.connectTimeout = 20_000
            open.readTimeout = QUIET_MS.toInt()
            open.setRequestProperty("Authorization", "Bearer ${saved.getString("token")}")
            open.setRequestProperty("Accept", "text/event-stream")
            val status = open.responseCode
            if (status != 200) return status
            open.inputStream.bufferedReader().useLines { lines ->
                for (line in lines) {
                    if (!running()) break
                    if (!line.startsWith("data: ")) continue
                    wakeLock.acquire(10_000)
                    heardAt = SystemClock.elapsedRealtime()
                    synchronized(lock) { failures = 0 }
                    show(JSONObject(line.substring(6)), saved)
                }
            }
            return status
        } finally {
            synchronized(lock) { connection = null }
            open.disconnect()
        }
    }

    private fun show(
        list: JSONObject,
        saved: JSONObject,
    ) {
        val requests = list.getJSONArray("requests")
        val waiting = (0 until requests.length()).map(requests::getJSONObject).associateBy { it.getString("id") }
        val shown = notes.shown()
        (shown - waiting.keys).forEach(notes::gone)
        told.retainAll(waiting.keys)
        // Ones from before a restart of this service were already seen.
        told.addAll(shown.intersect(waiting.keys))
        val signedIn = saved.getLong("until") > System.currentTimeMillis()
        for ((id, request) in waiting) {
            if (told.add(id)) notes.show(request, saved.getString("hub"), signedIn)
        }
    }

    companion object {
        private const val START = "start"
        private const val STOP = "stop"
        private const val CHECK = "check"
        private const val SAVED = "saved"

        /** The Console repeats the list every 55 seconds. */
        private const val QUIET_MS = 150_000L
        private const val CHECK_MS = 10 * 60_000L
        private const val MAX_WAIT_MS = 5 * 60_000L

        /** [until] is when the app's sign-in runs out, in milliseconds. */
        fun start(
            context: Context,
            hub: String,
            token: String,
            until: Long,
        ) {
            val saved = JSONObject().put("hub", hub).put("token", token).put("until", until)
            val service = Intent(context, RequestsService::class.java).setAction(START)
            context.startForegroundService(service.putExtra(SAVED, saved.toString()))
        }

        fun stop(context: Context) {
            context.startForegroundService(Intent(context, RequestsService::class.java).setAction(STOP))
        }

        fun resume(context: Context) {
            if (Secrets(context, "requests").get(SAVED) == null) return
            context.startForegroundService(Intent(context, RequestsService::class.java))
        }
    }
}

/** Carries on after the phone restarts or the app was updated. */
class RequestsStarter : BroadcastReceiver() {
    override fun onReceive(
        context: Context,
        intent: Intent,
    ) = RequestsService.resume(context)
}
