package com.aljayz.latch.tailnet

import android.content.Context
import com.aljayz.latch.tsnet.tailnet.Tailnet
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The thin bridge between JavaScript and the Go tsnet layer.
 *
 * The Go side does all the work: it starts the userspace Tailscale node, hands
 * back the sign-in link, reports the node state, lists the tailnet machines
 * and sends one allowlisted action. This class only moves strings and booleans
 * across, and keeps the node alive after the app closes.
 */
class LatchTailnetModule : Module() {
  /**
   * The Android context, or a clear error. The node folder needs it, and so
   * does the foreground service.
   */
  private fun context(): Context =
    appContext.reactContext
      ?: throw IllegalStateException("The Android context is not ready.")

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

    Function("getStatus") {
      val raw = Tailnet.getStatus()
      // A connected node means the sign-in is done. Remember it, so the card
      // can offer Sign out after the app was closed.
      if (raw.contains("\"state\":\"connected\"")) {
        NodeControl.setSignedIn(context(), true)
      }
      raw
    }

    Function("listPeers") { Tailnet.listPeers() }

    /** True when this phone has a Tailscale sign-in that a start can reuse. */
    Function("isSignedIn") { NodeControl.signedIn(context()) }

    /** True when the person left the node on. */
    Function("isNodeOn") { NodeControl.wantsOn(context()) }

    AsyncFunction("stop") { NodeControl.stopNode(context()) }

    AsyncFunction("signOut") { NodeControl.signOut(context()) }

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
