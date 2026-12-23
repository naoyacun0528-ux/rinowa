<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once __DIR__ . '/../AdminAccounts.php';
require_once __DIR__ . '/../AdminStats.php';

function check(bool $condition, string $label): void
{
    if (!$condition) { fwrite(STDERR, "FAIL: $label\n"); exit(1); }
    echo "ok: $label\n";
}

/** Authentication と Firestore の代わり。 */
final class FakeFirebase
{
    public array $users = [];
    public array $documents = [];
    public array $calls = [];
    public array $transforms = [];
    public bool $failAuthDelete = false;
    private string $prefix = 'projects/p/databases/(default)/documents';

    public function auth(string $method, string $action, array $input): array
    {
        $this->calls[] = "auth:$action";
        switch ($action) {
            case 'batchGet':
                return [200, ['users' => array_values($this->users)]];
            case 'lookup':
                $uid = $input['localId'][0];
                return [200, isset($this->users[$uid]) ? ['users' => [$this->users[$uid]]] : []];
            case 'update':
                $this->users[$input['localId']]['disabled'] = $input['disableUser'];
                return [200, []];
            case 'delete':
                if ($this->failAuthDelete) return [500, []];
                unset($this->users[$input['localId']]);
                return [200, []];
        }
        return [400, []];
    }

    public function firestore(string $method, string $url, ?array $json): array
    {
        $path = parse_url($url, PHP_URL_PATH);
        $relative = substr($path, strlen('/docs'));
        $this->calls[] = "$method $relative";
        if ($method === 'POST' && $relative === ':runQuery') {
            $query = $json['structuredQuery'];
            $uid = $query['where']['fieldFilter']['value']['stringValue'];
            $collection = $query['from'][0]['collectionId'];
            $rows = [];
            foreach ($this->documents as $key => $fields) {
                if (!preg_match('~^/' . $collection . '/[^/]+$~', $key)) continue;
                $match = $collection === 'conversations'
                    ? in_array($uid, $fields['memberIds'], true)
                    : ($fields[$query['where']['fieldFilter']['field']['fieldPath']] ?? '') === $uid;
                if (!$match) continue;
                $selected = [];
                if (isset($fields['acceptedBy'])) $selected['acceptedBy'] = ['arrayValue' => []];
                $rows[] = ['document' => ['name' => $this->prefix . $key, 'fields' => $selected]];
            }
            return [200, $rows];
        }
        if ($method === 'POST' && $relative === ':commit') {
            foreach ($json['writes'] as $write) {
                if (isset($write['delete'])) { unset($this->documents[substr($write['delete'], strlen($this->prefix))]); continue; }
                $key = substr($write['transform']['document'], strlen($this->prefix));
                foreach ($write['transform']['fieldTransforms'] as $transform) {
                    $this->transforms[] = $key . ':' . $transform['fieldPath'];
                    if (!isset($transform['removeAllFromArray'])) continue;
                    $gone = $transform['removeAllFromArray']['values'][0]['stringValue'];
                    $field = $transform['fieldPath'];
                    $this->documents[$key][$field] = array_values(array_diff($this->documents[$key][$field] ?? [], [$gone]));
                }
            }
            return [200, []];
        }
        if ($method === 'GET' && preg_match('~/(settings|stickerLibrary|toDevice|public|cryptoDevices|trustedDevices|devices|oneTimeKeys)$~', $relative)) {
            $rows = [];
            foreach (array_keys($this->documents) as $key) {
                if (str_starts_with($key, $relative . '/') && substr_count($key, '/') === substr_count($relative, '/') + 1) $rows[] = ['name' => $this->prefix . $key];
            }
            return [200, $rows === [] ? [] : ['documents' => $rows]];
        }
        if ($method === 'GET') return isset($this->documents[$relative]) ? [200, []] : [404, []];
        if ($method === 'PATCH') { $this->documents[$relative] = $json['fields']; return [200, []]; }
        if ($method === 'DELETE') { $existed = isset($this->documents[$relative]); unset($this->documents[$relative]); return [$existed ? 200 : 404, []]; }
        return [405, []];
    }
}

$fake = new FakeFirebase();
$forgotten = [];
$admin = new AdminAccounts(
    [$fake, 'firestore'],
    [$fake, 'auth'],
    'https://firestore.test/docs',
    function (string $uid) use (&$forgotten): void { $forgotten[] = $uid; },
);
$refused = function (callable $action): string {
    try { $action(); return ''; } catch (DomainException $error) { return $error->getMessage(); }
};

