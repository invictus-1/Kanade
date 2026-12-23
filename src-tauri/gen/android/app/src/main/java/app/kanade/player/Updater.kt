// SPDX-License-Identifier: GPL-3.0-only
package app.kanade.player

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Updates on the phone, as on Windows (src-tauri/src/update.rs): ask GitHub for Kanade's releases, download the newest
 * APK when asked to, check it against the SHA-256 GitHub gives for it, make sure it is Kanade, the version GitHub
 * named and signed with the same key as this install, and hand it to Android's installer, which asks before it
 * installs. Songs, progress and settings stay. The same as Tenki's.
 *
 * Errors are one of the words src/phone.ts has text for.
 */
class Updater(private val activity: Activity, private val tell: (JSONObject) -> Unit) {
    private val repo = "invictus-1/Kanade"
    private val downloads = "https://github.com/$repo/releases/download/"
    val debug = activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
    // the random part keeps other apps from sending the installer's answer
    private val action = "${activity.packageName}.UPDATE_STATUS.${java.util.UUID.randomUUID()}"
    private val current: String = packageInfo(activity.packageName, 0)?.versionName ?: "0"

    /** Debug builds only: `am start ... --es kanade-update-feed http://127.0.0.1:8765/latest.json` (with
     *  `adb reverse`) tests the whole flow against a local copy of a release. */
    var testFeed: String? = null
        set(v) { if (debug) field = v }

    private class Stop(val word: String) : Exception(word)
    private class Apk(val version: String, val url: String, val size: Long, val sha256: String?)

    @Volatile private var busy = false
    @Volatile private var checking = false
    @Volatile private var found: Apk? = null
    @Volatile private var resumed = true
    private var confirm: Intent? = null
    /** The installation Android is asking about. */
    private var asked = 0
    private var asking = 0
    private val later = android.os.Handler(android.os.Looper.getMainLooper())

    @Synchronized
    fun check() {
        if (checking) return // its answer is for everyone who asked
        if (busy) return error("working", "check") // the page would wait on "Checking…" for good
        busy = true
        checking = true
        found = null
        thread {
            val result = try {
                val (apk, release) = latest()
                found = apk
                JSONObject().put("kind", "checked").put("info", JSONObject().put("current", current)
                    .put("latest", apk?.version ?: current).put("newer", apk != null && newer(apk.version, current))
                    .put("title", release.optString("name")).put("notes", release.optString("body"))
                    .put("page", release.optString("html_url").takeIf { releasePage(it) } ?: "")
                    .put("published", release.optString("published_at")).put("size", apk?.size ?: 0))
            } catch (e: Exception) {
                JSONObject().put("kind", "error").put("why", if (e is Stop) e.word else "github").put("of", "check")
            }
            checking = false
            busy = false
            send(result)
        }
    }

    @Synchronized
    fun install() {
        if (busy) return error("working")
        busy = true
        thread {
            var failure: String? = null
            val file = File(activity.cacheDir, "Kanade-${java.util.UUID.randomUUID()}.apk")
            try {
                // The page remembers a new version from the last time Kanade ran; this doesn't, and looks again.
                val apk = (found ?: latest().first?.also { found = it })?.takeIf { newer(it.version, current) } ?: throw Stop("newest")
                if (apk.size <= 0 || apk.size > 300L shl 20 || apk.sha256?.length != 64) throw Stop("unsigned")
                download(apk, file)
                verify(file, apk.version)
                commit(file, apk)
            } catch (e: Exception) {
                failure = if (e is Stop) e.word else "offline"
            } finally {
                file.delete() // the installer has its own copy
                File(file.path + ".part").delete()
            }
            failure?.let { busy = false; error(it) }
        }
    }

