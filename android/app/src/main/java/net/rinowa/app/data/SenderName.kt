package net.rinowa.app.data

/** アカウントを消した人の呼び名。一覧・会話・検索で同じ言葉にそろえる。 */
const val WITHDRAWN_USER_NAME = "退会したユーザー"

/**
 * メッセージの送り主の表示名を決める。
 *
 * 退会した人は会話のメンバーから外れるので、名前を引く相手（メンバー）に入らず、プロフィールが
 * 永久に届かない。「まだ読み込めていない」と「もう居ない」を、メンバーかどうかで分ける。
 *
 * @param isMember いまの会話のメンバーか。メンバーならプロフィールはいずれ届くので、それまでは [loadingName] を出す。
 */
internal fun resolveSenderName(
    isOutgoing: Boolean,
    profileName: String?,
    isMember: Boolean,
    loadingName: String,
): String =
    when {
        isOutgoing -> "自分"
        profileName != null -> profileName
        isMember -> loadingName
        else -> WITHDRAWN_USER_NAME
    }
