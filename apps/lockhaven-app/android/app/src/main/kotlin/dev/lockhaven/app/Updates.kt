package dev.lockhaven.app

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import java.io.File

/**
 * Installs newer versions of this app. Android only accepts one that is signed
 * with the same key as the installed app.
 */
class Updates(context: Context) {
    private val context = context.applicationContext
    private val manager = context.packageManager

    fun version(): Long {
        val info = manager.getPackageInfo(context.packageName, 0)
        @Suppress("DEPRECATION")
        return if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
    }

    fun metered(): Boolean = context.getSystemService(ConnectivityManager::class.java).isActiveNetworkMetered

    /** Whether Android may install an update without asking. */
    fun quiet(): Boolean = Build.VERSION.SDK_INT >= 31 && manager.canRequestPackageInstalls()

    /**
     * Installs [apk], which closes the app when it works. Returns false when the
     * person first has to allow installs; the settings page for that opens then.
     */
    fun install(
        activity: Context,
        apk: File,
        quiet: Boolean,
        failed: (String) -> Unit,
    ): Boolean {
        if (!manager.canRequestPackageInstalls()) {
            if (!quiet) {
                val page = Uri.parse("package:${context.packageName}")
                activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, page))
            }
            return false
        }
        val installer = manager.packageInstaller
        for (old in installer.mySessions) installer.abandonSession(old.sessionId)
        val params =
            PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                setAppPackageName(context.packageName)
                setSize(apk.length())
                if (Build.VERSION.SDK_INT >= 31) {
                    setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                }
            }
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("app", 0, apk.length()).use { out ->
                apk.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            session.commit(answers(id, activity, quiet, failed))
        }
        return true
    }

    private fun answers(
        id: Int,
        activity: Context,
        quiet: Boolean,
        failed: (String) -> Unit,
    ): android.content.IntentSender {
        val action = "${context.packageName}.INSTALL_$id"
        val receiver =
            object : BroadcastReceiver() {
                override fun onReceive(
                    from: Context,
                    answer: Intent,
                ) {
                    when (val status = answer.getIntExtra(PackageInstaller.EXTRA_STATUS, -1)) {
                        PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                            // In the background nobody asked for a prompt.
                            if (quiet) {
                                context.unregisterReceiver(this)
                                manager.packageInstaller.abandonSession(id)
                                return failed("")
                            }
                            @Suppress("DEPRECATION")
                            val prompt = answer.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                            if (prompt != null) activity.startActivity(prompt)
                        }
                        PackageInstaller.STATUS_SUCCESS -> context.unregisterReceiver(this)
                        else -> {
                            context.unregisterReceiver(this)
                            val aborted = status == PackageInstaller.STATUS_FAILURE_ABORTED
                            val why = answer.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                            failed(if (aborted) "" else why ?: "Android refused it")
                        }
                    }
                }
            }
        val filter = IntentFilter(action)
        if (Build.VERSION.SDK_INT >= 33) {
            context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            context.registerReceiver(receiver, filter)
        }
        // Android adds its answer to this intent, so it has to be mutable.
        val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        return PendingIntent
            .getBroadcast(
                context,
                id,
                Intent(action).setPackage(context.packageName),
                PendingIntent.FLAG_UPDATE_CURRENT or mutable,
            ).intentSender
    }
}
