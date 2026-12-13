<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once dirname(__DIR__) . '/MediaQuota.php';
function poolReject(callable $call, string $code): void {
    try { $call(); throw new LogicException('accepted_' . $code); }
    catch (MediaLimitException $error) { if ($error->getMessage() !== $code) throw $error; }
}
$root = sys_get_temp_dir() . '/rinowa-pool-' . bin2hex(random_bytes(8)); mkdir($root, 0700);
try {
    $limits = ['new_owner_seconds' => 86400, 'new_owner_total_bytes' => 10, 'total_bytes' => 100, 'new_owners_per_day' => 2, 'total_upload_bytes_per_day' => 12];
    $quota = new MediaQuota($root . '/quota.sqlite', $limits);
    $quota->seed('established', 'existing-owner', 1);
    $clock = time();
    $quota->upload('new-a', 'a', 6, 6, $clock);
    $quota->upload('new-b', 'b', 4, 4, $clock);
    poolReject(fn() => $quota->upload('new-a', 'a', 7, 1, $clock), 'new_owner_pool_quota');
    poolReject(fn() => $quota->upload('new-c', 'c', 1, 1, $clock), 'new_owner_daily_limit');
    $quota->upload('existing-owner', 'established', 3, 2, $clock);
    poolReject(fn() => $quota->upload('existing-owner', 'established', 4, 1, $clock), 'global_upload_rate');
    $quota->release('a');
    poolReject(fn() => $quota->upload('new-a', 'replacement', 1, 1, $clock), 'global_upload_rate');
    // 次の日には帯域枠が回復し、既存UIDを新規枠として数え直さない。
    $quota = new MediaQuota($root . '/quota.sqlite', $limits);
    $quota->upload('new-a', 'replacement', 10, 10, $clock + 86401);
    $quota->upload('new-c', 'c', 1, 1, $clock + 86401);
    echo "PASS: aggregate new-owner pool, established reserve, daily global bandwidth, UID churn and reopen\n";
} finally {
    unset($quota);
    foreach (glob($root . '/*') ?: [] as $file) unlink($file);
    rmdir($root);
}
