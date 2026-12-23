package net.rinowa.app.data

import kotlinx.coroutines.tasks.await
import net.rinowa.app.auth.AuthException
import net.rinowa.app.auth.AuthFailure
import net.rinowa.app.auth.AuthRepository
import net.rinowa.app.auth.GoogleCredentialClient
import net.rinowa.app.backup.BackupRepository
import net.rinowa.app.backup.DriveBackupErasure
import net.rinowa.app.calls.CallSignaling
import net.rinowa.app.crypto.CryptoTransport
import net.rinowa.app.media.MediaStoreClient
import net.rinowa.app.core.model.UserId
import net.rinowa.app.notifications.PushSender
import net.rinowa.app.notifications.PushTokenRegistrar

/**
 * バックエンドを要るものを1つの袋に。
 *
 * このビルドに Firebase の設定があるときだけ存在する（`RinowaApplication` を参照）。
 * 無いことが、Rinowa をオフラインの試作に戻す唯一のスイッチで、設定ファイル無しで
 * ソースを渡された人でもビルドできるのはそのおかげ。
 *
 * DI の枠組みではなく手書きの入れ物にしてある。オブジェクトは7つで寿命は1つ。
 * Hilt はコンパイラプラグインと注釈一式を持ち込んで、この企画にまだ無い問題を解く。
 */
class RinowaServices(
    val auth: AuthRepository,
    val googleCredentials: GoogleCredentialClient,
    val users: UserRepository,
    val conversations: ConversationRepository,
    val messages: MessageRepository,
    val stickers: StickerRepository,
    val feedback: FeedbackRepository,
    val settings: SettingsRepository,
    /**
     * 一覧に出す1行の、この端末の写し。
     *
     * 無くても一覧は出る（Firestore の永続キャッシュから読んで復号する）。あるのは
     * **その復号を毎回やらないため**で、会話が100件あれば描くたびに100回走っていた。
     */
    val messageCache: MessageCache? = null,
    val photos: ProfilePhotos? = null,
    val media: MediaRepository? = null,
    /**
     * 保管庫そのもの。再生用。
     *
     * 動画は取得してから再生するのではなく、範囲要求で読みながら再生する。だから
     * プレイヤーが要るのはリポジトリではなく通信路のほう。EncryptedMediaSource を参照。
     */
    val mediaStore: MediaStoreClient? = null,
    val calls: CallSignaling? = null,
    /** push の窓口が設定されていないビルドでは null。 */
    val push: PushSender? = null,
    /**
     * E2EE の鍵を運ぶもの。Firebase の無いビルドでは null。
     *
     * Firestore のハンドルを配らずここで持つ。生のデータベース参照はどこからでも
     * 書きたくなるが、鍵のコレクションのルールは1つのクラスが所有していて初めて意味を持つ。
     */
    val crypto: CryptoTransport? = null,
    /**
     * 履歴を控え、戻すもの。
     *
     * Firebase も Play Services も無いビルドでは null（控えるものも、置き場所も無い）。
     */
    val backup: BackupRepository? = null,
    /** アカウント削除のとき、ドライブのバックアップを消すもの。ドライブを使わないビルドでは null。 */
    val driveBackups: DriveBackupErasure? = null,
    /** どの画面より長く生きるスコープ。写真や動画の送信など、画面を閉じても続ける仕事に使う。 */
    val background: kotlinx.coroutines.CoroutineScope,
    private val context: android.content.Context? = null,
    private val firestore: com.google.firebase.firestore.FirebaseFirestore? = null,
    private val unregisterPushRemote: (suspend (UserId, String) -> Unit)? = null,
    /** 端末の鍵を開いているエンジン。退会の後始末に使う。 */
    private val engine: suspend (UserId) -> net.rinowa.app.crypto.CryptoEngine? = { null },
) {
    suspend fun registerPushToken(owner: UserId) {
        val ctx = context ?: return
        val db = firestore ?: return
        PushTokenRegistrar.register(ctx, db, owner)
    }

    suspend fun unregisterPushToken(owner: UserId) {
        val ctx = context ?: return
        val remove = unregisterPushRemote ?: return
        PushTokenRegistrar.unregister(ctx) { pushId -> remove(owner, pushId) }
    }

    /**
     * 退会の本人確認の直後に呼ぶ。本人確認をすると、証明から端末の印が消える。
     * その証明は最後の削除のために返し、印を付け直して続きをできるようにする。
     */
    suspend fun prepareDeletion(owner: UserId): Result<String> =
        net.rinowa.app
            .cancellableResult {
                val user = com.google.firebase.auth.FirebaseAuth.getInstance().currentUser
                val fresh = user?.getIdToken(false)?.await()?.token ?: throw AuthException(AuthFailure.Unknown)
                // エンジンが開けないと端末の記録を消せない。アカウントだけ先に消えると、もう誰にも消せなくなる。
                val opened = engine(owner)
                if (opened == null || !opened.canEraseAccountDevices())
                    throw AuthException(AuthFailure.DeviceNotVerified)
                opened.renewSession()
                fresh
            }
            .onFailure { net.rinowa.app.crypto.CryptoProblems.record("account/prepare-deletion", it) }
            .recoverCatching {
                throw it as? AuthException ?: AuthException(AuthFailure.DataNotErased)
            }

    /** ログイン方法を足すと、証明から端末の印が消えることがある。付け直す。 */
    suspend fun renewSession(owner: UserId) {
        net.rinowa.app
            .cancellableResult { engine(owner)?.renewSession() }
            .onFailure { net.rinowa.app.crypto.CryptoProblems.record("account/renew-session", it) }
    }

    /** 端末の記録とアカウント本体を、サーバーで一緒に消す。[reauthenticated] は [prepareDeletion] の返したもの。 */
    suspend fun deleteIdentity(owner: UserId, reauthenticated: String) {
        val opened = engine(owner) ?: throw AuthException(AuthFailure.DeviceNotVerified)
        opened.deleteAccount(reauthenticated)
    }

    /** 退会。サーバーにあるデータを消す。 */
    suspend fun eraseAccountData(owner: UserId): Result<Unit> {
        val db = firestore ?: return Result.success(Unit)
        return net.rinowa.app
            .cancellableResult { AccountDataErasure(db).erase(owner) }
            .onFailure { net.rinowa.app.crypto.CryptoProblems.record("account/erase-data", it) }
            .recoverCatching {
                throw it as? AuthException ?: AuthException(AuthFailure.DataNotErased)
            }
    }

    /** 退会が途中で止まった。端末の記録だけ消えていると誰からも届かないので、登録し直す。 */
    suspend fun restoreAccess(owner: UserId) {
        net.rinowa.app
            .cancellableResult { engine(owner)?.restorePublished() }
            .onFailure { net.rinowa.app.crypto.CryptoProblems.record("account/restore", it) }
    }
}
