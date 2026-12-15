
package com.tabibk.app

import android.Manifest
import android.app.Activity
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.content.Intent
import org.json.JSONObject
import android.graphics.Color
import android.net.Uri
import android.app.NotificationChannel
import android.app.NotificationManager
import android.media.AudioAttributes
import android.os.Bundle
import android.util.Log
import android.view.Gravity
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.ValueCallback
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import android.widget.VideoView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import com.google.firebase.messaging.FirebaseMessaging


class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var splashView: View
    private lateinit var introVideo: VideoView

    private var tabibkReady = false
    private var checkingPage = false
    private var introFinished = false
    private var activityDestroyed = false
    private var pendingFcmToken: String? = null
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private val fileChooserRequestCode = 1002

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        createTabibkNotificationChannel()

        
        // Firebase notifications token
        FirebaseMessaging.getInstance().token
            .addOnCompleteListener { task ->
                if (task.isSuccessful) {
                    val token = task.result
                    pendingFcmToken = token

                    Log.d(
                        "TABIBK_FCM_TOKEN",
                        "FCM token received successfully"
                    )

                    sendFcmTokenToWebView()
                } else {
                    Log.w(
                        "TABIBK_FCM_TOKEN",
                        "تعذر الحصول على رمز الإشعارات",
                        task.exception
                    )
                }
            }


        // Android 13+ notification permission
        if (
            android.os.Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(
                Manifest.permission.POST_NOTIFICATIONS
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(
                this,
                arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                1001
            )
        }

        window.statusBarColor = Color.rgb(43, 11, 61)
        window.navigationBarColor = Color.rgb(43, 11, 61)

        // WebView
        webView = WebView(this)

        webView.visibility = View.INVISIBLE

        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(webView, true)
        }

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            loadsImagesAutomatically = true
            javaScriptCanOpenWindowsAutomatically = true
            setSupportMultipleWindows(false)
            cacheMode = WebSettings.LOAD_DEFAULT
            allowFileAccess = true
            allowContentAccess = true

            mixedContentMode =
                WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE

            userAgentString = "$userAgentString TABIBK-Android"
        }

        webView.webViewClient = object : WebViewClient() {

            
override fun shouldOverrideUrlLoading(
    view: WebView?,
    request: android.webkit.WebResourceRequest?
): Boolean {

    val url = request?.url ?: return false
    val scheme = url.scheme?.lowercase() ?: return false
    val host = url.host?.lowercase() ?: ""

    
    val isWhatsApp =
        host == "wa.me" ||
        host == "api.whatsapp.com" ||
        host == "web.whatsapp.com" ||
        scheme == "whatsapp"

    val isMessenger =
        host == "m.me" ||
        host == "messenger.com" ||
        host == "www.messenger.com"

val isFacebook =
    host == "facebook.com" ||
    host.endsWith(".facebook.com") ||
    host == "fb.watch" ||
    host == "fb.me"

val isExternalSupportLink =
    isWhatsApp || isMessenger || isFacebook

    if (isExternalSupportLink) {

        try {
            if (isFacebook) {
                // Open Facebook directly when the official app is installed.
                val facebookIntent = Intent(
                    Intent.ACTION_VIEW,
                    url
                ).apply {
                    addCategory(Intent.CATEGORY_BROWSABLE)
                    setPackage("com.facebook.katana")
                }

                try {
                    startActivity(facebookIntent)
                } catch (_: Exception) {
                    // If Facebook cannot handle the link, try Chrome.
                    val chromeIntent = Intent(
                        Intent.ACTION_VIEW,
                        url
                    ).apply {
                        addCategory(Intent.CATEGORY_BROWSABLE)
                        setPackage("com.android.chrome")
                    }

                    try {
                        startActivity(chromeIntent)
                    } catch (_: Exception) {
                        // Last fallback: any installed browser.
                        val browserIntent = Intent(
                            Intent.ACTION_VIEW,
                            url
                        ).apply {
                            addCategory(Intent.CATEGORY_BROWSABLE)
                        }
                        startActivity(browserIntent)
                    }
                }
            } else {
                val intent = Intent(
                    Intent.ACTION_VIEW,
                    url
                )
                startActivity(intent)
            }

        } catch (e: Exception) {
            Log.e(
                "TABIBK_SUPPORT",
                "Could not open support link: $url",
                e
            )

            val message = when {
    isFacebook -> "تعذر فتح Facebook. جرّب فتح الرابط في المتصفح."
    isMessenger -> "تعذر فتح Messenger. جرّب فتح الرابط في المتصفح."
    else -> "تعذر فتح واتساب. تحقق من تثبيته أو جرّب المتصفح."
}

            android.widget.Toast.makeText(
                this@MainActivity,
                message,
                android.widget.Toast.LENGTH_LONG
            ).show()
        }

        return true
    }

    return false
}


            
override fun onPageFinished(
    view: WebView?,
    url: String?
) {
    super.onPageFinished(view, url)

    sendFcmTokenToWebView()

    checkTabibkReady()
}

            @Deprecated("Deprecated in Java")
            override fun onReceivedError(
                view: WebView?,
                errorCode: Int,
                description: String?,
                failingUrl: String?
            ) {
                super.onReceivedError(
                    view,
                    errorCode,
                    description,
                    failingUrl
                )

                webView.visibility = View.INVISIBLE
                checkingPage = false

                webView.postDelayed({
                    if (!activityDestroyed && !tabibkReady) {
                        webView.reload()
                    }
                }, 2500)
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback

                return try {
                    val intent = fileChooserParams?.createIntent()
                        ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            type = "image/*"
                        }

                    startActivityForResult(intent, fileChooserRequestCode)
                    true
                } catch (e: Exception) {
                    Log.e("TABIBK_FILE_CHOOSER", "Could not open file picker", e)
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    this@MainActivity.filePathCallback = null
                    false
                }
            }
        }

        // Root and intro video
        val root = FrameLayout(this)

        root.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )

        splashView = createSplashScreen()
        root.addView(splashView)

        setContentView(root)

        // Start video while the website loads
        startIntroVideo()

        // Load TABIBK website
        webView.loadUrl("https://tabibk2.onrender.com")
    }

    
    private fun createTabibkNotificationChannel() {
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            val soundUri = Uri.parse(
                "android.resource://$packageName/${R.raw.tabibk_notification}"
            )
            val audioAttributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()

            val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager

            // General channel used by vaccination, doctor, and account notifications.
            val generalChannel = NotificationChannel(
                "tabibk_notifications_v2",
                "إشعارات طبيبك",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "إشعارات الحجوزات والتحديثات في تطبيق طبيبك"
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 300, 200, 300)
                setSound(soundUri, audioAttributes)
                lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
            }

            val patientChannel = NotificationChannel(
                "tabibk_patient_reminders_v1",
                "تذكيرات مواعيد المرضى",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "تذكيرات المرضى قبل الموعد"
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 300, 200, 300)
                setSound(soundUri, audioAttributes)
                lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
            }

            manager.createNotificationChannel(generalChannel)
            manager.createNotificationChannel(patientChannel)
        }
    }

    // ============================================================
    // INTRO VIDEO
    // File: app/src/main/res/raw/tabibk_intro.mp4
    // ============================================================

    
    private fun startIntroVideo() {
        try {
            introVideo.setVideoURI(
                Uri.parse(
                    
"android.resource://$packageName/${R.raw.tabibk_intro_vertical_20s}"

                )
            )

            introVideo.setOnPreparedListener { player ->
                if (activityDestroyed) {
                    player.release()
                    return@setOnPreparedListener
                }

                // Let the MP4 play its own audio
                player.isLooping = false
                player.setVolume(1f, 1f)
                introVideo.start()
            }

            introVideo.setOnCompletionListener {
                if (activityDestroyed) return@setOnCompletionListener

                introFinished = true

                if (tabibkReady) {
                    showTabibk()
                } else {
                    // Keep the cinematic intro playing while
                    // Render is still starting up.
                    introFinished = false
                    introVideo.seekTo(0)
                    introVideo.start()
                }
            }

            introVideo.setOnErrorListener { _, what, extra ->
    Log.e(
        "TABIBK_INTRO",
        "Video playback error: $what / $extra"
    )

    android.widget.Toast.makeText(
        this,
        "تعذر تشغيل فيديو مقدمة طبيبك ($what/$extra)",
        android.widget.Toast.LENGTH_LONG
    ).show()

    introFinished = true
    true
}

        } catch (e: Exception) {
            Log.e(
                "TABIBK_INTRO",
                "Could not start intro video",
                e
            )

            introFinished = true
        }
    }

    // ============================================================
    // SEND FCM TOKEN TO THE WEBVIEW
    // ============================================================

    private fun sendFcmTokenToWebView() {
        val token = pendingFcmToken ?: return

        if (!::webView.isInitialized) {
            return
        }

        val safeToken = JSONObject.quote(token)

        webView.post {
            webView.evaluateJavascript(
                "if (typeof window.setTabibkAndroidFcmToken === 'function') {" +
                    "window.setTabibkAndroidFcmToken($safeToken);" +
                "}",
                null
            )
        }
    }
             
    // ============================================================
    // CHECK WEBSITE READINESS
    // ============================================================

    private fun checkTabibkReady() {
        if (
            activityDestroyed ||
            tabibkReady ||
            checkingPage
        ) {
            return
        }

        checkingPage = true

        webView.postDelayed({

            if (activityDestroyed || tabibkReady) {
                checkingPage = false
                return@postDelayed
            }

            webView.evaluateJavascript(
                """
                (function() {
                    return JSON.stringify({
                        body: document.body
                            ? document.body.innerText : "",
                        title: document.title || "",
                        url: window.location.href || ""
                    });
                })();
                """.trimIndent()
            ) { result ->

                if (activityDestroyed || tabibkReady) {
                    checkingPage = false
                    return@evaluateJavascript
                }

                checkingPage = false

                val pageText = result
                    .replace("\\n", " ")
                    .replace("\\r", " ")
                    .replace("\\\"", "\"")
                    .replace("\\/", "/")

                val currentUrl = webView.url ?: ""

                val correctUrl = currentUrl.contains(
                    "tabibk2.onrender.com",
                    ignoreCase = true
                )

                val renderPage =
                    pageText.contains(
                        "Application loading",
                        ignoreCase = true
                    ) ||
                    pageText.contains(
                        "Application is loading",
                        ignoreCase = true
                    ) ||
                    pageText.contains(
                        "Loading application",
                        ignoreCase = true
                    ) ||
                    pageText.contains(
                        "Your application is loading",
                        ignoreCase = true
                    )

                val hasTabibk =
                    pageText.contains("طبيبك", ignoreCase = true) ||
                    pageText.contains("TABIBK", ignoreCase = true)

                if (renderPage) {
                    webView.postDelayed({
                        if (!activityDestroyed && !tabibkReady) {
                            webView.reload()
                        }
                    }, 2000)

                    return@evaluateJavascript
                }

                if (correctUrl && hasTabibk) {
                    tabibkReady = true

                    // Wait for the intro to finish before
                    // revealing the actual application.
                    if (introFinished) {
                        showTabibk()
                    }

                    return@evaluateJavascript
                }

                webView.postDelayed({
                    if (!activityDestroyed && !tabibkReady) {
                        checkTabibkReady()
                    }
                }, 1000)
            }
        }, 500)
    }

    // ============================================================
    // SHOW THE WEBSITE
    // ============================================================

    private fun showTabibk() {
        if (
            activityDestroyed ||
            !tabibkReady ||
            !introFinished
        ) {
            return
        }

        runOnUiThread {
            if (activityDestroyed) return@runOnUiThread

            webView.visibility = View.VISIBLE

            splashView.animate()
                .alpha(0f)
                .setDuration(400)
                .withEndAction {
                    splashView.visibility = View.GONE

                    if (::introVideo.isInitialized) {
                        introVideo.stopPlayback()
                    }
                }
                .start()
        }
    }

    // ============================================================
    // SPLASH SCREEN WITH VIDEO
    // ============================================================

    private fun createSplashScreen(): View {
        val splash = FrameLayout(this)

        splash.setBackgroundColor(
            Color.rgb(43, 11, 61)
        )

        introVideo = VideoView(this).apply {
            setBackgroundColor(Color.rgb(43, 11, 61))
        }

        splash.addView(
            introVideo,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )

        // TABIBK logo — visible even if the intro video fails
val logo = ImageView(this).apply {
    setImageResource(R.drawable.ic_tabibk)
    scaleType = ImageView.ScaleType.FIT_CENTER
    setBackgroundColor(Color.TRANSPARENT)
    contentDescription = "شعار طبيبك"
}

val logoParams = FrameLayout.LayoutParams(
    dp(190),
    dp(190),
    Gravity.CENTER
)

// Keep the logo visible above the intro video
logo.setLayerType(View.LAYER_TYPE_HARDWARE, null)
logo.elevation = dp(20).toFloat()
logo.translationZ = dp(20).toFloat()

splash.addView(logo, logoParams)

        // Subtle loading label over the video
        val loading = TextView(this).apply {
            text = "جاري تجهيز طبيبك..."
            textSize = 14f
            setTextColor(Color.WHITE)
            gravity = Gravity.CENTER
            setPadding(
                dp(18),
                dp(10),
                dp(18),
                dp(10)
            )

            setBackgroundColor(
                Color.argb(110, 43, 11, 61)
            )
        }

        val loadingParams = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
        )

        loadingParams.bottomMargin = dp(36)

        splash.addView(loading, loadingParams)

        return splash
    }

    private fun dp(value: Int): Int {
        return (
            value * resources.displayMetrics.density
        ).toInt()
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(
        requestCode: Int,
        resultCode: Int,
        data: Intent?
    ) {
        if (requestCode == fileChooserRequestCode) {
            val callback = filePathCallback ?: run {
                super.onActivityResult(requestCode, resultCode, data)
                return
            }

            val result = if (resultCode == Activity.RESULT_OK) {
                WebChromeClient.FileChooserParams.parseResult(resultCode, data)
            } else {
                null
            }

            callback.onReceiveValue(result)
            filePathCallback = null
            return
        }

        super.onActivityResult(requestCode, resultCode, data)
    }

    // ============================================================
    // CLEANUP
    // ============================================================

    override fun onDestroy() {
        activityDestroyed = true
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null

        if (::introVideo.isInitialized) {
            introVideo.stopPlayback()
        }

        if (::webView.isInitialized) {
            webView.stopLoading()
            webView.destroy()
        }

        super.onDestroy()
    }

    // ============================================================
    // BACK BUTTON
    // ============================================================

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (
            ::webView.isInitialized &&
            webView.canGoBack()
        ) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }
}
