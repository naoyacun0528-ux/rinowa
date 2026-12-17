<?php
/**
 * Rinowa — 同じアカウントの Android に「過去の鍵を渡して」と声をかける。
 *
 * 運ぶのは種類だけで、鍵も本文も載せない。起きた端末が、いつもどおり
 * メールのコードで確認済みの端末にだけ、暗号化して鍵を渡す。
 * 宛先は、呼び出した本人（ID トークンの uid）の端末に限る。
 */
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

require_once __DIR__ . '/push_auth.php';
require_once __DIR__ . '/api_guard.php';
require_once __DIR__ . '/RequestHeaders.php';

requirePost();
apiRate('push');
boundedJson(256);

$uid = verifyIdToken(bearerToken());
apiAuthorized('push', $uid);

$accessToken = serviceAccessToken();
$owner = rawurlencode($uid);
$found = firestoreGetMany(["users/$owner/devices", "suspended/$owner"], $accessToken);
if (($found["suspended/$owner"] ?? null) !== null) { echo json_encode(['sent' => 0]); exit; }

$deliveries = [];
foreach (array_slice($found["users/$owner/devices"]['documents'] ?? [], 0, 20) as $device) {
    $fields = $device['fields'] ?? [];
    $token = $fields['fcmToken']['stringValue'] ?? null;
    // ブラウザの Web Push は、画面に何か出さないといけない。起こすのはアプリだけ。
    if (!is_string($token) || ($fields['platform']['stringValue'] ?? '') !== 'android') continue;
    $deliveries[] = ['message' => [
        'token' => $token,
        'data' => ['type' => 'history', 'recipientId' => $uid],
        'android' => ['priority' => 'high', 'ttl' => '120s'],
    ]];
}

$sent = 0;
if ($deliveries !== []) {
    foreach (httpPostJsonMany(FCM_ENDPOINT, $deliveries, ["Authorization: Bearer $accessToken"]) as [$status]) {
        if ($status >= 200 && $status < 300) $sent++;
    }
}
echo json_encode(['sent' => $sent]);