$fake->users = [
    'guest' => ['localId' => 'guest', 'email' => 'Guest@example.test', 'displayName' => 'Guest', 'createdAt' => '2000000', 'lastLoginAt' => '3000000'],
    'friend' => ['localId' => 'friend', 'email' => 'friend@example.test', 'createdAt' => '1000000'],
];
$fake->documents = [
    '/users/guest' => ['displayName' => 'Guest'],
    '/users/guest/settings/app' => [],
    '/users/guest/toDevice/e1' => [],
    '/users/guest/public/photo' => [],
    '/users/guest/stickerLibrary/owned' => [],
    '/users/guest/devices/d1' => [],
    '/users/guest/trustedDevices/t1' => [],
    '/users/guest/cryptoDevices/t1' => [],
    '/users/guest/cryptoDevices/t1/oneTimeKeys/k1' => [],
    '/users/friend' => ['displayName' => 'Friend'],
    '/users/friend/settings/app' => [],
    '/inviteCodes/AAAA' => ['uid' => 'guest'],
    '/inviteCodes/BBBB' => ['uid' => 'friend'],
    '/stickers/s1' => ['ownerId' => 'guest'],
    '/stickers/s2' => ['ownerId' => 'friend'],
    '/conversations/new' => ['memberIds' => ['guest', 'friend'], 'acceptedBy' => ['guest', 'friend']],
    '/conversations/old' => ['memberIds' => ['guest', 'friend']],
    '/conversations/other' => ['memberIds' => ['friend', 'third'], 'acceptedBy' => ['friend']],
    '/conversations/new/messages/m1' => ['ciphertext' => 'synthetic'],
];

$rows = $admin->list();
check(array_column($rows, 'uid') === ['guest', 'friend'], '一覧は新しい登録が先');
check($rows[0]['lastSeenAt'] === 3000 && $rows[0]['disabled'] === false, '一覧に最終利用と停止の有無が入る');

check($refused(fn() => $admin->delete('guest', 'guest@example.test', 100)) === 'not_suspended', '停止していないアカウントは消せない');
check(isset($fake->documents['/users/guest/settings/app']), '断ったときは何も消えていない');

$before = $fake->documents;
$fake->calls = [];
$admin->suspend('guest', 100);
check($fake->users['guest']['disabled'] === true, '停止するとログインが無効になる');
check(isset($fake->documents['/suspended/guest']), '停止すると Rules 用の印が付く');
check(array_search('PATCH /suspended/guest', $fake->calls, true) < array_search('auth:update', $fake->calls, true), '印が先、無効化が後');
$after = $fake->documents;
unset($after['/suspended/guest']);
check($after == $before, '停止はデータに触れない');

$admin->restore('guest');
check($fake->users['guest']['disabled'] === false && !isset($fake->documents['/suspended/guest']), '解除すると元に戻る');
check($fake->documents == $before, '解除のあとは、停止する前と同じ');

check($refused(fn() => $admin->suspend('nobody', 100)) === 'no_account', '無いアカウントは止められない');

$admin->suspend('guest', 100);
check($refused(fn() => $admin->delete('guest', 'friend@example.test', 100)) === 'confirm_mismatch', 'アドレスが違えば消さない');
check($refused(fn() => $admin->delete('guest', '', 100)) === 'confirm_mismatch', '空欄では消さない');
check(isset($fake->documents['/users/guest']), '打ち間違いのあとも何も消えていない');

// 最後の一手で失敗しても、もう一度呼べば終わる。
$fake->failAuthDelete = true;
$threw = false;
try { $admin->delete('guest', 'guest@example.test', 100); } catch (RuntimeException $error) { $threw = !($error instanceof DomainException); }
check($threw && isset($fake->users['guest']), '途中で失敗したら、ログイン情報は残る');
$fake->failAuthDelete = false;
$admin->delete('guest', ' guest@example.test ', 200);

check(!isset($fake->users['guest']), '削除するとログイン情報が消える');
$left = array_values(array_filter(array_keys($fake->documents), static fn(string $key): bool => str_starts_with($key, '/users/guest')));
check($left === [], '本人のデータは、端末鍵やワンタイム鍵まで残らない');
check(!isset($fake->documents['/inviteCodes/AAAA']) && isset($fake->documents['/inviteCodes/BBBB']), '消える招待コードは本人のものだけ');
check(!isset($fake->documents['/stickers/s1']) && isset($fake->documents['/stickers/s2']), '消えるスタンプは本人のものだけ');
check($fake->documents['/conversations/new']['memberIds'] === ['friend'] && $fake->documents['/conversations/new']['acceptedBy'] === ['friend'], '会話から抜ける');
check(!array_key_exists('acceptedBy', $fake->documents['/conversations/old']), 'acceptedBy の無い古い会話に、空の項目を作らない');
check($fake->documents['/conversations/other']['memberIds'] === ['friend', 'third'], '関係ない会話には触れない');
check(isset($fake->documents['/conversations/new/messages/m1']), '相手の手元のメッセージは残る');
check(isset($fake->documents['/users/friend/settings/app']) && isset($fake->users['friend']), '他の人のデータには触れない');
check(($fake->documents['/suspended/guest']['deleted']['booleanValue'] ?? false) === true, '削除のあとは墓標が残る');
check(in_array('guest', $forgotten, true), 'このサーバーに置いた記録も消す');
check(!array_filter($fake->calls, static fn(string $call): bool => str_contains($call, '/messages')), 'メッセージの文書には一度も触れない');

