package com.aljayz.latch.tailnet

import com.aljayz.latch.tsnet.tailnet.Tailnet
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/**
 * The thin bridge between JavaScript and the Go tsnet layer.
 *
 * The Go side does all the work: it starts the userspace Tailscale node, hands
 * back the sign-in link, reports the node state, lists the tailnet machines
 * and sends one allowlisted action. This class only moves strings and numbers
 * across.
 */
class LatchTailnetModule : Module() {
  /**
   * The node identity lives here. Android keeps the app files folder when an
   * update is installed, so the node stays signed in and the tailnet does not
   * get a second node for the same phone.
   */
  private fun nodeDir(): File {
    val context = appContext.reactContext
      ?: throw IllegalStateException("The Android context is not ready.")
    return File(context.filesDir, "tailnet")
  }

  override fun definition() = ModuleDefinition {
    Name("LatchTailnet")

    AsyncFunction("start") { hostname: String ->
      val dir = nodeDir()
      dir.mkdirs()
      Tailnet.start(dir.absolutePath, hostname)
    }

    Function("stateDir") { nodeDir().absolutePath }

    Function("getAuthURL") { Tailnet.getAuthURL() }

    Function("getStatus") { Tailnet.getStatus() }

    Function("listPeers") { Tailnet.listPeers() }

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

    AsyncFunction("stop") {
      Tailnet.stop()
    }
  }
}
