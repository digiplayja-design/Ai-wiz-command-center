package com.korlixdeveloper.korlixai

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.view.Gravity
import android.view.View
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import io.flutter.FlutterInjector
import io.flutter.plugin.common.StandardMessageCodec
import io.flutter.plugin.platform.PlatformView
import io.flutter.plugin.platform.PlatformViewFactory
import org.json.JSONObject

internal class RiciAvatarFactory(private val activity: Activity) :
    PlatformViewFactory(StandardMessageCodec.INSTANCE) {
    private var current: RiciAndroidCall? = null
    private var permissionOwner: RiciAndroidCall? = null

    override fun create(context: Context, viewId: Int, args: Any?): PlatformView {
        stopCall()
        return RiciAndroidCall(context, args as? Map<*, *> ?: emptyMap<Any, Any>()) { call, names ->
            if (current !== call || permissionOwner != null) false else {
                permissionOwner = call
                activity.requestPermissions(names, 5871)
                true
            }
        }.also { current = it }
    }

    fun onPermissionResult(code: Int): Boolean {
        if (code != 5871) return false
        val owner = permissionOwner
        permissionOwner = null
        if (owner === current) owner?.finishPermission()
        return true
    }

    fun stopCall() {
        current?.dispose()
        current = null
    }
}

private class RiciAndroidCall(
    context: Context, args: Map<*, *>,
    private val prompt: (RiciAndroidCall, Array<String>) -> Boolean
) : PlatformView {
    private val origin = "https://chee-chai-chee-backend.onrender.com"
    private val page = "$origin/api/live-convo/avatar-beta"
    private val client = "$page/bundled-call.js"
    private val root = FrameLayout(context)
    private val web = WebView(context)
    private val message = TextView(context).apply {
        text = "Opening Rici…"
        gravity = Gravity.CENTER
        setBackgroundColor(Color.WHITE)
    }
    private val headers = JSONObject()
    private val media = mapOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE to Manifest.permission.RECORD_AUDIO,
        PermissionRequest.RESOURCE_VIDEO_CAPTURE to Manifest.permission.CAMERA)
    private var pending: PermissionRequest? = null
    private var mounted = false
    @Volatile private var closed = false

    init {
        val allowed = setOf("authorization", "x-korlix-device-id", "x-korlix-device-label",
            "x-korlix-platform", "x-korlix-language", "x-korlix-live-convo-voice",
            "x-korlix-live-convo-accent", "x-korlix-live-convo-agent")
        args.forEach { (key, value) ->
            if (key is String && key.lowercase() in allowed && value is String) headers.put(key, value)
        }
        root.addView(web)
        root.addView(message)
        web.settings.apply {
            javaScriptEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
            @Deprecated("Older WebView navigation callback")
            override fun shouldOverrideUrlLoading(view: WebView, url: String) = true

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (closed) return blocked()
                val url = request.url.toString()
                if (request.isForMainFrame) {
                    if (url != page || request.method != "GET") return blocked()
                    // Only the bundled document can receive the account headers. Its HTTPS
                    // origin lets the call use getUserMedia and same-origin Korlix APIs.
                    val html = """<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="avatar-beta/portal.css"><script defer src="avatar-beta/portal.js"></script><script defer src="avatar-beta/bundled-call.js"></script><body></body>"""
                    val csp = "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' blob:; worker-src 'self' blob:; media-src blob:; connect-src 'self' https://*.anam.ai wss://*.anam.ai; frame-src 'none'; base-uri 'none'; form-action 'none'"
                    return WebResourceResponse("text/html", "UTF-8", 200, "OK", mapOf(
                        "Content-Security-Policy" to csp, "Cache-Control" to "no-store",
                        "Permissions-Policy" to "camera=(self), microphone=(self)"
                    ), html.byteInputStream())
                }
                if (url == client) {
                    val key = FlutterInjector.instance().flutterLoader().getLookupKeyForAsset("assets/rici_avatar/call.js")
                    return try { WebResourceResponse("application/javascript", "UTF-8", context.assets.open(key)) }
                    catch (_: java.io.IOException) { blocked() }
                }
                return null
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (closed || mounted || url != page || view.url != page) return
                mounted = true
                view.evaluateJavascript("(() => { if (!window.KorlixRiciCall) return false; KorlixRiciCall.mount($headers, true); return true; })()") {
                    if (!closed && it == "true") message.visibility = View.GONE
                    else message.text = "Rici could not connect. Go back to try again."
                }
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                if (closed || !mounted || web.url != page || request.origin != Uri.parse(origin + "/") &&
                    request.origin != Uri.parse(origin) || request.resources.isEmpty() ||
                    request.resources.any { it !in media } || pending != null) {
                    request.deny()
                    return
                }
                pending = request
                val missing = request.resources.map { media.getValue(it) }.filter {
                    context.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED
                }
                if (missing.isEmpty()) finishPermission()
                else if (!prompt(this@RiciAndroidCall, missing.toTypedArray())) {
                    pending = null
                    request.deny()
                }
            }
            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (pending === request) pending = null
            }
        }
        web.loadUrl(page)
    }

    private fun blocked() = WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
        emptyMap(), "".byteInputStream())

    fun finishPermission() {
        val request = pending ?: return
        pending = null
        if (!closed && mounted && web.url == page && request.resources.all {
                web.context.checkSelfPermission(media.getValue(it)) == PackageManager.PERMISSION_GRANTED
        }) request.grant(request.resources) else request.deny()
    }

    override fun getView(): View = root

    override fun dispose() {
        if (closed) return
        closed = true
        pending?.deny()
        pending = null
        web.evaluateJavascript("window.dispatchEvent(new Event('pagehide'))", null)
        web.stopLoading()
        root.removeView(web)
        web.destroy()
        message.text = "Video call ended. Go back to start another call."
        message.visibility = View.VISIBLE
    }
}
