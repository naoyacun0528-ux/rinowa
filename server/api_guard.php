<?php
declare(strict_types=1);
require_once __DIR__ . '/media_guard.php';
require_once __DIR__ . '/RequestIdentity.php';

/** 窓口ごとに別の上限。非公開の SQLite に入るのはハッシュと回数だけ。 */
function apiRate(string $endpoint, ?string $uid = null): void {
    static $guards = [];
    $minute = ['push' => 120, 'ice' => 12, 'drive' => 30, 'account' => 30][$endpoint] ?? 30;
    $kind = $uid === null ? 'ip' : 'account';
    $key = $endpoint . '-' . $kind;
    try {
        if (!isset($guards[$key])) $guards[$key] = new MediaQuota('/home/rinowa/rinowa-secrets/api-' . $key . '.sqlite', [
            // 共有回線のIP枠は緩め、認証後のUID枠で個別に制限する。
            'requests_per_minute' => $uid === null ? 1200 : $minute,
            'requests_per_day' => $uid === null ? 200000 : 5000,
        ]);
        $guards[$key]->request($uid ?? ('ip:' . requestClientIp($_SERVER, mediaPolicy()['trusted_proxy_cidrs'] ?? [])));
        if (random_int(1, 100) === 1) $guards[$key]->prune();
    } catch (MediaLimitException $error) { header('Retry-After: 60'); fail(429, 'request_limit'); }
    catch (Throwable $error) { fail(503, 'request_guard_unavailable'); }
}
function boundedJson(int $bytes = 8192): array {
    if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > $bytes) fail(413, 'too_large');
    $stream = fopen('php://input', 'rb');
    if ($stream === false) fail(400, 'bad_request');
    $raw = stream_get_contents($stream, $bytes + 1); fclose($stream);
    if ($raw === false || strlen($raw) > $bytes) fail(413, 'too_large');
    $value = json_decode($raw, true);
    if (!is_array($value)) fail(400, 'bad_request');
    return $value;
}
function apiAuthorized(string $endpoint, string $uid): void {
    apiRate($endpoint, $uid);
    // 正規の Android・Web がすべて登録されるまで、運用方針は「記録だけ」にしておく。
    mediaAppCheck();
}
