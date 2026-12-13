<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
// push_auth.php が無くても動くよう、TrustedDevices::live() は呼ばない。
require_once __DIR__ . '/../TrustedDevices.php';

function check(bool $condition, string $label): void
{
    if (!$condition) { fwrite(STDERR, "FAIL: $label\n"); exit(1); }
    echo "ok: $label\n";
}

/** Firestore の代わり。文書の置き場だけを真似る。 */
final class FakeFirestore
{
    /** @var array<string, array> */
    public array $documents = [];
    /** @var list<string> */
    public array $writes = [];
    public int $failWith = 0;

    public function __invoke(string $method, string $url, ?array $json): array
    {
        if ($this->failWith) return [$this->failWith, []];
        $path = parse_url($url, PHP_URL_PATH);
        $query = parse_url($url, PHP_URL_QUERY) ?? '';
        $relative = substr($path, strlen('/docs'));
        if ($method === 'GET' && (str_ends_with($relative, '/trustedDevices') || str_ends_with($relative, '/oneTimeKeys'))) {
            $found = array_filter($this->documents, static fn(string $key): bool => str_starts_with($key, $relative . '/') && substr_count($key, '/') === substr_count($relative, '/') + 1, ARRAY_FILTER_USE_KEY);
            $rows = array_map(static fn(string $key, array $doc): array => ['name' => 'projects/p/databases/(default)/documents' . $key] + $doc, array_keys($found), array_values($found));
            if (str_contains($query, 'pageSize=1') && !str_contains($query, 'pageSize=100')) $rows = array_slice($rows, 0, 1);
            return [200, $rows === [] ? [] : ['documents' => $rows]];
        }
        if ($method === 'GET') return isset($this->documents[$relative]) ? [200, $this->documents[$relative]] : [404, []];
        if ($method === 'PATCH') {
            // 書き込みは updateMask の項目だけを変える（Firestore と同じ）。
            parse_str(str_replace('updateMask.fieldPaths', 'mask[]', $query), $parsed);
            $mask = $parsed['mask'] ?? [];
            check($mask !== [] && array_keys($json['fields']) == $mask, '書き込みは項目を限定する');
            $current = $this->documents[$relative]['fields'] ?? [];
            $this->documents[$relative] = ['fields' => array_merge($current, $json['fields'])];
            $this->writes[] = $relative;
            return [200, $this->documents[$relative]];
        }
        if ($method === 'POST' && $relative === ':commit') {
            foreach ($json['writes'] as $write) unset($this->documents[substr($write['delete'], strlen('projects/p/databases/(default)/documents'))]);
            $this->writes[] = 'commit';
            return [200, []];
        }
        if ($method === 'DELETE') {
            $existed = isset($this->documents[$relative]);
            unset($this->documents[$relative]);
            $this->writes[] = 'delete ' . $relative;
            return [$existed ? 200 : 404, []];
        }
        return [405, []];
    }
}

$fake = new FakeFirestore();
$devices = new TrustedDevices($fake, 'https://store.example/docs');
$curve = str_repeat('A', 43);
$other = str_repeat('B', 43);
$now = 1_800_000_000;

// 最初の端末は、守る相手がいないのでその場で確認済みになる。
check($devices->check('u1', 'DEV1', $curve, $now) === true, 'アカウントで最初の端末は確認なしで通る');
check($fake->writes === ['/users/u1/trustedDevices/DEV1'], '最初の端末は確認済みとして記録される');
check($devices->curveOf('u1', 'DEV1') === $curve, '記録した公開鍵を読める');
check(($fake->documents['/users/u1/trustedDevices/DEV1']['fields']['verifiedAt']['timestampValue'] ?? '') === '2027-01-15T08:00:00Z', '確認した時刻をUTCで記録する');

// 2台目は、確認済みでなければ通らない。
check($devices->check('u1', 'DEV2', $curve, $now) === false, '2台目は確認なしでは通らない');
check($fake->writes === ['/users/u1/trustedDevices/DEV1'], '通らなかった端末は記録されない');
check($devices->check('u1', 'DEV1', $curve, $now) === true, '確認済みの端末は何度でも通る');
check($devices->check('u1', 'DEV1', $other, $now) === false, '同じIDで公開鍵が違えば通らない');

// 確認が済めば通る。
$devices->trust('u1', 'DEV2', $other, $now);
check($devices->check('u1', 'DEV2', $other, $now) === true, 'コードの確認後は通る');
check($devices->check('u1', 'DEV2', $curve, $now) === false, '確認時と違う公開鍵では通らない');

