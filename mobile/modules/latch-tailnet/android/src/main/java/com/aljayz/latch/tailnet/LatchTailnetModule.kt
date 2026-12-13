package com.aljayz.latch.tailnet

import android.content.Context
import android.content.Intent
import com.aljayz.latch.tsnet.tailnet.Tailnet
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The thin bridge between JavaScript and the Go tsnet layer.
 *
 * The Go side does all the work: it starts the userspace Tailscale node, hands
 * back the sign-in link, reports the node state, lists the tailnet machines
 * and sends one allowlisted action. This class only moves strings and booleans
 * across, and keeps the node alive after the app closes.
 */
class LatchTailnetModule : Module() {
  /** True while a sign-in sheet is over the app. */
  private val loginWatch = AtomicBoolean(false)

  /**
   * The Android context, or a clear error. The node folder needs it, and so
   * does the foreground service.
   */
  private fun context(): Context =
    appContext.reactContext
      ?: throw IllegalStateException("The Android context is not ready.")

  /**
   * Put Latch back on the screen.
   *
   * The sign-in page is a Chrome Custom Tab: it sits over the app in the same
   * task. The browser module cannot close it from JavaScript. Starting
   * MainActivity again with CLEAR_TOP and SINGLE_TOP brings Latch to the front,
   * and the page then leaves the screen.
   */
  private fun bringToFront() {
    val activity = appContext.currentActivity ?: return
    val intent = Intent(appContext.reactContext, activity.javaClass).apply {
      addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
    runCatching { activity.startActivity(intent) }
  }

  /**
   * Watch the node while a sign-in is open, and bring Latch back the moment it
   * connects. The JavaScript side cannot close the sheet on Android, so this
   * must not wait for a screen to read the status.
   */
  private fun watchLogin() {
    if (!loginWatch.compareAndSet(false, true)) {
      return
    }
    Thread {
      val limit = System.currentTimeMillis() + 10 * 60 * 1000L
      while (loginWatch.get() && System.currentTimeMillis() < limit) {
        val connected = runCatching {
          JSONObject(Tailnet.getStatus()).optString("state") == "connected"
        }.getOrDefault(false)
        if (connected) {
          if (loginWatch.compareAndSet(true, false)) {
            bringToFront()
          }
          return@Thread
        }
        Thread.sleep(1000)
      }
      loginWatch.set(false)
    }.start()
  }

  /**
   * Stop the sign-in watchdog. A node that goes off opens no page, so the poll
   * must not run on for ten more minutes.
   */
  private fun cancelLoginWatch() {
    loginWatch.set(false)
  }

  override fun definition() = ModuleDefinition {
    Name("LatchTailnet")

    /**
     * The app can start again after Android closed it. Put the node back on
     * here, before a screen asks about it, if the person left it on.
     */
    OnCreate {
      val android = appContext.reactContext ?: return@OnCreate
      Thread { NodeControl.restore(android.applicationContext) }.start()
    }

    AsyncFunction("start") { hostname: String ->
      val android = context()
      // The folder keeps the identity, and the service keeps the process.
      NodeControl.startNode(android, hostname)
      TailnetService.start(android)
    }

    Function("stateDir") { NodeControl.nodeDir(context()).absolutePath }

    Function("getAuthURL") { Tailnet.getAuthURL() }

    /** Ask Tailscale for the sign-in link again, before the page is opened. */
    AsyncFunction("startLogin") {
      Tailnet.startLogin()
      watchLogin()
    }

    /**
     * Close the sign-in sheet, after the node reports the sign-in. True when a
     * sheet was open in this session.
     */
    Function("dismissLoginSheet") {
      val open = loginWatch.getAndSet(false)
      if (open) {
        bringToFront()
      }
      open
    }

    Function("getStatus") {
      val raw = Tailnet.getStatus()
      // A connected node means the sign-in is done, so the card can offer Sign
      // out after the app was closed. A node that needs a fresh sign-in means
      // the saved one no longer works, so the card offers Sign in instead.
      val status = runCatching { JSONObject(raw) }.getOrNull()
      val state = status?.optString("state").orEmpty()
      if (state == "connected") {
        NodeControl.setSignedIn(context(), true)
      } else if (state == "needs-auth" && status?.optString("authURL").orEmpty().isNotEmpty()) {
        NodeControl.setSignedIn(context(), false)
      }
      raw
    }

    Function("listPeers") { Tailnet.listPeers() }

    /** True when this phone has a Tailscale sign-in that a start can reuse. */
    Function("isSignedIn") { NodeControl.signedIn(context()) }

    /** True when the person left the node on. */
    Function("isNodeOn") { NodeControl.wantsOn(context()) }

    AsyncFunction("stop") {
      cancelLoginWatch()
      NodeControl.stopNode(context())
    }

    AsyncFunction("signOut") {
      cancelLoginWatch()
      NodeControl.signOut(context())
    }

    AsyncFunction("sendCommand") { targetHost: String, port: Int, action: String, token: String, timestamp: Double, nonce: String ->
      Tailnet.sendCommand(
        targetHost,
        port.toLong(),
        action,
        token,
        timestamp.toLong(),
        nonce
      )
    }

    AsyncFunction("request") { method: String, url: String, headersJson: String, body: String, timeoutMs: Int ->
      Tailnet.request(method, url, headersJson, body, timeoutMs.toLong())
    }
  }
}
