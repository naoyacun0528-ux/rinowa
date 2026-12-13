package blog.nextlab.echo.backup

object BackupPassword {
    const val hint = "半角8〜16文字で、英字・数字・記号をそれぞれ1文字以上含めてください。"

    fun valid(value: String): Boolean =
        value.length in 8..16 &&
            value.all { it in '!'..'~' } &&
            value.any { it in 'a'..'z' || it in 'A'..'Z' } &&
            value.any { it in '0'..'9' } &&
            value.any { !it.isLetterOrDigit() }

    fun valid(value: CharArray): Boolean =
        value.size in 8..16 &&
            value.all { it in '!'..'~' } &&
            value.any { it in 'a'..'z' || it in 'A'..'Z' } &&
            value.any { it in '0'..'9' } &&
            value.any { !it.isLetterOrDigit() }
}