    /** Only Kanade's own release pages, in the browser. */
    fun open(url: String) {
        if (!releasePage(url)) return
        activity.runOnUiThread { try { activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (_: Exception) {} }
    }

    /** Android only lets an app on screen show the installer's question, so it waits for that. */
    fun resumed(yes: Boolean) {
        resumed = yes
        later.removeCallbacksAndMessages(null)
        // Back here without an answer: Android drops its question when Kanade is opened from the home screen,
        // and says nothing. Given up after a moment, so the next try isn't refused.
        if (yes && asked != 0) later.postDelayed({
            val id = asked
            if (id != 0 && resumed) {
                asked = 0
                try { activity.packageManager.packageInstaller.abandonSession(id) } catch (_: Exception) {}
                if (busy) { busy = false; error("cancelled") }
            }
        }, 1500)
        if (yes) confirm?.let { confirm = null; ask(it) }
    }

    fun register() {
        if (Build.VERSION.SDK_INT >= 33) activity.registerReceiver(receiver, IntentFilter(action), Context.RECEIVER_NOT_EXPORTED)
        else @Suppress("UnspecifiedRegisterReceiverFlag") activity.registerReceiver(receiver, IntentFilter(action))
    }
    fun unregister() = try { activity.unregisterReceiver(receiver) } catch (_: Exception) {}

    /** The newest release with a phone file, and what GitHub says about it. A newer one without is for Windows only. */
    private fun latest(): Pair<Apk?, JSONObject> {
        val text = get(testFeed ?: "https://api.github.com/repos/$repo/releases?per_page=30").trim()
        val list = if (text.startsWith("[")) JSONArray(text) else JSONArray().put(JSONObject(text))
        var best: Pair<Apk?, JSONObject> = null to JSONObject()
        var known = false
        for (n in 0 until list.length()) {
            val r = list.getJSONObject(n)
            if (r.optBoolean("draft") || r.optBoolean("prerelease")) continue
            val label = r.optString("tag_name")
            val tag = label.removePrefix("v").removePrefix("V")
            if (!stable(tag) || label !in listOf(tag, "v$tag", "V$tag")) continue
            known = true
            if (best.first?.let { newer(tag, it.version) } == false) continue
            val assets = r.optJSONArray("assets") ?: continue
            for (i in 0 until assets.length()) {
                val a = assets.getJSONObject(i)
                val name = a.optString("name")
                val url = a.optString("browser_download_url")
                if (name == "Kanade-$tag.apk" && allowed(url, label, name)) {
                    best = Apk(tag, url, a.optLong("size"), a.optString("digest").removePrefix("sha256:").lowercase().ifEmpty { null }) to r
                }
            }
        }
        if (!known) throw Stop("github")
        return best
    }

    private fun stable(s: String): Boolean = s.split('.').let { parts ->
        parts.size == 3 && parts.all { it.isNotEmpty() && it.all { c -> c in '0'..'9' } && it.toIntOrNull() != null }
    }

    private fun releasePage(url: String): Boolean {
        val base = "https://github.com/$repo/releases/"
        if (url == base + "latest") return true
        if (!url.startsWith(base + "tag/")) return false
        val tag = url.removePrefix(base + "tag/")
        return stable(if (tag.startsWith("v", ignoreCase = true)) tag.drop(1) else tag)
    }

    private fun allowed(url: String, label: String, name: String): Boolean =
        url == "$downloads$label/$name" || (debug && testFeed != null && runCatching {
            val u = URL(url)
            u.protocol == "http" && u.host == "127.0.0.1" && u.userInfo == null && u.port > 0
        }.getOrDefault(false))

    private fun connect(url: String): HttpURLConnection = (URL(url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 15_000
        readTimeout = 30_000
        setRequestProperty("User-Agent", "Kanade-Android/$current")
        setRequestProperty("Accept", "application/vnd.github+json")
        instanceFollowRedirects = true
    }

    private fun answer(c: HttpURLConnection): Unit = try {
        when (val code = c.responseCode) {
            200 -> Unit
            404 -> throw Stop("none")
            403, 429 -> throw Stop("busy")
            else -> throw Stop(if (code > 0) "github" else "offline")
        }
    } catch (e: java.io.IOException) { throw Stop("offline") }

    private fun get(url: String): String {
        val c = connect(url)
        try {
            answer(c)
            return try { c.inputStream.use { it.readBytes().decodeToString() } } catch (e: java.io.IOException) { throw Stop("offline") }
        } finally { c.disconnect() }
    }

    private fun download(apk: Apk, to: File) {
        val c = connect(apk.url)
        try {
            answer(c)
            val part = File(to.path + ".part")
            val hash = MessageDigest.getInstance("SHA-256")
            var got = 0L
            var shown = -1
            c.inputStream.use { input ->
                val out = try { part.outputStream() } catch (e: java.io.IOException) { throw Stop("save") }
                out.use {
                    val buf = ByteArray(64 * 1024)
                    while (got <= apk.size) {
                        val n = try { input.read(buf) } catch (e: java.io.IOException) { throw Stop("offline") }
                        if (n < 0) break
                        hash.update(buf, 0, n)
                        try { out.write(buf, 0, n) } catch (e: java.io.IOException) { throw Stop("save") }
                        got += n
                        val pct = (got * 100 / apk.size).toInt().coerceAtMost(100)
                        if (pct != shown) { shown = pct; send(JSONObject().put("kind", "progress").put("done", got).put("total", apk.size)) }
                    }
                }
            }
            val digest = hash.digest().joinToString("") { "%02x".format(it) }
            if (got != apk.size || digest != apk.sha256) { part.delete(); throw Stop("damaged") }
            if (!part.renameTo(to)) throw Stop("save")
        } finally { c.disconnect() }
    }

    /** Kanade, the version GitHub named, signed with the key this install was signed with. */
    private fun verify(apk: File, version: String) {
        @Suppress("DEPRECATION")
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
        val theirs = archiveInfo(apk.path, flags) ?: throw Stop("key")
        if (theirs.packageName != activity.packageName || theirs.versionName != version) throw Stop("key")
        val mine = packageInfo(activity.packageName, flags) ?: throw Stop("key")
        @Suppress("DEPRECATION")
        val advances = if (Build.VERSION.SDK_INT >= 28) theirs.longVersionCode > mine.longVersionCode
            else theirs.versionCode > mine.versionCode
        if (!advances || !newer(version, mine.versionName ?: throw Stop("key"))) throw Stop("key")
        if (certs(theirs).isEmpty() || certs(theirs) != certs(mine)) throw Stop("key")
    }

    private fun certs(p: PackageInfo): Set<List<Byte>> =
        if (Build.VERSION.SDK_INT >= 28) p.signingInfo?.apkContentsSigners?.map { it.toByteArray().toList() }?.toSet() ?: emptySet()
        else @Suppress("DEPRECATION") p.signatures?.map { it.toByteArray().toList() }?.toSet() ?: emptySet()

    private fun commit(apk: File, expected: Apk) {
        val installer = activity.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(activity.packageName)
        val id = try { installer.createSession(params) } catch (e: Exception) { throw Stop("install") }
        try {
            installer.openSession(id).use { s ->
                val hash = MessageDigest.getInstance("SHA-256")
                val size = s.openWrite("kanade.apk", 0, expected.size).use { out ->
                    val sent = java.security.DigestInputStream(apk.inputStream(), hash).use { it.copyTo(out) }
                    s.fsync(out)
                    sent
                }
                if (size != expected.size || hash.digest().joinToString("") { "%02x".format(it) } != expected.sha256) {
                    throw Stop("damaged")
                }
                val status = Intent(action).setPackage(activity.packageName)
                val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                s.commit(PendingIntent.getBroadcast(activity, id, status, PendingIntent.FLAG_UPDATE_CURRENT or mutable).intentSender)
            }
            send(JSONObject().put("kind", "installing"))
        } catch (e: Exception) {
            try { installer.abandonSession(id) } catch (_: Exception) {}
            if (e is Stop) throw e
            throw Stop("install")
        }
    }

    /** Android's answer: ask the person to confirm, or say why it did not install. */
    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context, intent: Intent) {
            val id = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, 0)
            when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    @Suppress("DEPRECATION")
                    val question = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                        else intent.getParcelableExtra(Intent.EXTRA_INTENT)
                    if (question != null) { asking = id; if (resumed) ask(question) else confirm = question }
                }
                PackageInstaller.STATUS_SUCCESS -> { asked = 0; busy = false }
                else -> {
                    // Already given up above.
                    if (asked == 0 && !busy) return
                    asked = 0
                    busy = false
                    error(if (status == PackageInstaller.STATUS_FAILURE_ABORTED) "cancelled" else "start")
                }
            }
        }
    }

    private fun ask(i: Intent) = try { asked = asking; activity.startActivity(i) } catch (e: Exception) { asked = 0; busy = false; error("install") }

    private fun error(word: String, of: String = "install") = send(JSONObject().put("kind", "error").put("why", word).put("of", of))

    private fun send(o: JSONObject) = tell(JSONObject().put("kind", "update").put("update", o))

    private fun packageInfo(name: String, flags: Int): PackageInfo? = try {
        if (Build.VERSION.SDK_INT >= 33) activity.packageManager.getPackageInfo(name, PackageManager.PackageInfoFlags.of(flags.toLong()))
        else @Suppress("DEPRECATION") activity.packageManager.getPackageInfo(name, flags)
    } catch (_: Exception) { null }

    private fun archiveInfo(path: String, flags: Int): PackageInfo? =
        if (Build.VERSION.SDK_INT >= 33) activity.packageManager.getPackageArchiveInfo(path, PackageManager.PackageInfoFlags.of(flags.toLong()))
        else @Suppress("DEPRECATION") activity.packageManager.getPackageArchiveInfo(path, flags)

    private fun thread(body: () -> Unit) = Thread(body, "kanade-update").apply { isDaemon = true }.start()

    companion object {
        /** "0.7.10" > "0.7.9": compared number by number. */
        fun newer(a: String, b: String): Boolean {
            val x = a.split('.').map { it.toIntOrNull() ?: 0 }
            val y = b.split('.').map { it.toIntOrNull() ?: 0 }
            for (i in 0 until maxOf(x.size, y.size)) {
                val d = x.getOrElse(i) { 0 } - y.getOrElse(i) { 0 }
                if (d != 0) return d > 0
            }
            return false
        }
    }
}
