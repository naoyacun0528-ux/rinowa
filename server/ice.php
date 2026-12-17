<?php
/**
 * 通話に使う ICE サーバーの一覧をアプリに渡す。
 *
 * アプリの定数ではなくサーバーの窓口にしている理由は2つ。大事なのは2つ目。
 *
 *  1. **TURN の資格情報は短命でなければならない。** APK に焼いた固定のパスワードは
 *     1分ほどで抜き出せ、そのあと中継は他人の無料の帯域になる。標準の答え
 *     （TURN REST API）は、利用者名を `<期限のUNIX時刻>:<uid>`、パスワードを
 *     HMAC-SHA1(利用者名, 共有秘密) にするもので、秘密を持つサーバーが要る。それがここ。
 *
 *  2. **TURN の提供元は変わる。** いまは公開の試験用中継で、明日は Cloudflare か
 *     VPS 上の coturn かもしれない。一覧をアプリが持っていると、変更のたびに
 *     アプリのリリースとダウンロードが要り、半分の端末が古い一覧のまま動く時間ができる。
 *     ここならファイルを1つ直すだけ。
 *
 * 認証は push.php と同じ形。Firebase の ID トークンを Google の証明書で検証し、
 * uid は呼び出し元の自己申告ではなくトークンから取る。それが無ければ、この窓口は
 * インターネット全体への無料の中継になる。
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

require_once __DIR__ . '/push_auth.php';
require_once __DIR__ . '/api_guard.php';
require_once __DIR__ . '/RequestHeaders.php';

requirePost();

apiRate('ice');

// 通話の開始ごとに来る。TURNの資格情報は普段キャッシュから出るので、照会と並べる通信がない。
// 有効と確かめた結果を60秒だけ使い回す。
$uid = verifyIdTokenRecent(bearerToken());
apiAuthorized('ice', $uid);

// -----------------------------------------------------------------------------------------
// 一覧
// -----------------------------------------------------------------------------------------

$servers = [
    // STUN は費用ゼロで、家庭の回線の大半はそれだけで解決する。
    ['urls' => ['stun:stun.l.google.com:19302']],
    ['urls' => ['stun:stun1.l.google.com:19302']],
];
$expiry = time() + 1800; // STUN だけで返すときの再取得の期限。TURN の許可ではない。

/**
 * TURN。
 *
 * turn_secret.php があればそこから埋める。あのファイルは提供元のホストと共有秘密を
 * 持っていて、keystore.properties と同じ理由でリポジトリに入れていない。無ければ
 * この窓口は STUN だけで答え、同じ回線の2台の通話は動き続ける。秘密が無いときは
 * 壊れるのではなく落ちるべき。
 */
// 秘密ファイルは公開ディレクトリ外の /home/rinowa/rinowa-secrets/ を優先し、未移行時だけ同階層へフォールバックする。
$turnSecretsDir = '/home/rinowa/rinowa-secrets';
$resolveTurnFile = static function (string $name) use ($turnSecretsDir): ?string {
    foreach ([$turnSecretsDir . '/' . $name, __DIR__ . '/' . $name] as $candidate) {
        if (is_file($candidate)) return $candidate;
    }
    return null;
};

$secretFile = $resolveTurnFile('turn_secret.php');
$cloudflareFile = $resolveTurnFile('turn_cloudflare.php');
$staticFile = $resolveTurnFile('turn_static.php');
if ($secretFile !== null) {
    /** @var array{host:string, secret:string, ttl?:int} $turn */
    $turn = require $secretFile;

    $ttl = max(60, min(172800, (int)($turn['ttl'] ?? 3600)));
    $expiry = time() + $ttl;
    $username = $expiry . ':' . $uid;
    $credential = base64_encode(hash_hmac('sha1', $username, $turn['secret'], true));

    $servers[] = [
        'urls' => [
            'turn:' . $turn['host'] . '?transport=udp',
            // TCP も入れる。UDP を丸ごと落とす回線があり、そこでは UDP でしか
            // 届かない中継は中継として存在しないのと同じ。
            'turn:' . $turn['host'] . '?transport=tcp',
        ],
        'username' => $username,
        'credential' => $credential,
    ];
} elseif ($cloudflareFile !== null) {
    /**
     * Cloudflare Realtime TURN。
     *
     * Cloudflare は HMAC の方式を使わず、長期のトークンで API を叩いて資格情報を
     * 発行する。そのトークンはここに留まり、**アプリには絶対に渡らない**。アプリが
     * 見るのは、返ってきた数時間ぶんの資格情報だけ。APK を分解しても、出てくるのは
     * すでに期限切れのもの。
     *
     * ここでの失敗はわざと柔らかい。応答には STUN が残るので、Cloudflare の障害が
     * 奪うのは中継であって、発信そのものではない。
     */
    $cloudflare = cloudflareIceServers(require $cloudflareFile);
    if ($cloudflare !== null) {
        $servers = array_merge($servers, $cloudflare['servers']);
        $expiry = $cloudflare['expiresAt'];
    }
} elseif ($staticFile !== null) {
    // HMAC ではなく固定の資格情報を出す提供元。弱いほうの構成が変数の中に隠れず、
    // ファイル一覧の上で見えるように、別ファイルに分けてある。
    $servers = array_merge($servers, require $staticFile);
}

/**
 * Cloudflare に短命の TURN 資格情報を求める。
 *
 * 有効期間のほとんどはディスクにキャッシュする。無いと、どこで発信しても、この共有
 * ホストから Cloudflare への往復が、端末が候補を集め始める前に入る。毎回同じ値のために、
 * すべての通話の頭に数秒足すことになる。
 *
 * @return array{servers: array<int, array<string, mixed>>, expiresAt: int}|null 失敗したら null。呼び出し側は
 *   何も返さずに終わるのではなく STUN に落ちる。
 */
function cloudflareIceServers(array $config): ?array
{
    require_once __DIR__ . '/TurnCredentialCache.php';
    return TurnCredentialCache::obtain('/home/rinowa/rinowa-secrets/.turn_cloudflare', $config,
        static function(string $keyId, string $token, int $ttl): mixed {
            [$status, $body] = httpPostJson(
                "https://rtc.live.cloudflare.com/v1/turn/keys/$keyId/credentials/generate-ice-servers",
                ['ttl' => $ttl], ["Authorization: Bearer $token"]);
            if ($status < 200 || $status >= 300) return null;
            $decoded = json_decode($body, true);
            return is_array($decoded) ? ($decoded['iceServers'] ?? null) : null;
        });
}

echo json_encode([
    'iceServers' => $servers,
    // 絶対期限と残り秒数を両方返す。クライアントは残り秒数で時計のずれを避け、期限前に更新する。
    'expiresAt' => $expiry,
    'expiresIn' => max(0, $expiry - time()),
]);