// 失効の記録は初回端末判定からも消さない。再確認が済んだときだけ再登録できる。
$fake->documents['/users/u1/trustedDevices/DEV2']['fields']['revoked'] = ['booleanValue' => true];
check($devices->curveOf('u1', 'DEV2') === null, '失効した公開鍵を返さない');
check(!$devices->check('u1', 'DEV2', $other, $now), '失効端末を自動で再登録しない');
$devices->trust('u1', 'DEV2', $other, $now);
check($devices->check('u1', 'DEV2', $other, $now), '新しいメール確認後だけ失効を解除する');

// 他のアカウントには影響しない。
check($devices->check('u2', 'DEV1', $other, $now) === true, '別のアカウントの最初の端末は別に扱う');
check($devices->hasAny('u3') === false, '記録の無いアカウントには確認済みの端末がない');

// Rules が使う照合パターン。+ は逃がし、/ の前のバックスラッシュは任意にする。
$pattern = TrustedDevices::curvePattern('a+b/c');
check($pattern === 'a\\+b\\\\?/c', '正規表現で意味を持つ文字だけを逃がす');
$fits = static fn(string $json): bool => preg_match('~^.*"curve25519:DEV":"' . $pattern . '".*$~s', $json) === 1;
check($fits('{"keys":{"curve25519:DEV":"a+b/c","ed25519:DEV":"x"}}'), '素の書き方に合う');
check($fits('{"keys":{"curve25519:DEV":"a+b\\/c"}}'), '/ にバックスラッシュが付く書き方にも合う');
check(!$fits('{"keys":{"curve25519:DEV":"a+b/d"}}') && !$fits('{"keys":{"curve25519:OTHER":"a+b/c"}}') && !$fits('{"note":"a+b/c"}'), '別の鍵・別の端末・別の場所に入った値には合わない');
$stored = $fake->documents['/users/u1/trustedDevices/DEV2']['fields'];
check($stored['curvePattern']['stringValue'] === TrustedDevices::curvePattern($other), '記録にはRules用のパターンも書く');

// 一覧で見分けるための名前。移行で記録した端末にも、次の確認のときに付く。
check(!isset($fake->documents['/users/u1/trustedDevices/DEV1']['fields']['label']), '移行した端末には名前が無い');
$before = count($fake->writes);
check($devices->check('u1', 'DEV1', $curve, $now, 'Pixel 8', 'android'), '名前付きでも確認済みの端末は通る');
check(($fake->documents['/users/u1/trustedDevices/DEV1']['fields']['label']['stringValue'] ?? '') === 'Pixel 8', '名前が無ければ書き足す');
$devices->check('u1', 'DEV1', $curve, $now, 'Pixel 8', 'android');
check(count($fake->writes) === $before + 1, '名前が同じなら書かない');
check(!$devices->check('u1', 'DEV1', $other, $now, 'なりすまし', 'web') && ($fake->documents['/users/u1/trustedDevices/DEV1']['fields']['label']['stringValue'] ?? '') === 'Pixel 8', '鍵が違う端末は名前を変えられない');
check(TrustedDevices::label("  Safari\n(iPhone)\u{0000}  ") === 'Safari (iPhone)', '名前から制御文字を除く');
check(mb_strlen(TrustedDevices::label(str_repeat('あ', 100))) === 40, '名前は40文字まで');
check(TrustedDevices::platform('ios') === '' && TrustedDevices::platform('web') === 'web', '種類は決まった値だけ');

// 一覧
$list = $devices->list('u1');
check(array_column($list, 'device') === ['DEV1', 'DEV2'] || array_column($list, 'device') === ['DEV2', 'DEV1'], '確認済みの端末を一覧にする');
check(($list[array_search('DEV1', array_column($list, 'device'))]['label'] ?? '') === 'Pixel 8', '一覧に名前を載せる');
check(!array_key_exists('curve25519', $list[0]), '一覧に公開鍵は載せない');

