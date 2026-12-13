<?php
declare(strict_types=1);

// 公開作業用の補助。公開領域の外に置いて使う。
if (PHP_SAPI !== 'cli' || $argc !== 3) { exit(1); }
$publicRoot = getenv('RINOWA_PUBLIC_ROOT') ?: '/home/nextlab/nextlab.blog/public_html/echo.nextlab.blog';
require_once $publicRoot . '/push_auth.php';
$version = $argv[1]; $revision = $argv[2];
if (!preg_match('/^\d+\.\d+\.\d+$/D', $version) || !preg_match('/^[a-f0-9]{20}$/D', $revision)) { fwrite(STDERR, "Invalid release metadata\n"); exit(1); }
$app = $publicRoot . '/rinowa/app';
$entry = $app . '/shell-' . $revision . '.html';
$launch = $app . '/launch-' . $revision . '.html';
$worker = $app . '/worker-' . $revision . '.js';
$manifest = json_decode((string) @file_get_contents($app . '/../update/files-' . $revision . '.json'), true);
$complete = is_array($manifest) && ($manifest['version'] ?? '') === $version && ($manifest['revision'] ?? '') === $revision
    && ($manifest['entry'] ?? '') === '/rinowa/app/shell-' . $revision . '.html'
    && ($manifest['launch'] ?? '') === '/rinowa/app/launch-' . $revision . '.html'
    && is_array($manifest['files'] ?? null) && count($manifest['files']) >= 3;
foreach (($manifest['files'] ?? []) as $file) {
    $url = $file['url'] ?? ''; $path = $app . substr($url, strlen('/rinowa/app'));
    if (!preg_match('#^/rinowa/app/(assets/)?[A-Za-z0-9_.-]+$#D', $url) || !is_file($path)
        || filesize($path) !== ($file['size'] ?? -1) || hash_file('sha256', $path) !== ($file['sha256'] ?? '')) $complete = false;
}
ob_start(); require $app . '/../update/release.php'; $release = json_decode((string) ob_get_clean(), true);
if (($release['version'] ?? '') !== $version || ($release['revision'] ?? '') !== $revision
    || !is_file($entry) || hash_file('sha256', $entry) !== hash_file('sha256', $app . '/index.html')
    || !is_file($launch) || hash_file('sha256', $launch) !== hash_file('sha256', $entry)
    || !is_file($worker) || hash_file('sha256', $worker) !== hash_file('sha256', $app . '/sw.js')
    || !$complete || !str_contains((string) file_get_contents($app . '/sw.js'), $revision)) {
    fwrite(STDERR, "Site publication is incomplete; release not announced\n"); exit(1);
}
$headers = ['Authorization: Bearer ' . serviceAccessToken(), 'Content-Type: application/json'];
$url = FIRESTORE . '/appReleases/web';
$previous = json_decode((string) httpGet($url, $headers), true);
$oldVersion = $previous['fields']['version']['stringValue'] ?? '';
if ($oldVersion !== '' && version_compare($oldVersion, $version, '>')) { fwrite(STDERR, "A newer release has already been announced\n"); exit(1); }
if ($oldVersion === $version) {
    if (($previous['fields']['revision']['stringValue'] ?? '') !== $revision) { fwrite(STDERR, "Use a new version for a different build\n"); exit(1); }
    echo "Release already announced\n"; exit(0);
}
$condition = isset($previous['updateTime']) ? 'currentDocument.updateTime=' . rawurlencode($previous['updateTime']) : 'currentDocument.exists=false';
$fields = ['version' => ['stringValue' => $version], 'revision' => ['stringValue' => $revision], 'publishedAt' => ['timestampValue' => gmdate('Y-m-d\TH:i:s\Z')]];
$ch = curl_init($url . '?' . $condition);
curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_CUSTOMREQUEST => 'PATCH', CURLOPT_HTTPHEADER => $headers, CURLOPT_POSTFIELDS => json_encode(['fields' => $fields]), CURLOPT_TIMEOUT => 20]);
$reply = json_decode((string) curl_exec($ch), true); $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE); unset($ch);
if ($status !== 200 || ($reply['fields']['version']['stringValue'] ?? '') !== $version || ($reply['fields']['revision']['stringValue'] ?? '') !== $revision) { fwrite(STDERR, "Release announcement failed\n"); exit(1); }
echo "Announced Web " . $version . "\n";
