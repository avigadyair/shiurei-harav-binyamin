package com.avigad.shiurimbinyamin

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

/**
 * מעטפת אנדרואיד לאתר שיעורי הרב בנימין.
 * האתר עצמו נטען מ-GitHub Pages, כך שכל עדכון באתר מגיע לאפליקציה בלי להתקין מחדש.
 * האפליקציה מוסיפה: המשך השמעה ברקע, התראה עם כפתורי שליטה, כפתורי אוזניות ומסך נעילה.
 */
class MainActivity : ComponentActivity() {

    companion object {
        const val HOST = "avigadyair.github.io"
        const val BASE = "https://$HOST/shiurei-harav-binyamin/"
        private val ORIGINS = setOf("https://$HOST")

        // מאזין לאירועי נגן האודיו באתר ומדווח לאפליקציה; מקבל פקודות מההתראה ומהאוזניות
        private const val BRIDGE_JS = """
(function(){
  if (window.__shiurimApp) return; window.__shiurimApp = 1;
  var last = '';
  function au(){ return document.getElementById('au') || document.querySelector('audio,video'); }
  function send(){
    var a = au(); if (!a || !window.ShiurimApp) return;
    var m = navigator.mediaSession && navigator.mediaSession.metadata;
    var t = document.getElementById('pT'), u = document.getElementById('pS');
    var s = JSON.stringify({ has: !!a.currentSrc, playing: !a.paused && !a.ended,
      title: (t && t.textContent) || (m ? m.title : ''), sub: (u && u.textContent) || (m ? (m.album || '') : '') });
    if (s !== last) { last = s; ShiurimApp.postMessage(s); }
  }
  ['play','playing','pause','ended','loadedmetadata'].forEach(function(e){ document.addEventListener(e, send, true); });
  window.__shiurimCmd = function(c){
    var a = au(); if (!a) return;
    if (c === 'toggle') { a.paused ? a.play() : a.pause(); }
    else if (c === 'play') a.play();
    else if (c === 'pause' || c === 'stop') a.pause();
    else if (c === 'back') a.currentTime = Math.max(0, a.currentTime - 15);
    else if (c === 'fwd') a.currentTime = a.currentTime + 30;
  };
})();
"""
    }

    private lateinit var web: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var askedNotif = false

    private val pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val cb = fileCallback ?: return@registerForActivityResult
        fileCallback = null
        cb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(r.resultCode, r.data))
    }

    private val askNotif = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)

        web = WebView(this)
        web.setBackgroundColor(Color.parseColor("#1D4A3C"))
        setContentView(web, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            setSupportMultipleWindows(false)
            userAgentString = "$userAgentString ShiurimTurnerApp/${BuildConfig.VERSION_NAME}"
        }

        setupBridge()

        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val u = req.url
                if (u.scheme == "https" && u.host == HOST && (u.path ?: "").startsWith("/shiurei-harav-binyamin")) return false
                openOutside(u)
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) && url.startsWith(BASE)) {
                    view.evaluateJavascript(BRIDGE_JS, null)
                }
            }

            override fun onReceivedError(view: WebView, req: WebResourceRequest, err: WebResourceError) {
                if (req.isForMainFrame) showOffline()
            }
        }

        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                return try {
                    pickFiles.launch(params.createIntent().putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE))
                    true
                } catch (e: ActivityNotFoundException) {
                    fileCallback = null
                    false
                }
            }
        }

        // כפתור "הורדה" באתר: פותחים בדפדפן
        web.setDownloadListener { url, _, _, _, _ -> openOutside(Uri.parse(url)) }

        // "אחורה": חוזרים בתוך האתר; בדף הראשי מעבירים את האפליקציה לרקע כדי שהשיעור ימשיך להישמע
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
            }
        })

        Player.commands = { c -> web.evaluateJavascript("window.__shiurimCmd&&__shiurimCmd('$c')", null) }

        // אם אנדרואיד יצר את המסך מחדש לפני שהדף נטען, אין מה לשחזר: טוענים מחדש
        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null || web.url == null) web.loadUrl(BASE)
    }

    private fun setupBridge() {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            // רק דפי האתר עצמו יכולים לדבר עם האפליקציה
            WebViewCompat.addWebMessageListener(web, "ShiurimApp", ORIGINS) { _, msg, origin, isMainFrame, _ ->
                if (isMainFrame && origin.toString().trimEnd('/') == "https://$HOST") onPlayerState(msg.data ?: return@addWebMessageListener)
            }
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(web, BRIDGE_JS, ORIGINS)
        }
    }

    private fun onPlayerState(json: String) {
        val o = try { JSONObject(json) } catch (e: Exception) { return }
        val has = o.optBoolean("has")
        val playing = o.optBoolean("playing")
        if (!has) {
            if (PlaybackService.running) PlaybackService.stop(this)
            return
        }
        if (playing && !PlaybackService.running) maybeAskNotifications()
        if (playing || PlaybackService.running) {
            PlaybackService.update(this, playing, o.optString("title"), o.optString("sub"))
        }
    }

    private fun maybeAskNotifications() {
        if (askedNotif || Build.VERSION.SDK_INT < 33) return
        askedNotif = true
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            askNotif.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    private fun openOutside(u: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: ActivityNotFoundException) { }
    }

    private fun showOffline() {
        val html = """
<!doctype html><html dir="rtl" lang="he"><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="margin:0;font-family:sans-serif;background:#1d4a3c;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;text-align:center">
<div><h2 style="font-weight:normal">אין חיבור לאינטרנט</h2><p>השיעורים נטענים מהרשת. בדקו את החיבור ונסו שוב.</p>
<button onclick="location.href='$BASE'" style="font-size:18px;padding:10px 28px;border:0;border-radius:24px;background:#d9a84a;color:#1d4a3c">לנסות שוב</button></div></body></html>"""
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    // לא קוראים ל-web.onPause() כשהאפליקציה ברקע, כדי שההשמעה תמשיך

    override fun onDestroy() {
        Player.commands = null
        if (isFinishing) PlaybackService.stop(this)
        web.destroy()
        super.onDestroy()
    }
}

/** קשר בין שירות ההשמעה לבין האתר שבתוך האפליקציה */
object Player {
    var commands: ((String) -> Unit)? = null
}
