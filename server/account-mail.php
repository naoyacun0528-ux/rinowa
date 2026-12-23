<?php
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8'); header('Cache-Control: no-store');
require_once __DIR__ . '/account_service.php';
require_once __DIR__ . '/api_guard.php';
require_once __DIR__ . '/RequestHeaders.php';
requirePost();
apiRate('account');
$input = boundedJson();
$kind = $input['kind'] ?? '';
$directory = '/home/rinowa/rinowa-secrets/mail-state';
if (!is_dir($directory) && !mkdir($directory, 0700, true)) fail(503, 'mail_unavailable');
if ($kind === 'confirm') {
    $rate = $directory . '/' . hash('sha256', requestClientIp($_SERVER, mediaPolicy()['trusted_proxy_cidrs'] ?? [])) . '.rate';
    $guard = fopen($rate, 'c+'); if ($guard === false || !flock($guard, LOCK_EX)) fail(503, 'service_unavailable');
    $window = json_decode((string) stream_get_contents($guard), true) ?: ['at' => time(), 'count' => 0];
    if ($window['at'] < time() - 60) $window = ['at' => time(), 'count' => 0];
    if ($window['count'] >= 30) { flock($guard, LOCK_UN); fclose($guard); fail(429, 'wait'); }
    $window['count']++; rewind($guard); ftruncate($guard, 0); fwrite($guard, json_encode($window)); fflush($guard); chmod($rate, 0600); flock($guard, LOCK_UN); fclose($guard);
    $code = $input['code'] ?? '';
    if (!is_string($code) || strlen($code) < 16 || strlen($code) > 2048) fail(400, 'invalid_link');
    // 一度きりの Firebase 確認コードが、そのアドレスの持ち主である証拠になる。
    // 完了メールの宛先に使う前に、Firebase がこのコードを検証する。
    $checked = accountAction('resetPassword', ['oobCode' => $code]);
    if (($checked['requestType'] ?? '') !== 'VERIFY_EMAIL') fail(400, 'invalid_link');
    $result = accountAction('update', ['oobCode' => $code]);
    $email = $result['email'] ?? ''; if (!filter_var($email, FILTER_VALIDATE_EMAIL) || $email !== ($checked['email'] ?? '')) fail(400, 'invalid_link');
    $user = accountRequest('lookup', ['email' => [$email]])['users'][0] ?? [];
    $sent = accountComplete($user);
    echo json_encode(['verified' => true, 'welcomePending' => !$sent]); exit;
}
if (!in_array($kind, ['verify', 'complete'], true)) fail(400, 'bad_request');
$uid = verifyIdToken(bearerToken(), true, true); apiAuthorized('account', $uid); $user = accountUser($uid);
if ($kind === 'complete') { $sent = accountComplete($user); echo json_encode(['ok' => true, 'pending' => !$sent]); exit; }
$retryAfter = null; $sent = accountVerify($user, $retryAfter);
echo json_encode(['ok' => true, 'pending' => !$sent, 'retryAfter' => $retryAfter, 'alreadySent' => $sent && $retryAfter !== null]);
