<?php
/**
 * メディアの窓口で共有する土台。
 *
 * ここに保存されるものは**すべて暗号文**。クライアントが Tink の
 * AES-GCM-HKDF-STREAMING で暗号化してから上げ、鍵は Firestore のメッセージ
 * ドキュメントを通る。あちらのセキュリティルールが、すでに会話の参加者だけに制限して
 * いる。それがアクセス制御の設計そのもので、意図的にそうしている。
 *
 * > HTTP で配るファイルの前にルールエンジンは無い。当てにくい URL は保証ではなく、
 * > 漏れないことへの願望。Firestore のルールは保証。だから保証は、すでに効いている
 * > 場所——鍵——に置いたままにし、この保管庫には鍵無しでは無意味なバイト列だけを置く。
 *
 * はっきり書くべき帰結: **このサーバーを運用する人は、そこにあるものを読めない。**
 * 置き換える前の Firestore Blob より強い（あちらでは写真のバイト列が Firebase の
 * コンソールから読めた）。
 *
 * 現在はメディア鍵も Olm/Megolm の封の中を通る。旧形式のメディア参照には
 * 平文の鍵が残る可能性があり、過去のデータがすべて強化済みとは主張しない。
 *
 * 区分は2つ、寿命も2つ:
 *
 * | 区分   | 中身                     | 保持 |
 * |--------|--------------------------|------|
 * | `perm` | 圧縮版                   | 消すまで |
 * | `orig` | 送信者が選んだオリジナル | ORIG_TTL_DAYS で掃除 |
 *
 * オリジナルがあるのは、「オリジナルを保存」が撮った端末だけでなく**両方**で本当の
 * 選択肢になるため。永久には置かない。クラウドのオブジェクトストレージを使わない
 * 理由が、溜めないことだから。
 */

declare(strict_types=1);

require_once __DIR__ . '/push_auth.php';
require_once __DIR__ . '/media_guard.php';
require_once __DIR__ . '/RequestHeaders.php';

/** どのウェブルートよりも外。ここへはこれらの窓口を通す以外に届かない。 */
const MEDIA_ROOT = '/home/rinowa/rinowa-media';

/** 30日。過ぎるとオリジナルは掃除され、圧縮版だけが残る。 */
const ORIG_TTL_DAYS = 30;

/** 1要求あたりの上限。post_max_size より十分小さくして、PHP 自身に引っかからないように。 */
const MAX_CHUNK_BYTES = 8 * 1024 * 1024;

const MAX_PERM_BYTES = 300 * 1024 * 1024;
const MAX_ORIG_BYTES = 1000 * 1024 * 1024;

/**
 * メディアの id は**暗号文**の SHA-256（小文字16進）。
 *
 * 平文ではなく暗号文を hash するから、サーバーは中身を読めないまま、受け取ったものを
 * 検証できる。平文の検査はクライアント側が別にやる。
 */
function mediaValidId(string $id): bool
{
    return preg_match('/^[0-9a-f]{64}$/', $id) === 1;
}

function mediaClassLimit(string $class): int
{
    return $class === 'orig' ? MAX_ORIG_BYTES : MAX_PERM_BYTES;
}

/** 2段に分ける。10万個のファイルが1つの平らなディレクトリにあるのは間違い。 */
function mediaPath(string $id, string $class): string
{
    return MEDIA_ROOT . '/objects/' . substr($id, 0, 2) . '/' . substr($id, 2, 2) . "/$id.$class";
}

function mediaMetaPath(string $id, string $class): string
{
    return mediaPath($id, $class) . '.json';
}

function mediaPartPath(string $id, string $class): string
{
    return MEDIA_ROOT . '/parts/' . $id . '.' . $class . '.part';
}

function mediaEnsureDirs(string $path): void
{
    $dir = dirname($path);
    if (!is_dir($dir) && !mkdir($dir, 0700, true) && !is_dir($dir)) {
        fail(500, 'storage_unavailable');
    }
}

/**
 * bearer トークン。無ければ 401。
 *
 * どの窓口もサインインを要求する。バイト列がそれ無しに読めるからではない（読めない）。
 * 認証の無いアップロードの窓口は、見つけた人にとっての無料ホスティングだから。
 */
function mediaRequireUid(): string
{
    $token = bearerToken();
    require_once __DIR__ . '/RequestIdentity.php';
    mediaLimited(fn(MediaQuota $quota) => $quota->requestIp(requestClientIp($_SERVER, mediaPolicy()['trusted_proxy_cidrs'] ?? [])));
    // 区間取得などで短時間に何度も来る。有効と確かめた結果を60秒だけ使い回す。
    $uid = verifyIdTokenRecent($token);
    mediaAppCheck();
    mediaLimited(fn(MediaQuota $quota) => $quota->request($uid));
    return $uid;
}

