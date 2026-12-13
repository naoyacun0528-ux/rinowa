<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once dirname(__DIR__) . '/MediaQuota.php';
function ensure(bool $condition, string $label): void { if (!$condition) throw new RuntimeException($label); }
function rejects(callable $work, int $status, string $label): void {
    try { $work(); throw new RuntimeException('accepted_' . $label); }
    catch (MediaLimitException $error) { ensure($error->status === $status, $label); }
}
$root = sys_get_temp_dir() . '/rinowa-quota-' . bin2hex(random_bytes(8));
mkdir($root, 0700); $path = $root . '/quota.sqlite';
try {
    $quota = new MediaQuota($path, ['requests_per_minute' => 2, 'requests_per_day' => 3, 'account_bytes' => 10,
        'total_bytes' => 15, 'upload_bytes_per_day' => 12, 'download_bytes_per_day' => 10, 'account_objects' => 2, 'total_objects' => 3]);
    $quota->request('one', 86460); $quota->request('one', 86460);
    rejects(fn() => $quota->request('one', 86460), 429, 'burst');
    $quota->request('one', 86520); rejects(fn() => $quota->request('one', 86520), 429, 'daily_requests');
    $quota->request('one', 172800); $quota->request('other', 86460);
    for ($n = 0; $n < 20; $n++) $quota->requestIp('192.0.2.1', 86460);
    $quota->request('nat-one',86460); $quota->request('nat-one',86460);
    rejects(fn() => $quota->request('nat-one', 86460), 429, 'uid_budget_survives_shared_ip');
    $quota->upload('one', 'part', 6, 6, 172800);
    rejects(fn() => $quota->upload('other', 'part', 7, 1, 172800), 409, 'part_hijack');
    $quota->upload('one', 'part', 10, 4, 172800);
    rejects(fn() => $quota->upload('one', 'overflow', 1, 1, 172800), 413, 'account_storage');
    $quota->upload('other', 'other-part', 5, 5, 172800);
    rejects(fn() => $quota->upload('other', 'total-overflow', 1, 1, 172800), 413, 'global_storage');
    $quota->release('part');
    $quota->upload('one', 'replacement', 2, 2, 172800);
    rejects(fn() => $quota->upload('one', 'day-overflow', 1, 1, 172800), 429, 'upload_daily_not_refunded');
    $quota->download('one', 10, 172800); rejects(fn() => $quota->download('one', 1, 172800), 429, 'download_daily');
    $quota->download('one', 10, 259200);
    $quota->truncate('one', 'replacement', 0);
    $quota->upload('one', 'zero-part', 0, 0, 259200);
    rejects(fn() => $quota->upload('one', 'third-zero-part', 0, 0, 259200), 413, 'object_count_bounds_zero_byte_abuse');
    $quota->release('zero-part'); $quota->release('replacement'); $quota->release('other-part');
    // 保存した予約は別のプロセスからも見え、複数のクライアントの間で順番に処理される。
    (new MediaQuota($path))->upload('synthetic-raw-owner', 'persistent', 3, 3);
    rejects(fn() => (new MediaQuota($path))->upload('different', 'persistent', 3, 0), 409, 'reopen_owner_binding');
    ensure((new PDO('sqlite:' . $path))->query("SELECT owner FROM objects WHERE id='persistent'")->fetchColumn() === hash('sha256', 'synthetic-raw-owner'), 'raw_uid_in_database');
    echo "PASS: rate windows, storage, global cap, daily bandwidth, part ownership, zero-byte limits, persistence\n";
} finally {
    unset($quota);
    foreach (glob($root . '/*') ?: [] as $file) unlink($file);
    rmdir($root);
}
