package blog.nextlab.echo.calls

/** 元の縦横比を保ち、長辺は1280pxまで。大きさは符号化しやすい値にそろえる。 */
internal fun screenCaptureSize(width: Int, height: Int): Pair<Int, Int> {
    require(width > 0 && height > 0)
    val scale = minOf(1.0, 1280.0 / maxOf(width, height))
    return maxOf(2, (width * scale).toInt() / 2 * 2) to maxOf(2, (height * scale).toInt() / 2 * 2)
}
