package com.avigad.shiurimbinyamin

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.BitmapFactory
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager

/**
 * שירות קדמי (Foreground) שמחזיק את האפליקציה בחיים בזמן השמעת שיעור:
 * התראה עם כפתורים, מסך נעילה, כפתורי אוזניות/בלוטוס.
 * ההשמעה עצמה נשארת בנגן של האתר; השירות רק מעביר לו פקודות.
 */
class PlaybackService : Service() {

    companion object {
        private const val CH = "playback"
        private const val ID = 7
        private const val A_UPDATE = "update"
        private const val A_CMD = "cmd"

        @Volatile var running = false

        fun update(ctx: Context, playing: Boolean, title: String, sub: String) {
            val i = Intent(ctx, PlaybackService::class.java).setAction(A_UPDATE)
                .putExtra("playing", playing).putExtra("title", title).putExtra("sub", sub)
            try {
                if (running) ctx.startService(i) else ctx.startForegroundService(i)
            } catch (e: Exception) { }
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, PlaybackService::class.java))
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private lateinit var session: MediaSession
    private var wake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null
    private var playing = false
    private var title = ""
    private var sub = ""

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = true
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH, getString(R.string.channel), NotificationManager.IMPORTANCE_LOW).apply {
            setShowBadge(false)
        })
        session = MediaSession(this, "shiurim").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() = send("play")
                override fun onPause() = send("pause")
                override fun onStop() = send("pause")
                override fun onRewind() = send("back")
                override fun onFastForward() = send("fwd")
                override fun onSkipToPrevious() = send("back")
                override fun onSkipToNext() = send("fwd")
            })
            setSessionActivity(openApp())
            isActive = true
        }
        // מתחילים מיד כשירות קדמי, כפי שאנדרואיד דורש
        startFg()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            A_UPDATE -> {
                playing = intent.getBooleanExtra("playing", false)
                title = intent.getStringExtra("title").orEmpty()
                sub = intent.getStringExtra("sub").orEmpty()
                refresh()
            }
            A_CMD -> {
                val c = intent.getStringExtra("c").orEmpty()
                if (c == "close") {
                    send("pause")
                    stopSelf()
                } else send(c)
            }
            else -> refresh()
        }
        return START_NOT_STICKY
    }

    private fun send(c: String) {
        main.post { Player.commands?.invoke(c) }
    }

    private fun refresh() {
        val actions = PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
            PlaybackState.ACTION_REWIND or PlaybackState.ACTION_FAST_FORWARD or
            PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_STOP
        session.setPlaybackState(PlaybackState.Builder()
            .setActions(actions)
            .setState(if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
            .build())
        session.setMetadata(MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, title.ifEmpty { getString(R.string.app_name) })
            .putString(MediaMetadata.METADATA_KEY_ARTIST, "הרב דוד בנימין")
            .putString(MediaMetadata.METADATA_KEY_ALBUM, sub)
            .build())
        locks(playing)
        startFg()
    }

    private fun startFg() {
        val n = build()
        if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        else startForeground(ID, n)
    }

    private fun build(): Notification {
        fun act(icon: Int, label: String, c: String) = Notification.Action.Builder(
            android.graphics.drawable.Icon.createWithResource(this, icon), label, cmd(c)).build()
        return Notification.Builder(this, CH)
            .setSmallIcon(R.drawable.ic_note)
            .setLargeIcon(BitmapFactory.decodeResource(resources, R.mipmap.ic_launcher_fg))
            .setContentTitle(title.ifEmpty { getString(R.string.app_name) })
            .setContentText(sub.ifEmpty { "הרב דוד בנימין" })
            .setContentIntent(openApp())
            .setDeleteIntent(cmd("close"))
            .setOngoing(playing)
            .setShowWhen(false)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setColor(0xFF1D4A3C.toInt())
            .addAction(act(R.drawable.ic_back, "15 שניות אחורה", "back"))
            .addAction(if (playing) act(R.drawable.ic_pause, "השהיה", "pause") else act(R.drawable.ic_play, "השמעה", "play"))
            .addAction(act(R.drawable.ic_fwd, "30 שניות קדימה", "fwd"))
            .addAction(act(R.drawable.ic_close, "סגירה", "close"))
            .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0, 1, 2))
            .build()
    }

    private fun cmd(c: String): PendingIntent = PendingIntent.getService(this, c.hashCode(),
        Intent(this, PlaybackService::class.java).setAction(A_CMD).putExtra("c", c),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun openApp(): PendingIntent = PendingIntent.getActivity(this, 0,
        Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    // נועלים מעבד ו-Wi-Fi רק בזמן השמעה, כדי שהשיעור לא ייקטע כשהמסך כבוי
    private fun locks(on: Boolean) {
        if (on) {
            if (wake == null) wake = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "shiurim:play").apply { setReferenceCounted(false) }
            if (wifi == null) wifi = newWifiLock()
            wake?.acquire(6 * 60 * 60 * 1000L)
            wifi?.acquire()
        } else {
            if (wake?.isHeld == true) wake?.release()
            if (wifi?.isHeld == true) wifi?.release()
        }
    }

    @Suppress("DEPRECATION")
    private fun newWifiLock(): WifiManager.WifiLock = applicationContext.getSystemService(WifiManager::class.java)
        .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "shiurim:play").apply { setReferenceCounted(false) }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // המשתמש סגר את האפליקציה מרשימת האפליקציות האחרונות: מפסיקים
        send("pause")
        stopSelf()
    }

    override fun onDestroy() {
        running = false
        locks(false)
        session.isActive = false
        session.release()
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}
