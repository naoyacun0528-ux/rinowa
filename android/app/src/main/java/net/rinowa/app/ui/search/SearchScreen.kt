package net.rinowa.app.ui.search

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import net.rinowa.app.data.RinowaServices
import net.rinowa.app.core.designsystem.RinowaDimens
import net.rinowa.app.core.designsystem.RinowaTheme
import net.rinowa.app.core.haptics.HapticToken
import net.rinowa.app.core.haptics.LocalRinowaHaptics
import net.rinowa.app.core.model.Conversation
import net.rinowa.app.core.model.ConversationId
import net.rinowa.app.core.model.UserId
import net.rinowa.app.core.model.UserProfile
import net.rinowa.app.data.MessageSearchIndex
import net.rinowa.app.data.SearchRow
import net.rinowa.app.ui.common.Avatar
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.withContext

/** 検索から開いたトークで、どの行のどの語にマーカーを引くか。 */
data class SearchMark(val messageId: String, val query: String)

val LocalSearchMark = compositionLocalOf<SearchMark?> { null }

/** 語に重ねるマーカー。明るい配色でも暗い配色でも同じ色にして、「当たった所」と分かるようにする。 */
val SearchMarkStyle = SpanStyle(background = Color(0xFFFFE066), color = Color(0xFF24372D))

fun marked(text: String, query: String): AnnotatedString = buildAnnotatedString {
    append(text)
    SearchText.ranges(text, query).forEach { addStyle(SearchMarkStyle, it.first, it.last + 1) }
}

enum class SearchTab(val label: String) {
    All("すべて"),
    Talks("トーク"),
    Messages("メッセージ"),
    Friends("友だち"),
}

/** 検索画面の状態。結果からトークへ行って戻っても残るよう、画面の外で持つ。 */
@Stable
class SearchSession {
    var query by mutableStateOf("")
    var tab by mutableStateOf(SearchTab.All)
    /** メッセージの一覧を開いている会話。 */
    var expanded by mutableStateOf<ConversationId?>(null)

    fun reset() {
        query = ""
        tab = SearchTab.All
        expanded = null
    }
}

private class MessageGroup(val conversation: Conversation, val hits: List<SearchRow>)

private class Results(
    val talks: List<Conversation> = emptyList(),
    val groups: List<MessageGroup> = emptyList(),
    val friends: List<Conversation> = emptyList(),
)

