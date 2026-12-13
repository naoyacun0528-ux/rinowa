package blog.nextlab.echo.data

/** 空き容量に応じたこの上限を使うのは、使い捨ての写真・動画の写しだけ。 */
internal fun mediaCacheBytes(total: Long, available: Long): Long {
    val mb = 1024L * 1024
    val free = available.coerceAtLeast(0)
    val base =
        when {
            free < 1024 * mb -> 0L
            free < 8 * 1024 * mb -> 30 * mb
            free < 32 * 1024 * mb -> 60 * mb
            else -> 200 * mb
        }
    return minOf(base, free / 20, if (total > 0) total / 100 else base)
}
