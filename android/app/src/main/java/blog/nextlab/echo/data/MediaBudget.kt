package blog.nextlab.echo.data

import android.content.Context
import android.os.StatFs
import java.io.File

/**
 * 再取得できる写真・動画の複製だけを整理する。 現在の置き場所はfilesDir/media。保存場所の変更は行わず、OS任せでなく容量を制限する。
 * 総容量と空きを読む。空き1GB未満は0、8GB未満は30MB、32GB未満は60MB、以上は200MB。 さらに総容量の1%、空きの5%以内に制限。使用中・直近2分・作業中のファイルは守る。
 * メッセージ、鍵、バックアップ、元の写真は整理対象に含めない。
 */
object MediaBudget {

    private const val MB = 1024L * 1024L

    fun bytesFor(context: Context): Long {
        // swallow-ok: If storage statistics are unavailable, keep the conservative 60MB budget.
        return runCatching {
                val stat = StatFs(context.filesDir.absolutePath)
                mediaCacheBytes(stat.totalBytes, stat.availableBytes)
            }
            .getOrDefault(60 * MB)
    }

    /**
     * 予算を超えた分を、最後に開いたのが古いものから捨てる。
     *
     * **最後に開いた順**であって、届いた順ではない。古い写真でも、さっき見返した ものはまた見る。届いた順で捨てると、遡って見ていた会話の写真から消える。
     */
    fun prune(
        directory: File,
        budget: Long,
        protectedNames: Set<String> = emptySet(),
        now: Long = System.currentTimeMillis(),
    ) {
        if (!directory.isDirectory) return

        // 使用中の作業ファイルは守り、強制終了で残った古い一時ファイルだけ回収する。
        directory
            .listFiles()
            .orEmpty()
            .filter {
                it.isFile &&
                    !it.name.matches(Regex("[0-9a-f]{64}")) &&
                    it.name !in protectedNames &&
                    now - it.lastModified() > 24 * 60 * 60_000L
            }
            .forEach { it.delete() }
        val files =
            directory.listFiles().orEmpty().filter {
                it.isFile && it.name.matches(Regex("[0-9a-f]{64}"))
            }
        var total = files.sumOf { it.length() }
        if (total <= budget) return

        // 予算が 0 のときは全部消える。それが意図した動き。
        files
            .sortedBy { it.lastModified() }
            .forEach { file ->
                if (total <= budget) return
                if (file.name in protectedNames || now - file.lastModified() < 120_000)
                    return@forEach
                val size = file.length()
                if (file.delete()) total -= size
            }
    }
}
