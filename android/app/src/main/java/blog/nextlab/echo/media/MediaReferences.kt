package blog.nextlab.echo.media

import blog.nextlab.echo.core.model.Message
import blog.nextlab.echo.core.model.MessageContent
import blog.nextlab.echo.core.model.UserId

data class MediaReference(val id: String, val klass: String = "perm")

/** 受け取った側が、他人のアップロードを自分のものにしてはいけない。Firestore の古いデータには鍵が無い。 */
fun ownedMediaReferences(messages: List<Message>, owner: UserId): List<MediaReference> =
    messages
        .filter { it.senderId == owner }
        .flatMap { message ->
            when (val content = message.content) {
                is MessageContent.Image ->
                    buildList {
                        if (content.mediaKey != null) add(MediaReference(content.mediaId.value))
                        if (content.originalKey != null)
                            content.originalId?.let { add(MediaReference(it.value, "orig")) }
                    }
                is MessageContent.Video ->
                    if (content.mediaKey != null) listOf(MediaReference(content.mediaId.value))
                    else emptyList()
                else -> emptyList()
            }
        }
        .filter { Regex("[0-9a-f]{64}").matches(it.id) }
        .distinct()
