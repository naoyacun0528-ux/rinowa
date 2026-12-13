<?php
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8'); header('Cache-Control: no-store');
require_once __DIR__ . '/account_service.php';
require_once __DIR__ . '/api_guard.php';
require_once __DIR__ . '/RequestHeaders.php';
require_once __DIR__ . '/DriveSessionStore.php';
requirePost();
requireSameSite(false);
apiRate('drive');
$uid = verifyIdToken(bearerToken()); apiAuthorized('drive', $uid); $user = accountUser($uid);
if (!($user['emailVerified'] ?? false) && !empty($user['passwordHash'])) fail(403, 'email_unverified');
$input = boundedJson();
if (isset($input['accountId']) && (!is_string($input['accountId']) || strlen($input['accountId']) > 256)) fail(400, 'bad_request');
$config = json_decode((string) file_get_contents('/home/nextlab/echo-secrets/drive-oauth.json'), true); if (!is_array($config)) fail(503, 'service_unavailable');
try {
    $store = new DriveSessionStore('/home/nextlab/echo-secrets/drive-sessions', '/home/nextlab/echo-secrets/drive-session.key');
    $result = $store->withRecord($uid, function (array $record, callable $save) use ($input, $config): array {
    if (($input['kind'] ?? '') === 'disconnect') {
        // 控えを消すだけではGoogle側で使えるままになるため、先に失効を確認する。
        if (!empty($record['refreshToken'])) {
            $ch = curl_init('https://oauth2.googleapis.com/revoke');
            curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_POST => true,
                CURLOPT_POSTFIELDS => http_build_query(['token' => $record['refreshToken']]), CURLOPT_TIMEOUT => 15]);
            $reply = json_decode((string) curl_exec($ch), true);
            $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
            unset($ch);
            if ($status !== 200 && ($reply['error'] ?? '') !== 'invalid_token') fail(503, 'revoke_failed');
        }
        $save([]);
        return ['ok' => true];
    }
    $exchange = ($input['kind'] ?? '') === 'connect';
    if (!$exchange && ($input['kind'] ?? '') !== 'refresh') fail(400, 'bad_request');
    if (!$exchange && empty($record['refreshToken'])) return ['connected' => false];
    if ($exchange && (!is_string($input['code'] ?? null) || strlen($input['code']) > 4096)) fail(400, 'bad_request');
    $fields = ['client_id' => $config['clientId'], 'client_secret' => $config['clientSecret']];
    if ($exchange) $fields += ['grant_type' => 'authorization_code', 'code' => $input['code'], 'redirect_uri' => 'https://echo.nextlab.blog'];
    else $fields += ['grant_type' => 'refresh_token', 'refresh_token' => $record['refreshToken']];
    $ch = curl_init('https://oauth2.googleapis.com/token');
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_POST => true, CURLOPT_POSTFIELDS => http_build_query($fields), CURLOPT_TIMEOUT => 15]);
    $tokens = json_decode((string) curl_exec($ch), true); $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE); unset($ch);
    if ($status !== 200 || !is_string($tokens['access_token'] ?? null)) {
        if (!$exchange && ($tokens['error'] ?? '') === 'invalid_grant') { $save([]); return ['connected' => false]; }
        fail(503, 'authorization_failed');
    }
    $ch = curl_init('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,permissionId)');
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $tokens['access_token']], CURLOPT_TIMEOUT => 15]);
    $about = json_decode((string) curl_exec($ch), true); $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE); unset($ch);
    $account = $about['user'] ?? []; if ($status !== 200 || empty($account['permissionId']) || empty($account['emailAddress'])) fail(503, 'authorization_failed');
    $expected = $input['accountId'] ?? ($record['accountId'] ?? '');
    if ($expected !== '' && $expected !== $account['permissionId']) fail(409, 'different_account');
    $refresh = $tokens['refresh_token'] ?? (($record['accountId'] ?? '') === $account['permissionId'] ? ($record['refreshToken'] ?? '') : '');
    if ($refresh === '') fail(409, 'consent_required');
    // Googleの許可だけ。バックアップ本文・暗号鍵・パスワードは通らない。
    $record = ['refreshToken' => $refresh, 'accountId' => $account['permissionId'], 'email' => $account['emailAddress']];
    $save($record);
    return ['connected' => true, 'token' => $tokens['access_token'], 'expiresIn' => (int) ($tokens['expires_in'] ?? 3600), 'accountId' => $record['accountId'], 'email' => $record['email']];
    });
    echo json_encode($result);
} catch (Throwable $error) { fail(503, 'session_unavailable'); }
