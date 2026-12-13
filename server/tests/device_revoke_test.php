<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
// 端末の一覧と取り消しの窓口（device-verify.php の list・revoke）の試験。
// 窓口は本物をそのまま動かし、ログインの確認・メール・Firestore だけを作り物に置き換える。

function check(bool $condition, string $label): void
{
    if (!$condition) { fwrite(STDERR, "FAIL: $label\n"); exit(1); }
    echo "ok: $label\n";
}

$source = dirname(__DIR__);
$root = sys_get_temp_dir() . '/rinowa-device-revoke-' . bin2hex(random_bytes(6));
mkdir($root, 0700);
try {
    copy($source . '/device-verify.php', $root . '/device-verify.php');
    copy($source . '/DeviceVerification.php', $root . '/DeviceVerification.php');
    copy($source . '/RequestHeaders.php', $root . '/RequestHeaders.php');
    copy($source . '/MailRecipientQuota.php', $root . '/MailRecipientQuota.php');
    // Firestore への接続だけを、ファイルに保存する作り物に差し替える。
    $trusted = file_get_contents($source . '/TrustedDevices.php');
    $trusted = str_replace('return new self($http, FIRESTORE);', 'return new self(new FileFirestore(getenv("FAKE_STORE")), "https://store.example/docs");', $trusted, $replaced);
    check($replaced === 1, '差し替える場所が1か所だけある');
    file_put_contents($root . '/TrustedDevices.php', $trusted);

    file_put_contents($root . '/account_service.php', <<<'PHP'
<?php
require_once __DIR__ . '/FileFirestore.php';
function fail(int $status, string $code): never { http_response_code($status); echo json_encode(['error' => $code]); exit; }
function verifyIdToken(string $jwt): string { return $jwt; }
function accountUser(string $uid): array { return ['email' => 'owner@example.invalid', 'emailVerified' => true]; }
function accountSend(string $email, string $subject, string $body): void {}
PHP);
    file_put_contents($root . '/api_guard.php', <<<'PHP'
<?php
function apiRate(string $endpoint): void {}
function apiAuthorized(string $endpoint, string $uid): void {}
function boundedJson(int $bytes = 8192): array { return json_decode(getenv('BODY'), true); }
PHP);
    file_put_contents($root . '/FileFirestore.php', <<<'PHP'
<?php
/** Firestore の代わり。文書をJSONファイルに置き、別のプロセスからも同じ状態が見える。 */
final class FileFirestore
{
    public function __construct(private string $file) {}

    public function __invoke(string $method, string $url, ?array $json): array
    {
        $documents = is_file($this->file) ? json_decode(file_get_contents($this->file), true) : [];
        $path = substr(parse_url($url, PHP_URL_PATH), strlen('/docs'));
        $query = parse_url($url, PHP_URL_QUERY) ?? '';
        $prefix = 'projects/p/databases/(default)/documents';
        $reply = [404, []];
        if ($method === 'GET' && preg_match('~/(trustedDevices|oneTimeKeys)$~', $path)) {
            $rows = [];
            foreach ($documents as $key => $doc)
                if (str_starts_with($key, $path . '/') && substr_count($key, '/') === substr_count($path, '/') + 1) $rows[] = ['name' => $prefix . $key] + $doc;
            if (str_contains($query, 'pageSize=1') && !str_contains($query, 'pageSize=100')) $rows = array_slice($rows, 0, 1);
            $reply = [200, $rows === [] ? [] : ['documents' => $rows]];
        } elseif ($method === 'GET') {
            if (isset($documents[$path])) $reply = [200, $documents[$path]];
        } elseif ($method === 'PATCH') {
            $documents[$path] = ['fields' => array_merge($documents[$path]['fields'] ?? [], $json['fields'])];
            $reply = [200, $documents[$path]];
        } elseif ($method === 'POST' && $path === ':commit') {
            foreach ($json['writes'] as $write) unset($documents[substr($write['delete'], strlen($prefix))]);
            $reply = [200, []];
        } elseif ($method === 'DELETE') {
            $reply = [isset($documents[$path]) ? 200 : 404, []];
            unset($documents[$path]);
        }
        file_put_contents($this->file, json_encode($documents));
        return $reply;
    }
}
PHP);
    file_put_contents($root . '/run.php', <<<'PHP'
<?php
[, $uid] = $argv;
$_SERVER['REQUEST_METHOD'] = 'POST';
$_SERVER['HTTP_AUTHORIZATION'] = 'Bearer ' . $uid;
$_SERVER['HTTP_X_REQUESTED_WITH'] = 'XmlHttpRequest';
register_shutdown_function(function () { echo '|status=' . (http_response_code() ?: 200); });
require __DIR__ . '/device-verify.php';
PHP);

    $store = $root . '/store.json';
    $call = static function (string $uid, array $body) use ($root, $store): array {
        $process = proc_open([PHP_BINARY, $root . '/run.php', $uid], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, $root, ['BODY' => json_encode($body), 'FAKE_STORE' => $store]);
        fclose($pipes[0]); $output = stream_get_contents($pipes[1]); $errors = stream_get_contents($pipes[2]); fclose($pipes[1]); fclose($pipes[2]); proc_close($process);
        [$json, $status] = explode('|status=', $output) + [1 => '0'];
        if ($errors !== '') fwrite(STDERR, $errors);
        return [(int) $status, json_decode($json, true) ?? []];
    };
    $documents = static fn(): array => json_decode(file_get_contents($store), true);

    $phone = str_repeat('A', 43); $tablet = str_repeat('B', 43); $stranger = str_repeat('C', 43);
    // 1台目は最初の端末として確認済みになる。2台目はメールの確認を済ませた状態を作る。
    [$status, $reply] = $call('u1', ['kind' => 'status', 'device' => 'PHONE', 'curve25519' => $phone, 'label' => 'Pixel 8', 'platform' => 'android']);
    check($status === 200 && $reply['verified'] === true, '最初の端末は確認済みになる');
    $rows = $documents();
    $rows['/users/u1/trustedDevices/TABLET'] = ['fields' => ['curve25519' => ['stringValue' => $tablet], 'revoked' => ['booleanValue' => false], 'verifiedAt' => ['timestampValue' => '2030-01-01T00:00:00Z']]];
    $rows['/users/u1/cryptoDevices/TABLET'] = ['fields' => ['json' => ['stringValue' => '{}']]];
    $rows['/users/u1/cryptoDevices/TABLET/oneTimeKeys/k1'] = ['fields' => []];
    file_put_contents($store, json_encode($rows));
    [, $reply] = $call('u1', ['kind' => 'status', 'device' => 'TABLET', 'curve25519' => $tablet, 'label' => 'Safari (iPad)', 'platform' => 'web']);
    check($reply['verified'] === true, '確認済みの2台目は通り、名前が付く');

    // 一覧
    [$status, $reply] = $call('u1', ['kind' => 'list', 'device' => 'PHONE', 'curve25519' => $phone]);
    check($status === 200 && count($reply['devices']) === 2, '確認済みの端末を一覧にする');
    $byId = array_column($reply['devices'], null, 'device');
    check($byId['PHONE']['current'] === true && $byId['TABLET']['current'] === false, '呼んだ端末に印を付ける');
    check($byId['PHONE']['label'] === 'Pixel 8' && $byId['TABLET']['label'] === 'Safari (iPad)' && $byId['TABLET']['platform'] === 'web', '名前と種類を返す');
    check(!str_contains(json_encode($reply), $phone) && !str_contains(json_encode($reply), $tablet), '一覧に公開鍵を出さない');

    // 確認されていない端末は、一覧も取り消しもできない。
    [$status] = $call('u1', ['kind' => 'list', 'device' => 'NEWONE', 'curve25519' => $stranger]);
    check($status === 403, '未確認の端末は一覧を見られない');
    [$status] = $call('u1', ['kind' => 'revoke', 'device' => 'NEWONE', 'curve25519' => $stranger, 'target' => 'PHONE']);
    check($status === 403 && ($documents()['/users/u1/trustedDevices/PHONE']['fields']['revoked']['booleanValue'] ?? null) === false, 'パスワードだけ知る新しい端末は、本人の端末を取り消せない');
    [$status] = $call('u1', ['kind' => 'revoke', 'device' => 'PHONE', 'curve25519' => $stranger, 'target' => 'TABLET']);
    check($status === 403, '確認済みの端末IDでも、公開鍵が違えば取り消せない');
    [$status] = $call('u2', ['kind' => 'revoke', 'device' => 'PHONE', 'curve25519' => $phone, 'target' => 'TABLET']);
    check($status === 403 && ($documents()['/users/u1/trustedDevices/TABLET']['fields']['revoked']['booleanValue'] ?? null) === false, '別のアカウントからは取り消せない');
    [$status, $reply] = $call('u1', ['kind' => 'revoke', 'device' => 'PHONE', 'curve25519' => $phone, 'target' => 'PHONE']);
    check($status === 400 && $reply['error'] === 'self', '自分自身は取り消せない');
    [$status] = $call('u1', ['kind' => 'revoke', 'device' => 'PHONE', 'curve25519' => $phone, 'target' => '../x']);
    check($status === 400, '端末IDの形が違えば断る');

    // 取り消し
    [$status, $reply] = $call('u1', ['kind' => 'revoke', 'device' => 'PHONE', 'curve25519' => $phone, 'target' => 'TABLET']);
    check($status === 200 && $reply['revoked'] === true, '確認済みの端末から、別の端末を取り消せる');
    $rows = $documents();
    check($rows['/users/u1/trustedDevices/TABLET']['fields']['revoked']['booleanValue'] === true, '失効の印が付く');
    check(!isset($rows['/users/u1/cryptoDevices/TABLET']) && !isset($rows['/users/u1/cryptoDevices/TABLET/oneTimeKeys/k1']), '取り消した端末の公開鍵とワンタイム鍵が消える');
    [, $reply] = $call('u1', ['kind' => 'status', 'device' => 'TABLET', 'curve25519' => $tablet]);
    check($reply['verified'] === false, '取り消された端末は、次の起動でメールの確認が要る');
    [$status] = $call('u1', ['kind' => 'list', 'device' => 'TABLET', 'curve25519' => $tablet]);
    check($status === 403, '取り消された端末は、ほかの端末を取り消せない');
    [, $reply] = $call('u1', ['kind' => 'list', 'device' => 'PHONE', 'curve25519' => $phone]);
    check(array_column($reply['devices'], 'device') === ['PHONE'], '取り消した端末は一覧から消える');
    [, $reply] = $call('u1', ['kind' => 'revoke', 'device' => 'PHONE', 'curve25519' => $phone, 'target' => 'TABLET']);
    check($reply['revoked'] === false, '二度目の取り消しは何もしない');
    echo "PASS device revoke: list and revoke only from a verified device\n";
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
