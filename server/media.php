<?php
/**
 * アップロード。再開できる分割で。
 *
 *   POST media.php?id=<sha256>&class=perm|orig&offset=<bytes>[&final=1]
 *   Authorization: Bearer <firebase id token>
 *   body: この分割ぶんの生バイト
 *
 * 続きがある間は `{"received":<n>}`、組み上がったファイルを検証して所定の場所へ移したら
 * `{"stored":true}` を返す。
 *
 * 1回の POST にしない理由。200MB の動画をモバイル回線で送れば必ず途切れる。1回の
 * POST だと復帰は最初からやり直すしかなく、エレベーターに乗るたびに 200MB を送り直す
 * 機能は二度と使われない。クライアントは数MBずつ送り、失敗したらどこまで届いたかを聞く。
 *
 * `offset` はサーバーがすでに持っている量と一致していなければならない。これは seek では
 * なく、クライアントが「こう思っている」と申告するもの。食い違いを、穴に書き込む代わりに
 * 捕まえる。穴のあるファイルもハッシュは取れて保管もされ、数か月後に復号できず、
 * 原因を指すものが何も無い。
 *
 * id を中身と照合する理由。id は暗号文の SHA-256 なので、サーバーは**中身をまったく
 * 読めないまま**、announce されたとおりのものを受け取ったと確認できる。名前と合わない
 * バイト列は捨てる。検証しない内容アドレスは、ただのファイル名。
 */

declare(strict_types=1);

require_once __DIR__ . '/media_common.php';

header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');

requirePost('method_not_allowed');

$uid = mediaRequireUid();

$id = (string) ($_GET['id'] ?? '');
$class = (string) ($_GET['class'] ?? 'perm');
$offsetText = $_GET['offset'] ?? '0';
if (!is_string($offsetText) || !ctype_digit($offsetText) || strlen($offsetText) > 12) fail(400, 'bad_offset');
$offset = (int)$offsetText;
$final = ($_GET['final'] ?? '') === '1';
$conversation = $_SERVER['HTTP_X_RINOWA_CONVERSATION'] ?? null;
if ($conversation !== null && (!is_string($conversation) || !preg_match('/^[A-Za-z0-9_-]{1,128}$/D', $conversation))) fail(400, 'bad_conversation');

if (!mediaValidId($id)) fail(400, 'bad_id');
if ($class !== 'perm' && $class !== 'orig') fail(400, 'bad_class');
if ($offset < 0) fail(400, 'bad_offset');

$destination = mediaPath($id, $class);
$part = mediaPartPath($id, $class);
$object = $id . '.' . $class;
// Content-Length が無い・嘘でも、確保する量に上限をかける。
if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > MAX_CHUNK_BYTES) fail(413, 'chunk_too_large');
$input = fopen('php://input', 'rb');
if ($input === false) fail(400, 'no_body');
$body = stream_get_contents($input, MAX_CHUNK_BYTES + 1); fclose($input);
if ($body === false) fail(400, 'no_body');
$chunk = strlen($body);
if ($chunk > MAX_CHUNK_BYTES) fail(413, 'chunk_too_large');
$lock = mediaObjectLock($id, $class);
try {
    clearstatcache(true, $destination);
    if (is_file($destination)) {
        if ($conversation !== null) {
            if (!mediaConversationMember($conversation, $uid)) fail(403, 'not_a_member');
            $binding = mediaBindOwned($id, $class, $uid, $conversation);
            if ($binding === 'not_owner') fail(403, 'not_owner');
            if ($binding === 'conflict') fail(409, 'binding_conflict');
        }
        if ($class === 'orig') @touch($destination);
        echo json_encode(['stored' => true, 'duplicate' => true]); exit;
    }
    mediaEnsureDirs($part); clearstatcache(true, $part);
    $have = is_file($part) ? (int)filesize($part) : 0;
    if ($have + $chunk > mediaClassLimit($class)) fail(413, 'too_large');
    $ownerMeta = $part . '.json';
    $ownerRecord = is_file($ownerMeta) ? json_decode((string)file_get_contents($ownerMeta), true) : null;
    if ($ownerRecord && (($ownerRecord['uid'] ?? '') !== $uid || ($ownerRecord['conversation'] ?? null) !== $conversation)) fail(403, 'upload_binding_mismatch');
    if (!$ownerRecord && $conversation !== null && !mediaConversationMember($conversation, $uid)) fail(403, 'not_a_member');
    if ($offset !== $have) {
        http_response_code(409); echo json_encode(['error' => 'offset_mismatch', 'expected' => $have]); exit;
    }
    // 予約には途中のアップロードも含む。PHP の複数プロセスから同時に来ても一つずつ処理する。
    mediaLimited(fn(MediaQuota $quota) => $quota->upload($uid, $object, $have + $chunk, $chunk));
    if (!is_file($ownerMeta) && file_put_contents($ownerMeta, json_encode(['uid' => $uid, 'conversation' => $conversation]), LOCK_EX) === false) {
        mediaLimited(fn(MediaQuota $quota) => $quota->truncate($uid, $object, $have)); fail(500, 'store_failed');
    }
    @chmod($ownerMeta, 0600);
    $handle = @fopen($part, 'c+b');
    if ($handle === false) {
        mediaLimited(fn(MediaQuota $quota) => $quota->truncate($uid, $object, $have)); fail(500, 'storage_unavailable');
    }
    try {
        fseek($handle, $have);
        $written = $chunk === 0 ? 0 : fwrite($handle, $body);
        if ($written !== $chunk || !fflush($handle)) {
            ftruncate($handle, $have);
            mediaLimited(fn(MediaQuota $quota) => $quota->truncate($uid, $object, $have));
            fail(500, 'short_write');
        }
    } finally { fclose($handle); }
    $total = $have + $chunk;
    if (!$final) { echo json_encode(['received' => $total]); exit; }
    $actual = hash_file('sha256', $part);
    if (!is_string($actual) || !hash_equals($id, $actual)) {
        if (@unlink($part)) { @unlink($ownerMeta); mediaGuard()->release($object); }
        fail(422, 'hash_mismatch');
    }
    mediaEnsureDirs($destination);
    $metaPath = mediaMetaPath($id, $class);
    $metadata = json_encode(['uid' => $uid, 'conversation' => $conversation, 'class' => $class, 'bytes' => $total, 'createdAt' => time(),
        'expiresAt' => $class === 'orig' ? time() + ORIG_TTL_DAYS * 86400 : null], JSON_THROW_ON_ERROR);
    if (file_put_contents($metaPath . '.writing', $metadata, LOCK_EX) === false || !rename($metaPath . '.writing', $metaPath)) fail(500, 'metadata_failed');
    @chmod($metaPath, 0600);
    if (!rename($part, $destination)) fail(500, 'store_failed');
    @chmod($destination, 0600); @unlink($ownerMeta);
} finally { flock($lock, LOCK_UN); fclose($lock); }
mediaMaybeSweep();
echo json_encode(['stored' => true, 'bytes' => $total]);
