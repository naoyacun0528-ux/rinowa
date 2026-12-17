package net.rinowa.app.ui.security

import net.rinowa.app.core.model.UserId

/** サインイン後に出す画面。 */
internal enum class DeviceEntry {
    /** 確認済みかどうかを、まだ調べている。会話は何も出さない。 */
    Checking,
    /** メールの認証コードが要る。 */
    Verify,
    /** アプリに入ってよい。 */
    Enter,
}

/**
 * この端末を [owner] のアプリに入れてよいか。
 *
 * 「確認が要る」と分かっていないことは、「入ってよい」ではない。サーバーの返事が来る前に一覧を出すと、 確認前の端末に相手の名前が見える。
 *
 * [rememberedTrust] は、この端末に残っている確認済みの記録。ある端末は返事を待たずに入れる（起動を遅くしない）。
 */
internal fun deviceEntry(
    owner: UserId,
    gateOwner: UserId?,
    admitted: UserId?,
    rememberedTrust: Boolean,
): DeviceEntry =
    when {
        gateOwner == owner -> DeviceEntry.Verify
        admitted == owner || rememberedTrust -> DeviceEntry.Enter
        else -> DeviceEntry.Checking
    }