/** 新しいアップロードは会話に結び付ける。読むのは会話の情報だけで、メッセージの文書は読まない。 */
function mediaConversationMember(string $conversation, string $uid): bool {
    if (!preg_match('/^[A-Za-z0-9_-]{1,128}$/D', $conversation)) return false;
    $room = firestoreGet('conversations/' . $conversation, serviceAccessToken());
    return $room !== null && in_array($uid, fieldStringArray($room, 'memberIds'), true);
}
function mediaCanRead(array $metadata, string $uid): bool {
    $room = $metadata['conversation'] ?? null;
    // 古い Android のアップロードは会話に結び付いていない。それでも復号の鍵は参加者にしか渡らない。
    if ($room === null) return true;
    return is_string($room) && (($metadata['uid'] ?? '') === $uid || mediaConversationMember($room, $uid));
}

/** 呼ぶ側で参加者かどうかを確かめておくこと。持ち主を推測したり差し替えたりしない。 */
function mediaBindOwned(string $id, string $class, string $uid, string $conversation): string {
    $path = mediaPath($id, $class);
    if (!is_file($path)) return 'missing';
    $metaPath = mediaMetaPath($id, $class);
    $metadata = is_file($metaPath) ? json_decode((string)file_get_contents($metaPath), true) : null;
    if (!is_array($metadata) || !is_string($metadata['uid'] ?? null) || $metadata['uid'] !== $uid) return 'not_owner';
    $existing = $metadata['conversation'] ?? null;
    if ($existing !== null) return $existing === $conversation ? 'already_bound' : 'conflict';
    $metadata['conversation'] = $conversation;
    $writing = $metaPath . '.writing';
    if (file_put_contents($writing, json_encode($metadata, JSON_THROW_ON_ERROR), LOCK_EX) === false || !rename($writing, $metaPath)) fail(500, 'metadata_failed');
    @chmod($metaPath, 0600);
    return 'bound';
}

/** 掃除がまだ走っていなくても原本は期限で切れる。付帯情報で寿命を縮めることはできても、延ばすことはできない。 */
function mediaOriginalExpiry(string $path, ?array $metadata): int {
    $expiry = (int)filemtime($path) + ORIG_TTL_DAYS * 86400;
    $declared = $metadata['expiresAt'] ?? null;
    return is_int($declared) && $declared > 0 ? min($expiry, $declared) : $expiry;
}

/** 掃除は定期の CLI 実行が本命。要求のついでに行う掃除は予備。 */
function mediaMaybeSweep(): void
{
    if (random_int(1, 50) !== 1) return;
    mediaSweep();
}

function mediaSweep(): int
{
    $removed = 0; $now = time();
    $objects = MEDIA_ROOT . '/objects';
    if (is_dir($objects)) foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($objects, FilesystemIterator::SKIP_DOTS)) as $file) {
        if (!$file->isFile() || !preg_match('/^([0-9a-f]{64})\.orig$/', $file->getFilename(), $match)) continue;
        $metadata = is_file($file->getPathname() . '.json') ? json_decode((string)file_get_contents($file->getPathname() . '.json'), true) : null;
        if (mediaOriginalExpiry($file->getPathname(), is_array($metadata) ? $metadata : null) > $now) continue;
        $lock = mediaObjectLock($match[1], 'orig', false);
        if ($lock === null) continue;
        try {
            $path = $file->getPathname(); clearstatcache(true, $path);
            $metadata = is_file($path . '.json') ? json_decode((string)file_get_contents($path . '.json'), true) : null;
            if (is_file($path) && mediaOriginalExpiry($path, is_array($metadata) ? $metadata : null) <= $now && unlink($path)) {
                @unlink($path . '.json'); mediaGuard()->release($match[1] . '.orig'); $removed++;
            }
        } finally { flock($lock, LOCK_UN); fclose($lock); }
    }
    foreach (glob(MEDIA_ROOT . '/parts/*.part') ?: [] as $part) {
        if (!preg_match('/^([0-9a-f]{64})\.(perm|orig)\.part$/', basename($part), $match)) continue;
        if ($now - (int)@filemtime($part) <= 86400) continue;
        $lock = mediaObjectLock($match[1], $match[2], false);
        if ($lock === null) continue;
        try {
            clearstatcache(true, $part);
            if (is_file($part) && $now - (int)filemtime($part) > 86400 && unlink($part)) {
                @unlink($part . '.json'); mediaGuard()->release($match[1] . '.' . $match[2]); $removed++;
            }
        } finally { flock($lock, LOCK_UN); fclose($lock); }
    }
    mediaGuard()->prune();
    return $removed;
}