@Composable
fun SearchScreen(
    session: SearchSession,
    services: RinowaServices,
    me: UserId,
    conversations: List<Conversation>,
    onBack: () -> Unit,
    onOpenConversation: (Conversation) -> Unit,
    onOpenMessage: (Conversation, SearchMark) -> Unit,
) {
    val colors = RinowaTheme.colors
    val haptics = LocalRinowaHaptics.current
    val context = LocalContext.current
    val index = remember(me) { MessageSearchIndex(context.applicationContext, me) }
    val rows = remember(me) { mutableStateMapOf<ConversationId, List<SearchRow>>() }
    var updating by remember(me) { mutableStateOf(true) }

    val ids = conversations.map { it.id }
    LaunchedEffect(me, ids) {
        updating = true
        // 先に端末の控えで引けるようにして、新着はそのあと足す。
        ids.forEach { rows[it] = index.stored(it) }
        ids.forEach { rows[it] = index.refresh(it, services.messages) }
        updating = false
        index.trim()
    }

    val profiles by
        produceState(emptyMap<UserId, UserProfile>(), ids) {
            val members = conversations.flatMap { it.memberIds }.distinct()
            value = value + services.users.cachedProfiles(members)
            value = value + services.users.profiles(members)
        }

    val results by
        produceState(Results(), conversations) {
            snapshotFlow { session.query to rows.toMap() }
                .collectLatest { (query, byConversation) ->
                    val word = query.trim()
                    if (word.isEmpty()) {
                        value = Results()
                        return@collectLatest
                    }
                    delay(120)
                    value =
                        withContext(Dispatchers.Default) {
                            val named = conversations.filter { SearchText.ranges(it.title, word).isNotEmpty() }
                            Results(
                                talks = named,
                                friends = named.filter { !it.isGroup && it.memberIds.any { id -> id != me } },
                                groups =
                                    conversations
                                        .mapNotNull { conversation ->
                                            val hits =
                                                byConversation[conversation.id]
                                                    .orEmpty()
                                                    .filter { SearchText.ranges(it.text, word).isNotEmpty() }
                                                    .sortedByDescending { it.sentAt }
                                            if (hits.isEmpty()) null else MessageGroup(conversation, hits)
                                        }
                                        .sortedByDescending { it.hits.first().sentAt },
                            )
                        }
                }
        }

    @Composable
    fun photoOf(user: UserId?): ImageBitmap? {
        val photos = services.photos ?: return null
        val profile = profiles[user] ?: return null
        photos.revision
        LaunchedEffect(profile.id, profile.photoHash) { photos.fetch(profile.id, profile.photoHash) }
        return photos.photo(profile.id, profile.photoHash)
    }

    fun peerOf(conversation: Conversation) =
        if (conversation.isGroup) null else conversation.memberIds.firstOrNull { it != me }

    val expanded = results.groups.firstOrNull { it.conversation.id == session.expanded }
    BackHandler(enabled = session.expanded != null) { session.expanded = null }

    Column(Modifier.fillMaxSize().background(colors.background).statusBarsPadding().imePadding()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth().padding(start = 6.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
        ) {
            Box(
                modifier =
                    Modifier.size(RinowaDimens.touchTarget)
                        .clip(CircleShape)
                        .clickable {
                            if (session.expanded != null) session.expanded = null else onBack()
                        }
                        .semantics { contentDescription = "戻る" },
                contentAlignment = Alignment.Center,
            ) {
                Canvas(Modifier.size(20.dp)) {
                    val w = size.width
                    val line = 2.dp.toPx()
                    drawLine(colors.textPrimary, Offset(w * 0.66f, w * 0.14f), Offset(w * 0.30f, w * 0.5f), line, StrokeCap.Round)
                    drawLine(colors.textPrimary, Offset(w * 0.30f, w * 0.5f), Offset(w * 0.66f, w * 0.86f), line, StrokeCap.Round)
                }
            }
            val focus = remember { FocusRequester() }
            val focusManager = LocalFocusManager.current
            LaunchedEffect(Unit) { if (session.query.isEmpty()) focus.requestFocus() }
            Box(
                modifier =
                    Modifier.weight(1f)
                        .clip(RoundedCornerShape(22.dp))
                        .background(colors.surfaceSunken)
                        .padding(horizontal = 16.dp, vertical = 11.dp)
            ) {
                if (session.query.isEmpty())
                    Text("検索", style = RinowaTheme.type.messageBody, color = colors.textTertiary)
                BasicTextField(
                    value = session.query,
                    onValueChange = {
                        session.query = it
                        session.expanded = null
                    },
                    singleLine = true,
                    textStyle = RinowaTheme.type.messageBody.copy(color = colors.textPrimary),
                    cursorBrush = SolidColor(colors.accent),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { focusManager.clearFocus() }),
                    modifier = Modifier.fillMaxWidth().focusRequester(focus),
                )
            }
        }

        if (expanded == null) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 2.dp),
            ) {
                SearchTab.entries.forEach { tab ->
                    val selected = tab == session.tab
                    Text(
                        tab.label,
                        style = RinowaTheme.type.labelSmall,
                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
                        color = if (selected) colors.accent else colors.textSecondary,
                        modifier =
                            Modifier.clip(RoundedCornerShape(16.dp))
                                .background(if (selected) colors.surfaceSunken else Color.Transparent)
                                .clickable {
                                    haptics.perform(HapticToken.Navigation)
                                    session.tab = tab
                                }
                                .padding(horizontal = 12.dp, vertical = 8.dp),
                    )
                }
            }
        }

        LazyColumn(Modifier.weight(1f).fillMaxWidth().navigationBarsPadding()) {
            when {
                session.query.isBlank() ->
                    note("トーク名、メッセージ、友だちの名前で探せます")

                expanded != null -> {
                    header("${expanded.conversation.title}・${expanded.hits.size}件")
                    items(expanded.hits, key = { it.id }) { hit ->
                        val sender = UserId(hit.sender)
                        val name =
                            net.rinowa.app.data.resolveSenderName(
                                isOutgoing = sender == me,
                                profileName = profiles[sender]?.displayName,
                                isMember = sender in expanded.conversation.memberIds,
                                loadingName = "…",
                            )
                        ResultRow(
                            title = name,
                            seed = sender.value.hashCode(),
                            photo = photoOf(sender),
                            date = searchDate(hit.sentAt),
                            detail = marked(hit.text, session.query),
                            detailLines = 3,
                        ) {
                            haptics.perform(HapticToken.Navigation)
                            onOpenMessage(expanded.conversation, SearchMark(hit.id, session.query))
                        }
                    }
                }

                else -> {
                    val all = session.tab == SearchTab.All
                    var shown = 0
                    if (all || session.tab == SearchTab.Talks) {
                        shown += results.talks.size
                        if (all && results.talks.isNotEmpty()) header("トーク")
                        items(results.talks, key = { "talk:${it.id.value}" }) { conversation ->
                            ResultRow(
                                title = conversation.title,
                                seed = conversation.avatarSeed,
                                photo = photoOf(peerOf(conversation)),
                                titleQuery = session.query,
                            ) {
                                haptics.perform(HapticToken.Navigation)
                                onOpenConversation(conversation)
                            }
                        }
                    }
                    if (all || session.tab == SearchTab.Messages) {
                        shown += results.groups.size
                        if (all && results.groups.isNotEmpty()) header("メッセージ")
                        items(results.groups, key = { "message:${it.conversation.id.value}" }) { group ->
                            val newest = group.hits.first()
                            ResultRow(
                                title = group.conversation.title,
                                seed = group.conversation.avatarSeed,
                                photo = photoOf(peerOf(group.conversation)),
                                date = searchDate(newest.sentAt),
                                detail =
                                    if (group.hits.size > 1) AnnotatedString("${group.hits.size}件のメッセージ")
                                    else marked(SearchText.snippet(newest.text, session.query), session.query),
                            ) {
                                haptics.perform(HapticToken.Navigation)
                                session.expanded = group.conversation.id
                            }
                        }
                    }
                    if (all || session.tab == SearchTab.Friends) {
                        shown += results.friends.size
                        if (all && results.friends.isNotEmpty()) header("友だち")
                        items(results.friends, key = { "friend:${it.id.value}" }) { conversation ->
                            ResultRow(
                                title = conversation.title,
                                seed = conversation.avatarSeed,
                                photo = photoOf(peerOf(conversation)),
                                titleQuery = session.query,
                            ) {
                                haptics.perform(HapticToken.Navigation)
                                onOpenConversation(conversation)
                            }
                        }
                    }
                    if (shown == 0) note(if (updating) "探しています…" else "見つかりませんでした")
                }
            }
        }
    }
}

