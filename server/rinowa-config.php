<?php
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
// 返すのは公開してよい切り替えだけ。認証情報や復旧用の情報は返さない。
$path = '/home/rinowa/rinowa-secrets/client-policy.json';
$config = is_readable($path) ? json_decode((string) file_get_contents($path), true) : [];
echo json_encode([
    'appleLogin' => ($config['appleLogin'] ?? false) === true,
    'lineLogin' => ($config['lineLogin'] ?? false) === true,
    'showHistorySyncNotice' => ($config['showHistorySyncNotice'] ?? false) === true,
]);