// 取り消し
$fake->documents['/users/u1/cryptoDevices/DEV2'] = ['fields' => ['json' => ['stringValue' => '{}']]];
$fake->documents['/users/u1/cryptoDevices/DEV2/oneTimeKeys/k1'] = ['fields' => []];
$fake->documents['/users/u1/cryptoDevices/DEV2/oneTimeKeys/k2'] = ['fields' => []];
$fake->documents['/users/u1/cryptoDevices/DEV1'] = ['fields' => ['json' => ['stringValue' => '{}']]];
$fake->documents['/users/u1/cryptoDevices/DEV1/oneTimeKeys/k1'] = ['fields' => []];
check($devices->revoke('u1', 'DEV2', $now + 60), '確認済みの端末を取り消せる');
check(($fake->documents['/users/u1/trustedDevices/DEV2']['fields']['revoked']['booleanValue'] ?? false) === true, '取り消すと失効の印を付ける');
check(($fake->documents['/users/u1/trustedDevices/DEV2']['fields']['curve25519']['stringValue'] ?? '') === $other, '失効しても記録は残す（同じ鍵で自動で戻らないように）');
check(!isset($fake->documents['/users/u1/cryptoDevices/DEV2']), '取り消した端末の公開鍵を消す');
check(!isset($fake->documents['/users/u1/cryptoDevices/DEV2/oneTimeKeys/k1']) && !isset($fake->documents['/users/u1/cryptoDevices/DEV2/oneTimeKeys/k2']), 'ワンタイム鍵も消す');
check(isset($fake->documents['/users/u1/cryptoDevices/DEV1']) && isset($fake->documents['/users/u1/cryptoDevices/DEV1/oneTimeKeys/k1']), 'ほかの端末の鍵には触れない');
check(!$devices->check('u1', 'DEV2', $other, $now) && !$devices->trusted('u1', 'DEV2', $other), '取り消した端末は通らない');
check(array_column($devices->list('u1'), 'device') === ['DEV1'], '取り消した端末は一覧から外れる');
check(!$devices->revoke('u1', 'DEV2', $now) && !$devices->revoke('u1', 'NOPE', $now), '取り消し済み・記録の無い端末は取り消せない');
check($devices->trusted('u1', 'DEV1', $curve) && !$devices->trusted('u1', 'DEV1', $other) && !$devices->trusted('u9', 'DEV1', $curve), 'trusted は最初の端末として登録しない');
check(!isset($fake->documents['/users/u9/trustedDevices/DEV1']), 'trusted は記録を作らない');
$devices->trust('u1', 'DEV2', $other, $now + 120, 'iPad', 'web');
check($devices->check('u1', 'DEV2', $other, $now) && count($devices->list('u1')) === 2, 'メールの確認をやり直せば戻せる');

// ed25519 の固定とアカウント単位ロック。
$lockDir = sys_get_temp_dir() . '/rinowa-trusted-lock-' . bin2hex(random_bytes(6));
$ed1 = 'e+d/1' . str_repeat('E', 38);
$ed2 = 'e+d/2' . str_repeat('F', 38);
$locked = new TrustedDevices($fake, 'https://store.example/docs', $lockDir);
check($locked->check('u_pin', 'DEV_PIN', $curve, $now, 'Pixel', 'android', $ed1) === true, 'ed25519 付きで最初の端末を記録できる');
$pinFields = $fake->documents['/users/u_pin/trustedDevices/DEV_PIN']['fields'];
check(($pinFields['ed25519']['stringValue'] ?? '') === $ed1, 'ed25519 を記録する');
check(($pinFields['ed25519Pattern']['stringValue'] ?? '') === TrustedDevices::curvePattern($ed1), 'ed25519Pattern も Rules 向けに記録する');
check($locked->check('u_pin', 'DEV_PIN', $curve, $now, 'Pixel', 'android', $ed1) === true, '一致する ed25519 は通る');
check($locked->check('u_pin', 'DEV_PIN', $curve, $now, 'Pixel', 'android', $ed2) === false, '食い違う ed25519 は拒否する');
check($locked->check('u_pin', 'DEV_PIN', $curve, $now, 'Pixel', 'android') === true, 'ed25519 を送らない旧クライアントとの互換を保つ');
check(is_file($lockDir . '/' . hash('sha256', 'u_pin') . '.lock'), 'アカウント単位の排他ロックファイルを作る');
foreach (glob($lockDir . '/*') ?: [] as $f) @unlink($f);
@rmdir($lockDir);

// Firestore が答えないときは、通さない。
$fake->failWith = 503;
$failed = false;
try { $devices->check('u9', 'DEV1', $curve, $now); } catch (RuntimeException $error) { $failed = $error->getMessage() === 'trusted_devices_unavailable'; }
check($failed, '記録を確認できないときは、最初の端末として通さずに失敗する');
echo "PASS trusted devices\n";
