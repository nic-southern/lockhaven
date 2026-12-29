package dev.lockhaven.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import kotlin.system.exitProcess

/** Says that something is open. Without it Android freezes the app soon after it leaves the screen. */
class ConnectedService : Service() {
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(
        intent: Intent?,
        flags: Int,
        startId: Int,
    ): Int {
        val name = "sessions"
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(name, "Open sessions", NotificationManager.IMPORTANCE_LOW),
        )
        val open =
            PendingIntent.getActivity(
                this,
                0,
                packageManager.getLaunchIntentForPackage(packageName),
                PendingIntent.FLAG_IMMUTABLE,
            )
        val notification =
            Notification.Builder(this, name)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Keyonloan")
                .setContentText(intent?.getStringExtra("text"))
                .setContentIntent(open)
                .setOngoing(true)
                .build()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(1, notification)
        }
        // Android wants every start shown, also when it only means to stop.
        if (intent?.hasExtra("text") != true) stopSelf()
        return START_NOT_STICKY
    }

    /** The person swiped the app away, so nothing should stay open. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        val exit = Runnable { exitProcess(0) }
        val main = Handler(Looper.getMainLooper())
        main.postDelayed(exit, 4000)
        MainActivity.close { main.post(exit) }
    }
}
