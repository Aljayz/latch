package com.aljayz.latch.tailnet

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder

/**
 * Keeps the app process alive after the app window closes, so the embedded
 * Tailscale node stays on. The Go node lives in the app process, so this
 * service only holds the process and starts the node again when Android
 * restarts the service.
 */
class TailnetService : Service() {
  override fun onCreate() {
    super.onCreate()
    startForeground(NOTIFICATION_ID, notification(this))
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val context = applicationContext
    Thread { NodeControl.restore(context) }.start()
    // START_STICKY: Android starts the service again if it kills the process.
    return START_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  companion object {
    private const val CHANNEL = "latch-tailnet"
    private const val NOTIFICATION_ID = 4711

    fun start(context: Context) {
      val intent = Intent(context, TailnetService::class.java)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        context.startForegroundService(intent)
      } else {
        context.startService(intent)
      }
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, TailnetService::class.java))
    }

    private fun notification(context: Context): Notification {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (manager?.getNotificationChannel(CHANNEL) == null) {
          val channel =
            NotificationChannel(
              CHANNEL,
              "Embedded tailnet",
              NotificationManager.IMPORTANCE_LOW,
            )
          channel.description = "Keeps the Latch tailnet node connected."
          manager?.createNotificationChannel(channel)
        }
      }
      val builder =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          Notification.Builder(context, CHANNEL)
        } else {
          @Suppress("DEPRECATION")
          Notification.Builder(context)
        }
      return builder
        .setContentTitle("Latch tailnet is on")
        .setContentText("Turn the node off in Latch → Settings.")
        // The white padlock: a status bar icon keeps its alpha only, and a
        // colour launcher icon becomes a white square there.
        .setSmallIcon(R.drawable.ic_notification)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .build()
    }
  }
}
