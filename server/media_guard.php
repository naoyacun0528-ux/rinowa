<?php
declare(strict_types=1);
require_once __DIR__ . '/MediaQuota.php';

/** 運用者だけが置く設定（公開領域の外）。既定では今あるクライアントを通す。 */
function mediaPolicy(): array {
    static $policy;
    if ($policy !== null) return $policy;
    $path = '/home/rinowa/rinowa-secrets/media-policy.json';
    $policy = is_file($path) ? json_decode((string)file_get_contents($path), true, 32, JSON_THROW_ON_ERROR) : [];
    if (!is_array($policy) || !in_array($policy['app_check'] ?? 'monitor', ['monitor', 'enforce'], true)) throw new RuntimeException('invalid_media_policy');
    return $policy;
}
function mediaGuard(): MediaQuota {
    static $quota;
    if ($quota !== null) return $quota;
    try {
        $path = MEDIA_ROOT . '/quota.sqlite'; mediaEnsureDirs($path);
        $quota = new MediaQuota($path, mediaPolicy()['limits'] ?? []);
        @chmod($path, 0600); $quota->adopt(MEDIA_ROOT);
        return $quota;
    } catch (Throwable $error) { fail(503, 'media_guard_unavailable'); }
}
function mediaLimited(callable $operation): void {
    try { $operation(mediaGuard()); }
    catch (MediaLimitException $error) { if ($error->status === 429) header('Retry-After: 60'); fail($error->status, $error->getMessage()); }
    catch (Throwable $error) { fail(503, 'media_guard_unavailable'); }
}
function mediaAppCheck(): void {
    $enforce = (mediaPolicy()['app_check'] ?? 'monitor') === 'enforce';
    $token = $_SERVER['HTTP_X_FIREBASE_APPCHECK'] ?? '';
    if ($token === '') { if ($enforce) fail(401, 'app_check_required'); return; }
    try {
        $autoload = '/home/rinowa/rinowa-secrets/vendor/autoload.php';
        if (!is_readable($autoload)) { if ($enforce) fail(503, 'app_check_unavailable'); return; }
        require_once $autoload;
        // 保存するのは Google の公開検証鍵だけ。トークンや中身は保存しない。
        $keyCache = new Symfony\Component\Cache\Adapter\FilesystemAdapter('rinowa-appcheck', 21600, '/home/rinowa/rinowa-secrets/appcheck-public-keys');
        $appCheck = (new Kreait\Firebase\Factory())->withServiceAccount(SERVICE_KEY)->withProjectId(PROJECT_ID)->withKeySetCache($keyCache)->createAppCheck();
        $verified = $appCheck->verifyToken($token);
        $allowed = mediaPolicy()['allowed_apps'] ?? [];
        // 署名・期限・発行元・宛先は、この許可リストより前に SDK が検証する。
        if ($enforce && (!$allowed || !in_array($verified->appId, $allowed, true))) fail(401, 'app_check_app_not_allowed');
    } catch (Throwable $error) {
        if ($enforce) fail(401, 'app_check_invalid');
        // 記録だけの間は古いクライアントも通す。トークン・UID・例外の文面は記録しない。
    }
}
/** ロックの置き場を固定数にして、ディスクが増え続けないようにする。位置の確認から確定まで守る。 */
function mediaObjectLock(string $id, string $class, bool $wait = true) {
    $path = MEDIA_ROOT . '/locks/' . substr($id, 0, 2) . '.' . $class . '.lock'; mediaEnsureDirs($path);
    $handle = fopen($path, 'c');
    if ($handle === false) fail(503, 'media_lock_unavailable');
    @chmod($path, 0600);
    for ($i = 0; $i < ($wait ? 30 : 1); $i++) { if (flock($handle, LOCK_EX | LOCK_NB)) return $handle; if ($wait) usleep(100000); }
    fclose($handle); if (!$wait) return null; fail(503, 'media_busy');
}
