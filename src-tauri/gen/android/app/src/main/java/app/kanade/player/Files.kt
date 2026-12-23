// SPDX-License-Identifier: GPL-3.0-only
package app.kanade.player

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import org.json.JSONObject
import java.io.File
import java.io.InputStream
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Kanade's own files on the phone. Songs are copied into one folder of the app's, which needs no permission and
 * keeps working when the original goes; the piano comes out of the app itself, since the sampler reads real files.
 */
class Files(private val activity: ComponentActivity, private val tell: (JSONObject) -> Unit) {
    val songs = File(activity.filesDir, "Songs").apply { mkdirs() }
    private val piano = File(activity.filesDir, "piano")
    private val full = File(activity.filesDir, "piano-full")
    /** One thing at a time, in the order asked for. */
    private val work = Executors.newSingleThreadExecutor { Thread(it, "kanade-files").apply { isDaemon = true } }
    /** Other apps are asked from here, so one that never answers holds nothing up for long. */
    private val asking = Executors.newCachedThreadPool { Thread(it, "kanade-asking").apply { isDaemon = true } }
    private var opened = ""
    private var early: JSONObject? = null
    private var pageAsked = false

    private val songPicker = activity.registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty()) copy(uris, false)
    }
    private val folderPicker = activity.registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) work.execute {
            tell(news("copying"))
            val jobs = try { within(180) { inside(uri) } } catch (_: Exception) { null }
            if (jobs == null) tell(news("added").put("added", 0).put("had", 0).put("not", 0).put("unread", 1).put("full", false))
            else copyNow(jobs, false)
        }
    }

    // ---------- the piano ----------

    /** The first start of a version with a new piano takes it out of the app. `ready` is written last. */
    fun unpack() {
        val assets = activity.assets
        val version = try { assets.open("piano/version.txt").use { it.readBytes().decodeToString() } } catch (_: Exception) { return }
        giveFirstSong()
        if (File(piano, "ready").let { it.isFile && it.readText() == version }) return
        full.delete()
        // Off this version's piano before anything else, so a half one is never taken for a whole one.
        File(piano, "ready").delete()
        work.execute {
            val part = File(activity.filesDir, "piano.part")
            try {
                part.deleteRecursively()
                val to = File(part, "samples").apply { mkdirs() }
                for (name in listOf("piano.sfz", "README.txt")) take("piano/$name", File(part, name))
                for (name in assets.list("piano/samples").orEmpty()) take("piano/samples/$name", File(to, name))
                piano.deleteRecursively()
                if (!part.renameTo(piano)) throw java.io.IOException("rename")
                File(piano, "ready").writeText(version)
            } catch (_: Exception) {
                part.deleteRecursively()
                full.writeText("full") // src-tauri/src/phone.rs says so when the piano is asked for
            }
        }
    }

    private fun take(asset: String, to: File) {
        activity.assets.open(asset).use { input -> to.outputStream().use { input.copyTo(it, 256 * 1024) } }
    }

    /** The song that comes with Kanade, once: it can be deleted like any other. */
    private fun giveFirstSong() {
        val given = File(activity.filesDir, "song-given")
        if (given.exists()) return
        try {
            for (name in activity.assets.list("songs").orEmpty()) take("songs/$name", File(songs, name))
            given.writeText("1")
        } catch (_: Exception) {}
    }

    // ---------- adding songs ----------

    /** A file to copy: where from, its name if it is known already, and the folder inside Songs it goes to. */
    private class Job(val uri: Uri, val name: String?, val folder: String)

    // Phones rarely know what a .mid is, and many call it something else, so every file can be picked.
    fun pickSongs() = try { songPicker.launch(arrayOf("*/*")) } catch (_: Exception) { tell(news("nopicker")) }
    fun pickFolder() = try { folderPicker.launch(null) } catch (_: Exception) { tell(news("nopicker")) }

    /** "Open with" and "Share" from another app. One song opens at once; several are added. */
    fun opened(intent: Intent?) {
        // Kanade picked from the recent apps gets the old intent again.
        if (intent != null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        val uris = when (intent?.action) {
            Intent.ACTION_VIEW -> listOfNotNull(intent.data)
            Intent.ACTION_SEND -> listOfNotNull(stream(intent))
            Intent.ACTION_SEND_MULTIPLE -> streams(intent)
            else -> return
        // Only what another app hands over: never a path, which could name a file of Kanade's own.
        }.filter { it.scheme == "content" && it.authority?.startsWith(activity.packageName) != true }.take(MOST)
        if (uris.isNotEmpty()) copy(uris, uris.size == 1)
    }

    @Suppress("DEPRECATION")
    private fun stream(i: Intent): Uri? = try {
        if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else i.getParcelableExtra(Intent.EXTRA_STREAM)
    } catch (_: Exception) { null }

    @Suppress("DEPRECATION")
    private fun streams(i: Intent): List<Uri> = try {
        (if (Build.VERSION.SDK_INT >= 33) i.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) else i.getParcelableArrayListExtra(Intent.EXTRA_STREAM)).orEmpty()
    } catch (_: Exception) { emptyList() }

    @Synchronized fun takeOpened(): String {
        pageAsked = true
        early?.let { early = null; tell(it) }
        return opened.also { opened = "" }
    }

    /** The page may not be there yet: then it asks for the song when it is. */
    @Synchronized private fun open(path: String) {
        if (pageAsked) tell(news("open").put("path", path)) else opened = path
    }

    /** The same for what became of the songs, which is known long before the page is there if one is damaged. */
    @Synchronized private fun done(news: JSONObject) { if (pageAsked) tell(news) else early = news }

    private fun copy(uris: List<Uri>, openIt: Boolean) = work.execute {
        if (!openIt) tell(news("copying"))
        copyNow(uris.map { Job(it, null, "") }, openIt)
    }

    private fun <T> within(seconds: Long, body: () -> T): T {
        val answer = asking.submit(body)
        try { return answer.get(seconds, TimeUnit.SECONDS) }
        catch (e: TimeoutException) { answer.cancel(true); throw Slow() }
        catch (e: ExecutionException) { throw (e.cause as? Exception) ?: e }
    }
    private class Slow : java.io.IOException("slow")

    private fun copyNow(jobs: List<Job>, openIt: Boolean) {
        var added = 0; var had = 0; var not = 0; var unread = 0; var slow = 0; var last: File? = null; var noRoom = false
        for ((n, j) in jobs.withIndex()) {
            // An app that doesn't answer isn't asked for every one of its files.
            if (slow == 3) { unread += jobs.size - n; break }
            val bytes = try { within(60) { activity.contentResolver.openInputStream(j.uri)!!.use { read(it) } } }
                catch (e: Exception) { if (e is Slow) slow++; unread++; continue }
            try {
                if (bytes == null || !isMidi(bytes)) { not++; continue }
                val folder = File(songs, j.folder).apply { mkdirs() }
                val (file, known) = placeFor(folder, songName(j.name ?: within(20) { nameOf(j.uri) }), bytes)
                if (known) had++ else {
                    val part = File(activity.cacheDir, "song.part")
                    part.writeBytes(bytes)
                    if (!part.renameTo(file)) throw java.io.IOException("rename")
                    added++
                }
                last = file
            } catch (_: java.io.IOException) {
                if (activity.filesDir.usableSpace < 5 shl 20) { noRoom = true; break }
                not++
            } catch (_: Exception) { not++ }
        }
        if (openIt && last != null) open(last.path)
        else done(news("added").put("added", added).put("had", had).put("not", not).put("unread", unread).put("full", noRoom))
    }

    private fun read(input: InputStream): ByteArray? {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buf)
            if (n < 0) return out.toByteArray()
            out.write(buf, 0, n)
            // Songs are far smaller: a film picked by mistake isn't read to its end.
            if (out.size() > LARGEST) return null
        }
    }

    private fun isMidi(b: ByteArray): Boolean {
        if (b.size < 14) return false
        fun at(i: Int) = String(b, i, 4, Charsets.ISO_8859_1)
        return at(0) == "MThd" || (at(0) == "RIFF" && at(8) == "RMID")
    }

    /** The same song again keeps its place; another one of the same name gets a number. */
    private fun placeFor(folder: File, name: String, bytes: ByteArray): Pair<File, Boolean> {
        val dot = name.lastIndexOf('.')
        for (n in 1..999) {
            val f = File(folder, if (n == 1) name else "${name.take(dot)} ($n)${name.substring(dot)}")
            if (!f.exists()) return f to false
            if (f.length() == bytes.size.toLong() && f.readBytes().contentEquals(bytes)) return f to true
        }
        throw Exception("too many")
    }

    private fun nameOf(uri: Uri): String = try {
        activity.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
            ?.use { if (it.moveToFirst()) it.getString(0) else null }
    } catch (_: Exception) { null } ?: "Song"

    private fun songName(given: String): String {
        val name = plain(given)
        val ending = Regex("\\.(mid|midi|kar)$", RegexOption.IGNORE_CASE).find(name)?.value ?: ".mid"
        return short(name.removeSuffix(ending).ifBlank { "Song" }, 180) + ending
    }

    /** A name another app gave, safe as one file's name: no folders, nothing hidden. */
    private fun plain(s: String) = s.map { if (it < ' ' || it in "/\\:*?\"<>|\u007f") ' ' else it }.joinToString("").trim().trimStart('.').trim()

    /** File names may be 255 bytes long, and a kanji takes three. */
    private fun short(s: String, bytes: Int): String {
        // No name is this long: a much longer one would keep the loop busy for minutes.
        var out = s.take(200)
        while (out.toByteArray().size > bytes) out = out.dropLast(if (out.length > 1 && out.last().isLowSurrogate()) 2 else 1)
        return out.trim()
    }

    /** The MIDI files in a picked folder and its folders, which stay folders in the library. */
    private fun inside(tree: Uri): List<Job> {
        val out = ArrayList<Job>()
        val cr = activity.contentResolver
        val columns = arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE)
        val seen = HashSet<String>()
        fun walk(id: String, folder: String, depth: Int) {
            if (depth > 8 || !seen.add(id) || seen.size > MOST) return
            val below = ArrayList<Pair<String, String>>()
            cr.query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, id), columns, null, null, null)?.use { c ->
                while (c.moveToNext() && out.size < MOST) {
                    val name = c.getString(1) ?: continue
                    if (c.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) below.add(c.getString(0) to name)
                    else if (Regex("\\.(mid|midi|kar)$", RegexOption.IGNORE_CASE).containsMatchIn(name)) out.add(Job(DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0)), name, folder))
                }
            }
            for ((child, name) in below) walk(child, folder + "/" + short(plain(name), 120).ifBlank { "Folder" }, depth + 1)
        }
        val root = DocumentsContract.getTreeDocumentId(tree)
        val top = cr.query(DocumentsContract.buildDocumentUriUsingTree(tree, root), columns, null, null, null)?.use { if (it.moveToFirst()) it.getString(1) else null }
        walk(root, short(plain(top ?: "Songs"), 120).ifBlank { "Songs" }, 0)
        return out
    }

    // ---------- removing ----------

    fun remove(path: String): Boolean {
        val inside = songs.canonicalFile
        val f = File(path).canonicalFile
        // Only something in Songs, never Songs itself.
        if (f == inside || !f.path.startsWith(inside.path + "/")) return false
        f.deleteRecursively()
        // Folders left empty go too.
        var up = f.parentFile
        while (up != null && up != inside && up.path.startsWith(inside.path) && up.list()?.isEmpty() == true) { up.delete(); up = up.parentFile }
        return !f.exists()
    }

    private fun news(kind: String) = JSONObject().put("kind", kind)

    private companion object {
        const val MOST = 5000
        const val LARGEST = 20 shl 20
    }
}
