<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
// アカウント状態の照会を、通知では並列に、写真・動画・通話では短い記憶で済ませる部分の試験。
// 実際のアカウント・トークン・通信は使わない。

function check(bool $condition, string $label): void
{
    if (!$condition) { fwrite(STDERR, "FAIL: $label\n"); exit(1); }
    echo "ok: $label\n";
}

$source = dirname(__DIR__);
$root = sys_get_temp_dir() . '/rinowa-account-status-' . bin2hex(random_bytes(6));
mkdir($root, 0700);
try {
    require_once $source . '/AccountTokenStatus.php';
    require_once $source . '/AccountStatusCache.php';

    // 1. accounts:lookup の返事の読み方
    $now = 1_800_000_000;
    $body = static fn(array $user): string => json_encode(['users' => [$user]]);
    check(AccountTokenStatus::fromLookup(200, $body(['localId' => 'u1', 'validSince' => '100']), 'u1', 200) === true, '有効なアカウントは通す');
    check(AccountTokenStatus::fromLookup(200, $body(['localId' => 'u1', 'validSince' => '300']), 'u1', 200) === false, 'ログインが失効していれば断る');
    check(AccountTokenStatus::fromLookup(200, $body(['localId' => 'u1', 'disabled' => true]), 'u1', 200) === false, '無効化されていれば断る');
    check(AccountTokenStatus::fromLookup(200, '{}', 'u1', 200) === false, '削除済み（usersが空）は断る');
    check(AccountTokenStatus::fromLookup(200, $body(['localId' => 'other']), 'u1', 200) === false, '別のUIDの返事は使わない');
    check(AccountTokenStatus::fromLookup(503, '', 'u1', 200) === null, '照会が失敗したら、有効とも無効とも言わない');
    check(AccountTokenStatus::fromLookup(200, 'not json', 'u1', 200) === null, '読めない返事は照会失敗として扱う');

    // 2. 短い記憶
    $cache = new AccountStatusCache($root . '/status', 60);
    $calls = 0;
    $active = function () use (&$calls): array { $calls++; return ['localId' => 'u1', 'validSince' => '100']; };
    check($cache->current('u1', 200, $now, $active) && $calls === 1, '初回は照会する');
    check($cache->current('u1', 200, $now + 30, $active) && $calls === 1, '60秒以内は照会しない');
    check(!$cache->current('u1', 50, $now + 30, $active) && $calls === 1, '覚えている間も、記録より古いログインは断る');
    check($cache->current('u1', 200, $now + 60, $active) && $calls === 2, '60秒を過ぎたら照会し直す');
    check($cache->current('u1', 200, $now - 10, $active) && $calls === 3, '時計が戻ったら記録を信用しない');
    $revoked = function () use (&$calls): array { $calls++; return ['localId' => 'u2', 'validSince' => '500']; };
    check(!$cache->current('u2', 200, $now, $revoked) && $calls === 4, '失効したアカウントは断る');
    check(!$cache->current('u2', 200, $now + 1, $revoked) && $calls === 5, '断った結果は覚えず、次も照会する');
    $flip = ['localId' => 'u3', 'validSince' => '100'];
    $changing = function () use (&$calls, &$flip): array { $calls++; return $flip; };
    check($cache->current('u3', 200, $now, $changing), '有効');
    $flip = ['localId' => 'u3', 'disabled' => true];
    check($cache->current('u3', 200, $now + 59, $changing), '60秒以内の無効化は、まだ反映されない（約束した遅れ）');
    check(!$cache->current('u3', 200, $now + 60, $changing), '60秒を過ぎれば無効化が反映される');
    check(!is_file($root . '/status/' . hash('sha256', 'u3') . '.json'), '無効になったら古い「有効」の記録を消す');
    $stored = '';
    foreach (glob($root . '/status/*.json') as $file) {
        $stored .= file_get_contents($file);
        check((fileperms($file) & 0777) === 0600, '記録は本人（サーバー）だけが読める');
    }
    check(!str_contains($stored, 'u1') && str_contains($stored, 'validSince'), '記録にUIDを書かず、名前もハッシュにする');
    $broken = new AccountStatusCache('/proc/rinowa-not-writable', 60);
    check($broken->current('u1', 200, $now, $active), '記録できない場所でも、判定そのものは行う');

    // 3. 通知: 照会と文書の取得を同じ並列の束で送り、60秒以内なら照会を省く
    copy($source . '/push_auth.php', $root . '/push_auth.php');
    copy($source . '/AccountTokenStatus.php', $root . '/AccountTokenStatus.php');
    copy($source . '/AccountStatusCache.php', $root . '/AccountStatusCache.php');
    copy($source . '/HttpBatch.php', $root . '/HttpBatch.php');
    file_put_contents($root . '/account_service.php', '<?php function accountLookupRequest(string $uid): array { return ["url" => "https://lookup.invalid", "method" => "POST", "body" => ["localId" => [$uid]], "headers" => []]; }');
    file_put_contents($root . '/batch.php', <<<'PHP'
<?php
require __DIR__ . '/push_auth.php';
require_once __DIR__ . '/AccountStatusCache.php';
[, $mode, $useCache, $authTime, $now] = $argv;
$cache = $useCache === '1' ? new AccountStatusCache(__DIR__ . '/push-status', 60) : null;
$sent = [];
$send = function (array $requests) use ($mode, &$sent): array {
    $sent[] = implode(',', array_keys($requests));
    $user = ['localId' => 'u1', 'validSince' => $mode === 'revoked' ? '999' : '100'];
    return [
        'account' => $mode === 'lookup-down' ? [503, ''] : [200, json_encode(['users' => [$user]])],
        'doc:conversations/room' => [200, json_encode(['fields' => ['memberIds' => []]])],
        'doc:users/u1' => $mode === 'profile-down' ? [503, ''] : [200, json_encode(['fields' => []])],
    ];
};
register_shutdown_function(function () use (&$sent) { echo '|sent=' . implode(';', $sent) . '|status=' . (http_response_code() ?: 200); });
$rows = firestoreGetManyForAccount(['uid' => 'u1', 'authTime' => (int) $authTime], ['conversations/room', 'users/u1'], 'token', $cache, $send, (int) $now);
echo 'rows=' . json_encode(array_map(fn($row) => $row === null ? null : 'doc', $rows));
PHP);
    $run = static function (string $mode, bool $cache = false, int $authTime = 200, int $at = 1_800_000_000) use ($root): string {
        $process = proc_open([PHP_BINARY, $root . '/batch.php', $mode, $cache ? '1' : '0', (string) $authTime, (string) $at], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        fclose($pipes[0]); $output = stream_get_contents($pipes[1]); fclose($pipes[1]); fclose($pipes[2]); proc_close($process);
        return $output;
    };
    $all = 'account,doc:conversations/room,doc:users/u1';
    $docs = 'doc:conversations/room,doc:users/u1';
    $ok = $run('active');
    check(str_contains($ok, "|sent=$all|") && str_contains($ok, 'status=200'), '照会と文書の取得を1回の並列の束で送る');
    check(str_contains($ok, '"conversations\/room":"doc"') && str_contains($ok, '"users\/u1":"doc"'), '照会が有効なら文書を返す');
    $revokedRun = $run('revoked');
    check(str_contains($revokedRun, 'status=401') && !str_contains($revokedRun, 'rows='), '失効していれば、文書を返さずに断る');
    $downRun = $run('lookup-down');
    check(str_contains($downRun, 'status=503') && !str_contains($downRun, 'rows='), '照会できなければ、文書を返さずに止める');
    $profileRun = $run('profile-down');
    check(str_contains($profileRun, '"users\/u1":null') && str_contains($profileRun, 'status=200'), 'プロフィールが取れなくても通知は続けられる（以前と同じ）');
    // 記憶あり
    $first = $run('active', true, 200, 1_800_000_000);
    check(str_contains($first, "|sent=$all|") && str_contains($first, 'status=200'), '記憶が無ければ照会する');
    $second = $run('active', true, 200, 1_800_000_030);
    check(str_contains($second, "|sent=$docs|") && str_contains($second, 'status=200'), '60秒以内は照会を省き、文書だけを取る');
    $older = $run('active', true, 50, 1_800_000_040);
    check(str_contains($older, '|sent=|') && str_contains($older, 'status=401'), '覚えている間も、記録より古いログインは通信せずに断る');
    $later = $run('active', true, 200, 1_800_000_060);
    check(str_contains($later, "|sent=$all|"), '60秒を過ぎたら照会し直す');
    $revokedCached = $run('revoked', true, 200, 1_800_000_200);
    check(str_contains($revokedCached, 'status=401') && !is_file($root . '/push-status/' . hash('sha256', 'u1') . '.json'), '照会で失効と分かったら、古い「有効」を消して断る');
    $afterRevoke = $run('active', true, 200, 1_800_000_201);
    check(str_contains($afterRevoke, "|sent=$all|"), '断ったあとは、次の通知でも照会する');
    echo "PASS account status: parallel check and 60-second memory for push, media and calls\n";
} finally {
    $remove = function (string $path) use (&$remove): void {
        foreach (scandir($path) ?: [] as $name) {
            if ($name === '.' || $name === '..') continue;
            $child = $path . '/' . $name;
            is_dir($child) ? $remove($child) : unlink($child);
        }
        rmdir($path);
    };
    $remove($root);
}
