package blog.nextlab.echo.data

/** 読む前に取り消されたものは、あとのメッセージを読んでも、取り消しがあったと分からないままにする。 */
fun retractionVisible(
    owner: String,
    sender: String,
    seenBy: List<String>?,
    locallySeen: Boolean,
): Boolean =
    seenBy == null ||
        if (owner == sender) seenBy.any { it != owner } else owner in seenBy || locallySeen