private fun LazyListScope.note(text: String) = item {
    Text(
        text,
        style = RinowaTheme.type.listPreview,
        color = RinowaTheme.colors.textTertiary,
        modifier = Modifier.padding(horizontal = 24.dp, vertical = 28.dp),
    )
}

private fun LazyListScope.header(text: String) = item {
    Text(
        text,
        style = RinowaTheme.type.labelSmall,
        color = RinowaTheme.colors.textSecondary,
        modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 18.dp, bottom = 6.dp),
    )
}

@Composable
private fun ResultRow(
    title: String,
    seed: Int,
    photo: ImageBitmap?,
    date: String? = null,
    detail: AnnotatedString? = null,
    detailLines: Int = 1,
    titleQuery: String? = null,
    onClick: () -> Unit,
) {
    val colors = RinowaTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier =
            Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 10.dp),
    ) {
        Avatar(title = title, seed = seed, size = 44.dp, photo = photo)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = if (titleQuery == null) AnnotatedString(title) else marked(title, titleQuery),
                    style = RinowaTheme.type.listName,
                    color = colors.textPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (date != null) {
                    Spacer(Modifier.width(8.dp))
                    Text(date, style = RinowaTheme.type.messageMeta, color = colors.textTertiary)
                }
            }
            if (detail != null) {
                Text(
                    text = detail,
                    style = RinowaTheme.type.listPreview,
                    color = colors.textSecondary,
                    maxLines = detailLines,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

private fun searchDate(at: Long): String {
    val now = Calendar.getInstance()
    val then = Calendar.getInstance().apply { timeInMillis = at }
    val sameYear = now.get(Calendar.YEAR) == then.get(Calendar.YEAR)
    val pattern =
        when {
            sameYear && now.get(Calendar.DAY_OF_YEAR) == then.get(Calendar.DAY_OF_YEAR) -> "H:mm"
            sameYear -> "M/d"
            else -> "yyyy/M/d"
        }
    return SimpleDateFormat(pattern, Locale.JAPAN).format(Date(at))
}
