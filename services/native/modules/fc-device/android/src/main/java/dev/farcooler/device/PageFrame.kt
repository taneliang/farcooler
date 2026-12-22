package dev.farcooler.device

import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/// The view around a DOM component's web view (ov-2046). Every web view that
/// comes into it, now or later and however deep, gets no network: Android
/// refuses http, https and ftp loads for it, navigations included. Its pages
/// are files, so they still load. JavaScript refuses navigation too
/// (src/dom/web-view.tsx), but react-native-webview allows one that isn't
/// refused within 250 ms, and this doesn't wait for anyone.
class PageFrame(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val watch = object : OnHierarchyChangeListener {
    override fun onChildViewAdded(parent: View?, child: View?) = lock(child)
    override fun onChildViewRemoved(parent: View?, child: View?) = Unit
  }

  init {
    setOnHierarchyChangeListener(watch)
  }

  private fun lock(view: View?) {
    if (view is WebView) {
      view.settings.blockNetworkLoads = true
    } else if (view is ViewGroup) {
      view.setOnHierarchyChangeListener(watch)
      for (i in 0 until view.childCount) lock(view.getChildAt(i))
    }
  }
}
