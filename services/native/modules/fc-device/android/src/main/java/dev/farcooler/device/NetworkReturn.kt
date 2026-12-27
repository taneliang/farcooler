package dev.farcooler.device

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network

/** Says when the phone has a network again after having none (ov-2116). */
class NetworkReturn(context: Context, private val back: () -> Unit) : ConnectivityManager.NetworkCallback() {
  private val manager = context.getSystemService(ConnectivityManager::class.java)
  private var gone = manager.activeNetwork == null

  fun start() = manager.registerDefaultNetworkCallback(this)

  fun stop() = manager.unregisterNetworkCallback(this)

  override fun onAvailable(network: Network) {
    if (gone) back()
    gone = false
  }

  override fun onLost(network: Network) {
    gone = true
  }
}
