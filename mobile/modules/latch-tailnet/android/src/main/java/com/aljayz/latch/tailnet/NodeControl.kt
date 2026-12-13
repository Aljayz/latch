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

  /**
   * The folder that holds the node identity: `filesDir/tailnet`.
   *
   * It is app-private storage that an APK update keeps, which is why the node
   * stays signed in. It must stay under `filesDir`: Android may empty
   * `cacheDir` and `codeCacheDir` at any time. Keep the name too: a rename
   * would leave the old identity behind, and the phone would look like a new
   * machine.
   */
  fun nodeDir(context: Context) = File(context.applicationContext.filesDir, "tailnet")

  fun wantsOn(context: Context): Boolean = prefs(context).getBoolean(KEY_ON, false)

  fun setWantsOn(context: Context, on: Boolean) {
    prefs(context).edit().putBoolean(KEY_ON, on).apply()
  }

  /**
   * True when this phone holds a sign-in that a start can reuse.
   *
   * Only a node that reached "connected" sets the flag, so the app never treats
   * a state file that a first start just made as a finished sign-in. Tailscale
   * writes `tailscaled.state` before it enrolls the node, so the file alone
   * proves nothing.
   */
  fun signedIn(context: Context): Boolean = prefs(context).getBoolean(KEY_SIGNED_IN, false)

  fun setSignedIn(context: Context, value: Boolean) {
    prefs(context).edit().putBoolean(KEY_SIGNED_IN, value).apply()
  }

  fun hostname(context: Context): String =
    prefs(context).getString(KEY_HOST, DEFAULT_HOST) ?: DEFAULT_HOST

  /**
   * Turn the node on and remember that the person wants it on.
   *
   * authKey joins the node with no sign-in page. Pass "" for the normal
   * sign-in. The Go side uses a key only while the folder holds no identity,
   * so a key never replaces a sign-in that is already saved.
   */
  @Synchronized
  fun startNode(context: Context, hostname: String, authKey: String = "") {
    val dir = nodeDir(context)
    dir.mkdirs()
    prefs(context)
      .edit()
      .putString(KEY_HOST, hostname)
      .putBoolean(KEY_ON, true)
      .apply()
    try {
      Tailnet.start(dir.absolutePath, hostname, authKey)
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

  /**
   * Turn the node off and keep the sign-in, so the next start needs no login.
   *
   * This never clears the sign-in flag: a stop is not a sign-out. The next
   * start then behaves like the first one after a cold launch: a new node, the
   * same folder, no login page. The module also stops its sign-in watchdog
   * before it calls this.
   */
  @Synchronized
  fun stopNode(context: Context) {
    setWantsOn(context, false)
    runCatching { Tailnet.stop() }
    TailnetService.stop(context)
  }

  /**
   * Turn the node off and erase its identity. The next use needs a sign-in.
   *
   * The node stops before the folder goes: a folder that disappears under a
   * running node would leave the next start with a lock file it cannot use.
   */
  @Synchronized
  fun signOut(context: Context) {
    setWantsOn(context, false)
    setSignedIn(context, false)
    runCatching { Tailnet.stop() }
    TailnetService.stop(context)
    nodeDir(context).deleteRecursively()
  }
}
