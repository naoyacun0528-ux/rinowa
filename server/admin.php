<?php
/**
 * 管理者ページ（rinowa.net/admin/）の窓口。
 *
 * 配置先 https://rinowa.net/api/admin.php
 *
 * 通れるのは、rinowa-secrets/rinowa-admin.json に書いた uid が Google でログインしたときだけ。
 * できるのは、全体の集計を見ることと、アカウントの停止・解除・削除。メッセージの本文を返す道は無い。
 */
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

require_once __DIR__ . '/push_auth.php';
require_once __DIR__ . '/account_service.php';
require_once __DIR__ . '/api_guard.php';
require_once __DIR__ . '/RequestHeaders.php';
require_once __DIR__ . '/AccountTokenStatus.php';
require_once __DIR__ . '/AdminAccounts.php';
require_once __DIR__ . '/AdminStats.php';
require_once __DIR__ . '/HttpBatch.php';
require_once __DIR__ . '/DriveSessionStore.php';

const ADMIN_CONFIG = '/home/rinowa/rinowa-secrets/rinowa-admin.json';
const ADMIN_STATS_CACHE = '/home/rinowa/rinowa-secrets/admin-stats.json';

requirePost();
requireSameSite(false);
apiRate('admin');

$claims = verifyIdTokenClaims(bearerToken());
$admin = json_decode((string) @file_get_contents(ADMIN_CONFIG), true);
$adminUid = is_array($admin) && is_string($admin['uid'] ?? null) ? $admin['uid'] : '';
if ($adminUid === '' || !hash_equals($adminUid, $claims['uid']) || $claims['provider'] !== 'google.com') fail(403, 'forbidden');
apiRate('admin', $claims['uid']);
if (!AccountTokenStatus::current(accountUser($claims['uid']), $claims['uid'], $claims['authTime'])) fail(401, 'session_revoked');

$input = boundedJson(4096);
$kind = is_string($input['kind'] ?? null) ? $input['kind'] : '';

$firestore = static function (string $method, string $url, ?array $json): array {
    $ch = curl_init($url);
    $headers = ['Authorization: Bearer ' . serviceAccessToken()];
    if ($json !== null) $headers[] = 'Content-Type: application/json';
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_HTTPHEADER => $headers,
        CURLOPT_TIMEOUT => 20,
    ]);
    if ($json !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($json, JSON_UNESCAPED_UNICODE));
    $response = curl_exec($ch);
    $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    unset($ch);
    $decoded = is_string($response) ? json_decode($response, true) : null;
    return [$status, is_array($decoded) ? $decoded : []];
};

$auth = static function (string $method, string $action, array $request): array {
    $url = 'https://identitytoolkit.googleapis.com/v1/projects/' . PROJECT_ID . '/accounts:' . $action;
    $headers = ['Authorization: Bearer ' . accountAccessToken(true)];
    if ($method === 'GET') {
        $ch = curl_init($url . '?' . http_build_query($request));
        curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_HTTPHEADER => $headers, CURLOPT_TIMEOUT => 20]);
        $response = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        unset($ch);
    } else {
        [$status, $response] = httpPostJson($url, $request, $headers);
    }
    $decoded = is_string($response) ? json_decode($response, true) : null;
    return [(int) $status, is_array($decoded) ? $decoded : []];
};

$forgetLocal = static function (string $uid): void {
    $store = new DriveSessionStore('/home/rinowa/rinowa-secrets/drive-sessions', '/home/rinowa/rinowa-secrets/drive-session.key');
    $store->withRecord($uid, static function (array $record, callable $save): void { $save([]); });
};

$accounts = new AdminAccounts($firestore, $auth, FIRESTORE, $forgetLocal);

/** 取り返しのつく操作は1時間、つかない操作は10分以内のログインを求める。 */
$requireRecent = static function (int $seconds) use ($claims): void {
    if (time() - $claims['authTime'] > $seconds) fail(401, 'reauth_required');
};
$target = static function () use ($input, $claims): string {
    $uid = $input['uid'] ?? '';
    if (!is_string($uid) || !preg_match('/^[A-Za-z0-9_-]{1,128}$/D', $uid)) fail(400, 'bad_request');
    if ($uid === $claims['uid']) fail(400, 'self');
    return $uid;
};

try {
    switch ($kind) {
        case 'stats':
            echo json_encode(adminStats($accounts, ($input['fresh'] ?? false) === true));
            exit;
        case 'accounts':
            $rows = array_map(
                static fn(array $row): array => $row + ['self' => $row['uid'] === $claims['uid']],
                $accounts->list(),
            );
            echo json_encode(['accounts' => $rows], JSON_UNESCAPED_UNICODE);
            exit;
        case 'suspend':
            $requireRecent(3600);
            $uid = $target();
            $accounts->suspend($uid, time());
            accountStatusCache()->forget($uid);
            break;
        case 'restore':
            $requireRecent(3600);
            $uid = $target();
            $accounts->restore($uid);
            accountStatusCache()->forget($uid);
            break;
        case 'delete':
            $requireRecent(600);
            $uid = $target();
            $confirm = $input['confirm'] ?? '';
            if (!is_string($confirm)) fail(400, 'bad_request');
            $accounts->delete($uid, $confirm, time());
            accountStatusCache()->forget($uid);
            break;
        default:
            fail(400, 'bad_request');
    }
    @unlink(ADMIN_STATS_CACHE . '.result');
    echo json_encode(['ok' => true]);
} catch (DomainException $error) {
    fail(409, $error->getMessage());
} catch (Throwable $error) {
    // 書くのは種類とコードだけ。uid やメールアドレスは書かない。
    error_log('admin: ' . $kind . ': ' . get_class($error) . ': ' . $error->getMessage());
    fail(503, 'service_unavailable');
}

/** 集計は10分覚える。締まった日の件数は、ずっと覚えておく。 */
function adminStats(AdminAccounts $accounts, bool $fresh): array
{
    $resultPath = ADMIN_STATS_CACHE . '.result';
    if (!$fresh && is_file($resultPath) && time() - (int) filemtime($resultPath) < 600) {
        $cached = json_decode((string) file_get_contents($resultPath), true);
        if (is_array($cached)) return $cached;
    }
    $known = is_file(ADMIN_STATS_CACHE) ? json_decode((string) file_get_contents(ADMIN_STATS_CACHE), true) : null;
    $token = serviceAccessToken();
    $stats = new AdminStats(static function (array $requests) use ($token): array {
        foreach ($requests as &$request) $request['headers'] = ['Authorization: Bearer ' . $token];
        unset($request);
        return HttpBatch::send($requests);
    }, FIRESTORE);

    $mediaTimes = AdminStats::mediaTimes('/home/rinowa/rinowa-media/objects', ADMIN_STATS_CACHE . '.media', time());

    [$result, $days] = $stats->compute(time(), $accounts->list(), is_array($known) ? $known : [], $mediaTimes);
    writePrivateCache(ADMIN_STATS_CACHE, json_encode($days));
    writePrivateCache($resultPath, json_encode($result));
    return $result;
}
