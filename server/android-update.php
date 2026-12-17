<?php
declare(strict_types=1);
/**
 * Android アプリ（アプリ内更新）が見に来る、最新の版の案内。ログインは要らない（公開してよい情報だけを返す）。
 * 案内が無い・壊れているときは 204（更新なし）。詳しくは AndroidRelease.php。
 */
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
require_once __DIR__ . '/push_auth.php';
require_once __DIR__ . '/api_guard.php';
require_once __DIR__ . '/AndroidRelease.php';

$method = $_SERVER['REQUEST_METHOD'] ?? '';
if ($method !== 'GET' && $method !== 'HEAD') fail(405, 'method');
apiRate('update');

$path = '/home/rinowa/rinowa-secrets/android-release.json';
$view = is_readable($path) ? AndroidRelease::publicView(json_decode((string) file_get_contents($path), true)) : null;
if ($view === null) { http_response_code(204); exit; }
if ($method === 'GET') echo json_encode($view, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
