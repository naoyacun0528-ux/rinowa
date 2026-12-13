<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once __DIR__ . '/../AndroidRelease.php';
function expect(bool $condition, string $label): void { if (!$condition) throw new RuntimeException($label); }

$good = [
    'versionCode' => 150, 'versionName' => '0.24.1', 'sha256' => str_repeat('ab', 32), 'size' => 28000000,
    'url' => 'https://echo.nextlab.blog/slug123/download.php?f=rinowa-0.24.1-release.apk', 'notes' => '更新内容',
];
$view = AndroidRelease::publicView($good + ['secret' => 'x', 'path' => '/home/nextlab']);
expect($view === $good, 'only_public_fields_are_returned');
expect(AndroidRelease::publicView(['notes' => ''] + array_diff_key($good, ['notes' => 1]))['notes'] === '', 'notes_may_be_empty');
expect(AndroidRelease::publicView(array_diff_key($good, ['notes' => 1]))['notes'] === '', 'notes_may_be_missing');

$bad = [
    'not_array' => 'text',
    'zero_code' => ['versionCode' => 0] + $good,
    'string_code' => ['versionCode' => '150'] + $good,
    'bad_name' => ['versionName' => 'latest'] + $good,
    'upper_hash' => ['sha256' => strtoupper($good['sha256'])] + $good,
    'short_hash' => ['sha256' => str_repeat('ab', 31)] + $good,
    'zero_size' => ['size' => 0] + $good,
    'huge_size' => ['size' => AndroidRelease::MAX_BYTES + 1] + $good,
    'long_notes' => ['notes' => str_repeat('あ', 501)] + $good,
    'foreign_host' => ['url' => 'https://evil.example/slug123/download.php?f=rinowa-0.24.1-release.apk'] + $good,
    'http' => ['url' => 'http://echo.nextlab.blog/slug123/download.php?f=rinowa-0.24.1-release.apk'] + $good,
    'host_prefix' => ['url' => 'https://echo.nextlab.blog.evil.example/slug123/download.php?f=rinowa-0.24.1-release.apk'] + $good,
    'other_script' => ['url' => 'https://echo.nextlab.blog/slug123/other.php?f=rinowa-0.24.1-release.apk'] + $good,
    'other_version_file' => ['url' => 'https://echo.nextlab.blog/slug123/download.php?f=rinowa-0.24.2-release.apk'] + $good,
    'extra_query' => ['url' => 'https://echo.nextlab.blog/slug123/download.php?f=rinowa-0.24.1-release.apk&x=1'] + $good,
    'traversal' => ['url' => 'https://echo.nextlab.blog/../download.php?f=rinowa-0.24.1-release.apk'] + $good,
];
foreach ($bad as $label => $record) expect(AndroidRelease::publicView($record) === null, "refused:$label");
expect(AndroidRelease::publicView(null) === null, 'null_record');
echo "PASS android release: only a well-formed, same-host, matching-version announcement is served\n";
