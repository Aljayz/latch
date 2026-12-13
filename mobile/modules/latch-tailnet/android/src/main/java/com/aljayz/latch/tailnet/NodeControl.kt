package com.aljayz.latch.tailnet

import android.content.Context
import com.aljayz.latch.tsnet.tailnet.Tailnet
import java.io.File

/**
 * The one place that knows how the embedded node is kept.
 *
 * The person's choice ("keep the node on") and the fact of a finished sign-in
 * live in SharedPreferences, so both survive an app close and a restart. The
 * node identity itself stays in the app files folder, so a sign-in is never
 * asked for twice.
 */
internal object NodeControl {
  private const val PREFS = "latch-tailnet"
  private const val KEY_ON = "wantsOn"
  private const val KEY_SIGNED_IN = "signedIn"
  private const val KEY_HOST = "hostname"

  const val DEFAULT_HOST = "latch-phone"

  private fun prefs(context: Context) =
    context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun nodeDir(context: Context) = File(context.applicationContext.filesDir, "tailnet")

  fun wantsOn(context: Context): Boolean = prefs(context).getBoolean(KEY_ON, false)

  fun setWantsOn(context: Context, on: Boolean) {
    prefs(context).edit().putBoolean(KEY_ON, on).apply()
  }

  /**
   * The file that holds the node identity: the node key and the Control
   * profile. tsnet writes it on the first start and reads it again on every
   * later start.
   */
  private fun stateFile(context: Context) = File(nodeDir(context), "tailscaled.state")

  /**
   * True when this phone can start the node with no new sign-in. The identity
   * on disk is the proof: after an app update the app files stay, so a node
   * that was signed in once comes back without a new login. The saved flag is
   * only a fallback for a phone whose state file is empty.
   */
  fun signedIn(context: Context): Boolean {
    if (prefs(context).getBoolean(KEY_SIGNED_IN, false)) {
      return true
    }
    val state = stateFile(context)
    return state.isFile && state.length() > 0L
  }

  fun setSignedIn(context: Context, value: Boolean) {
    prefs(context).edit().putBoolean(KEY_SIGNED_IN, value).apply()
  }

  fun hostname(context: Context): String =
    prefs(context).getString(KEY_HOST, DEFAULT_HOST) ?: DEFAULT_HOST

  /** Turn the node on and remember that the person wants it on. */
  @Synchronized
  fun startNode(context: Context, hostname: String) {
    val dir = nodeDir(context)
    dir.mkdirs()
    prefs(context)
      .edit()
      .putString(KEY_HOST, hostname)
      .putBoolean(KEY_ON, true)
      .apply()
    try {
      Tailnet.start(dir.absolutePath, hostname)
    } catch (problem: Exception) {
      // A second start is not a fault: the node is already up.
      if (!problem.message.orEmpty().contains("already running")) {
        throw problem
      }
    }
  }

  /** Start the node again after Android started the app or the service. */
  @Synchronized
  fun restore(context: Context) {
    if (!wantsOn(context)) {
      return
    }
    runCatching {
      startNode(context, hostname(context))
      // The service holds the process. Android can refuse a start here, and the
      // node then stays on only while the app window is open.
      runCatching { TailnetService.start(context) }
    }
  }

  /** Turn the node off and keep the sign-in, so the next start needs no login. */
  @Synchronized
  fun stopNode(context: Context) {
    setWantsOn(context, false)
    runCatching { Tailnet.stop() }
    TailnetService.stop(context)
  }

  /** Turn the node off and erase its identity. The next use needs a sign-in. */
  @Synchronized
  fun signOut(context: Context) {
    setWantsOn(context, false)
    setSignedIn(context, false)
    runCatching { Tailnet.stop() }
    TailnetService.stop(context)
    nodeDir(context).deleteRecursively()
  }
}
