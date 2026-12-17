<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once __DIR__ . '/account_service.php';
foreach (glob('/home/rinowa/rinowa-secrets/mail-state/*.verify') ?: [] as $path) {
    $record = json_decode((string) file_get_contents($path), true);
    if (!is_array($record) || ($record['sentAt'] ?? 0) > 0 || !is_string($record['uid'] ?? null) || ($record['attempts'] ?? 0) >= 12) continue;
    try {
    $user = accountRequest('lookup', ['localId' => [$record['uid']]], true)['users'][0] ?? null;
    if ($user === null || ($user['disabled'] ?? false) || ($user['emailVerified'] ?? false)) { unlink($path); continue; }
    accountVerify($user);
    } catch (Throwable $error) { continue; }
}
foreach (glob('/home/rinowa/rinowa-secrets/mail-state/*.complete') ?: [] as $path) {
    $record = json_decode((string) file_get_contents($path), true);
    if (!is_array($record) || ($record['sentAt'] ?? 0) > 0 || !is_string($record['uid'] ?? null)) continue;
    try {
    $user = accountRequest('lookup', ['localId' => [$record['uid']]], true)['users'][0] ?? null;
    if ($user === null || ($user['disabled'] ?? false)) { unlink($path); continue; }
    accountComplete($user);
    } catch (Throwable $error) { continue; }
}
