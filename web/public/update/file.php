<?php
declare(strict_types=1);
// 公開済みのマニフェストに載っているファイルだけを返す。
// ここは worker の scope（/app/）の外に置く。中に置くと、壊れた古い worker に復旧ページごと乗っ取られる。
$revision = $_GET['revision'] ?? ''; $name = $_GET['name'] ?? '';
if (!is_string($revision) || !is_string($name) || !preg_match('/^[a-f0-9]{20}$/D', $revision)
    || !preg_match('#^(assets/)?[A-Za-z0-9_.-]+$#D', $name)) { http_response_code(400); exit; }
$manifest = json_decode((string) @file_get_contents(__DIR__ . '/files-' . $revision . '.json'), true);
$listed = null;
foreach (($manifest['files'] ?? []) as $file) if (($file['url'] ?? '') === '/app/' . $name) { $listed = $file; break; }
$path = __DIR__ . '/../app/' . $name;
if (!$listed || !is_file($path) || filesize($path) !== ($listed['size'] ?? -1)
    || hash_file('sha256', $path) !== ($listed['sha256'] ?? '')) { http_response_code(404); exit; }
$types = ['html' => 'text/html', 'js' => 'application/javascript', 'css' => 'text/css', 'wasm' => 'text/javascript',
    'png' => 'image/png', 'svg' => 'image/svg+xml', 'webmanifest' => 'application/manifest+json'];
// wasm は text/javascript として送る。前段のサーバーは、この種類なら圧縮して配る（application/wasm は圧縮しない。約8MBが約1/4になる）。
// 受け取る側は、種類に関係なくバイト列として読む（src/cryptoWasm.ts）。
header('Content-Type: ' . ($types[pathinfo($name, PATHINFO_EXTENSION)] ?? 'application/octet-stream'));
header('Cache-Control: no-store, no-transform');
header('X-Content-Type-Options: nosniff');
readfile($path);
