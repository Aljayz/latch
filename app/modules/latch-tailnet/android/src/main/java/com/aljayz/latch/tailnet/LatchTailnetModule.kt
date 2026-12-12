package com.aljayz.latch.tailnet

import com.aljayz.latch.tsnet.tailnet.Tailnet
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/**
 * The thin bridge between JavaScript and the Go tsnet layer.
 *
 * The Go side does all the work: it starts the userspace Tailscale node, hands
 * back the sign-in link, reports the node state and sends one allowlisted
 * action. This class only moves strings and numbers across.
 */
class LatchTailnetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LatchTailnet")

    AsyncFunction("start") { stateDir: String, hostname: String ->
      File(stateDir).mkdirs()
      Tailnet.start(stateDir, hostname)
    }

    Function("getAuthURL") { Tailnet.getAuthURL() }

    Function("getStatus") { Tailnet.getStatus() }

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