// ---- 集計
$now = strtotime('2026-12-17T12:00:00Z');
$sent = [];
$send = function (array $requests) use (&$sent): array {
    $sent = $requests;
    $out = [];
    foreach ($requests as $key => $request) {
        if ($key === 'calls') {
            $doc = static fn(string $kind, ?string $answered, ?string $ended): array => ['document' => ['fields' => array_filter([
                'kind' => ['stringValue' => $kind],
                'answeredAt' => $answered ? ['timestampValue' => $answered] : null,
                'endedAt' => $ended ? ['timestampValue' => $ended] : null,
            ])]];
            $out[$key] = [200, json_encode([
                $doc('audio', '2026-12-16T10:00:00Z', '2026-12-16T10:05:30Z'),
                $doc('audio', null, '2026-12-16T11:00:00Z'),
                $doc('video', '2026-12-16T12:00:00.123456Z', '2026-12-16T12:10:00Z'),
            ])];
        } elseif ($key === 'devices') {
            $out[$key] = [200, json_encode([
                ['document' => ['fields' => ['platform' => ['stringValue' => 'android']]]],
                ['document' => ['fields' => ['platform' => ['stringValue' => 'web'], 'revoked' => ['booleanValue' => true]]]],
                ['document' => ['fields' => ['platform' => ['stringValue' => 'web']]]],
            ])];
        } else {
            $out[$key] = [200, json_encode([['result' => ['aggregateFields' => ['n' => ['integerValue' => $key === 'total' ? '999' : '2']]]]])];
        }
    }
    return $out;
};
$stats = new AdminStats($send, 'https://firestore.test/docs');
$accounts = [
    ['disabled' => false, 'lastSeenAt' => $now - 86400],
    ['disabled' => false, 'lastSeenAt' => $now - 30 * 86400],
    ['disabled' => true, 'lastSeenAt' => $now],
];
[$result, $days] = $stats->compute($now, $accounts, [], [$now - 100, $now - 90 * 86400]);
check(count($sent) === 30 * 8 + 3, '初回は30日分を3時間ごとに数える');
check(count($days) === 30 && array_key_last($days) === '2026-12-17', '日の区切りは日本時間');
check($result['messages']['month'] === 480 && $result['messages']['week'] === 112 && $result['messages']['total'] === 999, 'メッセージの合計');
check($result['users'] === ['registered' => 2, 'active7' => 1, 'suspended' => 1], '人数は停止中を別に数える');
check($result['calls']['audio'] === ['count' => 2, 'seconds' => 330], '応答のない通話は回数にだけ入る');
check($result['calls']['video']['count'] === 1 && $result['calls']['video']['seconds'] === 600, 'ビデオ通話の時間');
check($result['devices'] === ['android' => 1, 'web' => 1], '取り消した端末は数えない');
check($result['media'] === ['month' => 1, 'total' => 2], '写真・動画の件数');
foreach ($sent as $key => $request) {
    if (str_contains($request['url'], ':runQuery')) {
        $fields = array_column($request['body']['structuredQuery']['select']['fields'], 'fieldPath');
        check(!array_diff($fields, ['kind', 'startedAt', 'answeredAt', 'endedAt', 'platform', 'revoked']), "$key が読む項目は決めたものだけ");
    } else {
        if (!isset($request['body']['structuredAggregationQuery']['aggregations'][0]['count'])) check(false, 'messages は COUNT だけ');
    }
}
check(true, 'messages への問い合わせは、すべて COUNT');
$stats->compute($now, $accounts, $days, []);
check(count($sent) === 8 + 3, '2回目に数え直すのは今日だけ');

$dir = sys_get_temp_dir() . '/rinowa-admin-media-' . bin2hex(random_bytes(6));
mkdir("$dir/objects/aa/bb", 0700, true);
$one = "$dir/objects/aa/bb/" . str_repeat('a', 64) . '.perm';
$two = "$dir/objects/aa/bb/" . str_repeat('b', 64) . '.perm';
$original = "$dir/objects/aa/bb/" . str_repeat('a', 64) . '.orig';
try {
    touch($one);
    touch($original);
    $walk = static fn(int $at): int => count(AdminStats::mediaTimes("$dir/objects", "$dir/times.json", $at));
    check($walk(time()) === 1, '原本は数えず、圧縮版だけ数える');
    touch($two);
    check($walk(time()) === 1, '1時間のあいだは歩き直さない');
    check($walk(time() + 3601) === 2, '1時間たてば数え直す');
} finally {
    foreach ([$one, $two, $original, "$dir/times.json"] as $path) @unlink($path);
    foreach (["$dir/objects/aa/bb", "$dir/objects/aa", "$dir/objects", $dir] as $path) @rmdir($path);
}

echo "admin: all passed\n";
