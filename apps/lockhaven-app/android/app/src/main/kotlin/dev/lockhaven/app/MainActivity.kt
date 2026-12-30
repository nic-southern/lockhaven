package dev.lockhaven.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.WindowManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.File

class MainActivity : FlutterActivity() {
    companion object {
        private const val ASK_SESSION = 1
        private const val ASK_REQUESTS = 2

        // Outlives the window, because open connections live in it.
        private var engine: FlutterEngine? = null
        private var channel: MethodChannel? = null
        private var firstLink: String? = null
        private var listening = false
        private var kept = false

        /** Asks the app to end its sessions, then calls [done]. */
        fun close(done: () -> Unit) {
            val channel = channel ?: return done()
            channel.invokeMethod(
                "close",
                null,
                object : MethodChannel.Result {
                    override fun success(result: Any?) = done()

                    override fun error(code: String, message: String?, details: Any?) = done()

                    override fun notImplemented() = done()
                },
            )
        }
    }

    override fun provideFlutterEngine(context: Context): FlutterEngine =
        engine ?: FlutterEngine(context.applicationContext).also { engine = it }

    override fun shouldDestroyEngineWithHost() = false

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val channel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "lockhaven/phone")
        channel.setMethodCallHandler(::answer)
        Companion.channel = channel
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // Opening the app from the recent list repeats the last intent.
        val repeated =
            savedInstanceState != null ||
                intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        if (!repeated) follow(intent)
        super.onCreate(savedInstanceState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        follow(intent)
    }

    private fun follow(intent: Intent) {
        if (intent.action == RequestNotes.OPEN) {
            // A cold start shows the requests anyway.
            if (listening) channel?.invokeMethod("requests", null)
            return
        }
        // "signed-in" only brings the app back to the front.
        val link = intent.data?.takeIf { it.host == "connect" }?.toString() ?: return
        if (listening) channel?.invokeMethod("link", link) else firstLink = link
    }

    private fun answer(
        call: MethodCall,
        result: MethodChannel.Result,
    ) {
        try {
            when (call.method) {
                "firstLink" -> {
                    listening = true
                    result.success(firstLink)
                    firstLink = null
                }
                "name" -> {
                    val name = Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME)
                    result.success(name?.takeIf { it.isNotBlank() } ?: Build.MODEL)
                }
                "secret.get" -> result.success(Secrets(this).get(call.argument("name")!!))
                "secret.set" -> {
                    Secrets(this).set(call.argument("name")!!, call.argument("value")!!)
                    result.success(null)
                }
                "secret.delete" -> {
                    Secrets(this).delete(call.argument("name")!!)
                    result.success(null)
                }
                "keep" -> {
                    keep(call.argument("text"))
                    result.success(null)
                }
                "requests.start" -> {
                    RequestsService.start(
                        this,
                        call.argument("hub")!!,
                        call.argument("token")!!,
                        call.argument<Number>("until")!!.toLong(),
                    )
                    // One question after the other.
                    if (call.argument<Boolean>("ask") == true && !allowNotifications(ASK_REQUESTS)) allowBackground()
                    result.success(null)
                }
                "requests.stop" -> {
                    RequestsService.stop(this)
                    result.success(null)
                }
                "awake" -> {
                    val flag = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                    if (call.arguments == true) window.addFlags(flag) else window.clearFlags(flag)
                    result.success(null)
                }
                "update.version" -> result.success(Updates(this).version())
                "update.metered" -> result.success(Updates(this).metered())
                "update.quiet" -> result.success(Updates(this).quiet())
                "update.install" ->
                    result.success(
                        Updates(this).install(
                            this,
                            File(call.argument<String>("path")!!),
                            call.argument<Boolean>("quiet")!!,
                        ) { why -> channel?.invokeMethod("update.refused", why) },
                    )
                else -> result.notImplemented()
            }
        } catch (error: Exception) {
            result.error("failed", error.message, null)
        }
    }

    /** Keeps the app running in the background while [text] is shown. */
    private fun keep(text: String?) {
        val service = Intent(this, ConnectedService::class.java)
        if (text == null) {
            // Stopping it from here fails when it was only just started.
            if (kept) startService(service)
            kept = false
            return
        }
        kept = true
        allowNotifications(ASK_SESSION)
        startForegroundService(service.putExtra("text", text))
    }

    /** Returns whether Android is asking the person now. */
    private fun allowNotifications(code: Int): Boolean {
        val permission = Manifest.permission.POST_NOTIFICATIONS
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(permission), code)
            return true
        }
        return false
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == ASK_REQUESTS) allowBackground()
    }

    /**
     * Without the battery exception, a phone that lies still cuts off the
     * connection that requests arrive on.
     */
    @SuppressLint("BatteryLife")
    private fun allowBackground() {
        if (getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)) return
        val page = Uri.parse("package:$packageName")
        startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, page))
    }
}
