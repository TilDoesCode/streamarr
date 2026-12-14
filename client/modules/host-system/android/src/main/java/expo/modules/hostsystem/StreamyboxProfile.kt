package expo.modules.hostsystem

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build

/** Streamybox current-profile contract v1 (streamybox docs/36-app-integration.md): read-only, one row. */
object StreamyboxProfile {
  const val AUTHORITY = "dev.streamybox.profiles.current"
  const val PERMISSION = "dev.streamybox.permission.PROFILE_READ"
  const val ACTION_CHANGED = "dev.streamybox.profiles.CHANGED"
  // Only the profiles app (signature permission of Streamybox) may send CHANGED to us.
  const val SENDER_PERMISSION = "dev.streamybox.permission.PROFILES"
  private val uri: Uri = Uri.parse("content://$AUTHORITY/current")
  private val profileId = Regex("[0-9a-f]{16,64}")

  /** `none`: no Streamybox contract (other host, older OS, no grant); `error`: contract present but unreadable. */
  fun read(context: Context, attempts: Int = 3): Map<String, Any?> {
    val pm = context.packageManager
    if (pm.resolveContentProvider(AUTHORITY, 0) == null) return mapOf("state" to "none")
    if (context.checkSelfPermission(PERMISSION) != PackageManager.PERMISSION_GRANTED) return mapOf("state" to "none")
    repeat(attempts) { attempt ->
      runCatching { context.contentResolver.call(uri, "current", null, null) }.getOrNull()?.let { result ->
        val id = result.getString("profileId")
        if (result.getInt("contract", 0) >= 1 && id != null && profileId.matches(id))
          return mapOf("state" to "ok", "profileId" to id, "name" to result.getString("name"), "generation" to result.getString("generation"))
      }
      if (attempt < attempts - 1) Thread.sleep(250)
    }
    return mapOf("state" to "error")
  }

  fun register(context: Context, onChanged: (Intent) -> Unit): BroadcastReceiver {
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) = onChanged(intent)
    }
    val filter = IntentFilter(ACTION_CHANGED)
    if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(receiver, filter, SENDER_PERMISSION, null, Context.RECEIVER_EXPORTED)
    else context.registerReceiver(receiver, filter, SENDER_PERMISSION, null)
    return receiver
  }
}
