<?php
/**
 * サーバー側の認証。必要な Rinowa の窓口で共有する。
 *
 * push.php から切り出してある。ice.php も、そのあとに増えるものも、トークンを*同じ*
 * やり方で検証するため。署名の検査が2つあると、微妙に間違える場所が2つになり、
 * 間違っているのはいつも誰も見ていないほう。
 *
 * include しただけでは何も動かない。定義するだけ。
 */

declare(strict_types=1);

const PROJECT_ID    = 'echo-cfe37';
const SERVICE_KEY   = '/home/rinowa/rinowa-secrets/service-account.json';
const GOOGLE_CERTS  = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const FCM_ENDPOINT  = 'https://fcm.googleapis.com/v1/projects/' . PROJECT_ID . '/messages:send';
const FIRESTORE     = 'https://firestore.googleapis.com/v1/projects/' . PROJECT_ID . '/databases/(default)/documents';

const TOKEN_CACHE    = '/home/rinowa/rinowa-secrets/.access_token';
const CERT_CACHE     = '/home/rinowa/rinowa-secrets/.google_certs';

/** 取り消した端末の目印の置き場所。書くのは TrustedDevices。 */
const DEVICE_MARKS  = '/home/rinowa/rinowa-secrets/trusted-locks';

/**
 * 端末の印の無い証明を断るか。
 * 切り替えの間だけ false にしていた。2026-12-23 に、本番で新しい証明が使われたのを見てから true にした。
 */
const DEVICE_PROOF_REQUIRED = true;

function fail(int $status, string $code): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    // コードだけを返す。要求のどこが悪かったかは書かない。認証の窓口で詳しいエラーを
    // 返すのは、探る側への道具になる。
    echo json_encode(['error' => $code]);
    exit;
}

function base64UrlDecode(string $input): string
{
    if (!preg_match('/^[A-Za-z0-9_-]+$/D', $input)) fail(401, 'bad_token');
    $decoded = base64_decode(strtr($input, '-_', '+/') . str_repeat('=', (4 - strlen($input) % 4) % 4), true);
    if ($decoded === false) fail(401, 'bad_token');
    return $decoded;
}

function base64UrlEncode(string $input): string
{
    return rtrim(strtr(base64_encode($input), '+/', '-_'), '=');
}

function httpGet(string $url, array $headers = []): ?string
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER     => $headers,
        CURLOPT_TIMEOUT        => 10,
    ]);
    $response = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    unset($ch);
    return ($status >= 200 && $status < 300 && is_string($response)) ? $response : null;
}

function httpDelete(string $url, array $headers = []): bool
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CUSTOMREQUEST  => 'DELETE',
        CURLOPT_HTTPHEADER     => $headers,
        CURLOPT_TIMEOUT        => 10,
    ]);
    curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    unset($ch);
    return $status >= 200 && $status < 300;
}

function httpPostJson(string $url, array $payload, array $headers): array
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POST           => true,
        CURLOPT_POSTFIELDS     => json_encode($payload, JSON_UNESCAPED_UNICODE),
        CURLOPT_HTTPHEADER     => array_merge(['Content-Type: application/json'], $headers),
        CURLOPT_TIMEOUT        => 15,
    ]);
    $response = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    unset($ch);
    return [$status, is_string($response) ? $response : ''];
}

/**
 * Firebase の ID トークンを検証し、その uid を返す。
 *
 * 署名、発行者、対象、期限を見る。どれか1つでも飛ばすと検査は飾りになる。検証していない
 * JWT は呼び出し元が書いた文字列でしかなく、その uid は好きに打った値でしかない。
 *
 * [$anyDevice] は、まだ確認していない端末も使う窓口（登録のメールと、端末の確認そのもの）だけで true にする。
 */
function verifyIdToken(string $jwt, bool $allowUnverified = false, bool $anyDevice = false): string
{
    $claims = verifyIdTokenClaims($jwt, $allowUnverified);
    if (!$anyDevice) requireDevice($claims);
    require_once __DIR__ . '/account_service.php';
    require_once __DIR__ . '/AccountTokenStatus.php';
    // 署名検証後のUIDでAuthenticationだけを照合する。会話本文にはアクセスしない。
    if (!AccountTokenStatus::current(accountUser($claims['uid']), $claims['uid'], $claims['authTime'])) fail(401, 'session_revoked');
    return $claims['uid'];
}

/**
 * 有効だった照会結果を覚える場所。通知・写真・動画・通話の準備で共有する。
 *
 * アカウント状態の照会は1回約0.3秒かかる。有効と確かめた結果だけを60秒覚え、その間は照会しない。
 * 退会・無効化・ログインの失効が反映されるまで、最大でこの秒数だけ遅れる。
 */
function accountStatusCache(int $seconds = 60): AccountStatusCache
{
    require_once __DIR__ . '/AccountTokenStatus.php';
    require_once __DIR__ . '/AccountStatusCache.php';
    return new AccountStatusCache('/home/rinowa/rinowa-secrets/account-status', $seconds);
}

/** 写真・動画・通話の準備のように、短い間に何度も来る窓口で使う。 */
function verifyIdTokenRecent(string $jwt, int $seconds = 60): string
{
    $claims = verifyIdTokenClaims($jwt);
    requireDevice($claims);
    require_once __DIR__ . '/account_service.php';
    $cache = accountStatusCache($seconds);
    if (!$cache->current($claims['uid'], $claims['authTime'], time(), static fn(): array => accountUser($claims['uid']))) {
        fail(401, 'session_revoked');
    }
    return $claims['uid'];
}

/** メールで確認済みの端末からの要求か。パスワードを知っているだけの人の証明には、端末の印が無い。 */
function requireDevice(array $claims): void
{
    require_once __DIR__ . '/DeviceSession.php';
    if (DeviceSession::accepted($claims, DEVICE_MARKS)) return;
    // 印があるのに断るのは、取り消された端末。切り替えの間でも通さない。
    if (DEVICE_PROOF_REQUIRED || $claims['provider'] === 'custom') fail(403, 'device_required');
}

/**
 * 署名・発行者・期限・ログイン方法だけを確かめる。アカウント状態の照会はしない。
 * 呼んだ側が、結果を使う前に必ずアカウント状態を確かめること。
 *
 * @return array{uid: string, authTime: int, provider: string, device: string}
 */
function verifyIdTokenClaims(string $jwt, bool $allowUnverified = false): array
{
    if (strlen($jwt) > 16384) fail(401, 'bad_token');
    $parts = explode('.', $jwt);
    if (count($parts) !== 3) fail(401, 'bad_token');

    [$rawHeader, $rawPayload, $rawSignature] = $parts;
    $header  = json_decode(base64UrlDecode($rawHeader), true);
    $payload = json_decode(base64UrlDecode($rawPayload), true);
    if (!is_array($header) || !is_array($payload)) fail(401, 'bad_token');
    if (($header['alg'] ?? null) !== 'RS256' || !is_string($header['kid'] ?? null)) fail(401, 'bad_token');

    $certs = json_decode(readGoogleCerts(), true);
    $kid = $header['kid'] ?? '';
    if (!isset($certs[$kid])) {
        // Google が鍵を入れ替えた直後は、覚えている証明書に新しい鍵が無い。
        $certs = json_decode(refetchGoogleCerts() ?? '', true);
        if (!is_array($certs) || !isset($certs[$kid])) fail(401, 'unknown_key');
    }

    $publicKey = openssl_pkey_get_public($certs[$kid]);
    if ($publicKey === false) fail(500, 'key_error');

    $verified = openssl_verify(
        "$rawHeader.$rawPayload",
        base64UrlDecode($rawSignature),
        $publicKey,
        OPENSSL_ALGO_SHA256
    );
    if ($verified !== 1) fail(401, 'bad_signature');

    $now = time();
    if (($payload['aud'] ?? '') !== PROJECT_ID) fail(401, 'bad_audience');
    if (($payload['iss'] ?? '') !== 'https://securetoken.google.com/' . PROJECT_ID) fail(401, 'bad_issuer');
    if (!is_int($payload['exp'] ?? null) || $payload['exp'] <= $now) fail(401, 'expired');
    if (!is_int($payload['iat'] ?? null) || $payload['iat'] > $now + 60 || $payload['iat'] >= $payload['exp']) fail(401, 'bad_issued_at');
    if (!is_int($payload['auth_time'] ?? null) || $payload['auth_time'] > $now + 60) fail(401, 'bad_auth_time');

    $uid = $payload['sub'] ?? '';
    if (!is_string($uid) || $uid === '' || strlen($uid) > 128) fail(401, 'no_subject');
    if (!in_array($payload['firebase']['sign_in_provider'] ?? '', ['password', 'google.com', 'apple.com', 'oidc.line', 'custom'], true)) fail(403, 'unsupported_provider');
    if (!$allowUnverified && ($payload['firebase']['sign_in_provider'] ?? '') === 'password' && ($payload['email_verified'] ?? false) !== true) fail(403, 'email_unverified');
    // カスタムトークンは、このサーバーが端末を確かめたときにしか作らない。印の無いものは、その経路ではない。
    $device = $payload['firebase']['sign_in_provider'] === 'custom' ? ($payload['device'] ?? null) : '';
    if (!is_string($device) || ($device === '' && $payload['firebase']['sign_in_provider'] === 'custom')) fail(403, 'unsupported_provider');
    return ['uid' => $uid, 'authTime' => $payload['auth_time'], 'provider' => $payload['firebase']['sign_in_provider'], 'device' => $device];
}

/** Google はこれを入れ替える。要求ごとに取らず1時間キャッシュする。 */
function readGoogleCerts(): string
{
    if (is_readable(CERT_CACHE) && (time() - filemtime(CERT_CACHE)) < 3600) {
        return (string) file_get_contents(CERT_CACHE);
    }
    $fresh = httpGet(GOOGLE_CERTS);
    if ($fresh === null) {
        if (is_readable(CERT_CACHE)) return (string) file_get_contents(CERT_CACHE);
        fail(503, 'certs_unavailable');
    }
    writePrivateCache(CERT_CACHE, $fresh);
    return $fresh;
}

/**
 * 知らない鍵IDが来たときの取り直し。鍵IDは誰でも好きに書けるので、Google へ行くのは全体で1分に1回まで。
 * その1分の間は、直前の取り直しの結果（いまのキャッシュ）を返す。取れなければ null で、キャッシュは変えない。
 */
function refetchGoogleCerts(): ?string
{
    $stamp = @fopen(CERT_CACHE . '.retry', 'c+');
    if ($stamp === false) return null;
    try {
        if (!flock($stamp, LOCK_EX)) return null;
        if (time() - (int) stream_get_contents($stamp) < 60) {
            return is_readable(CERT_CACHE) ? (string) file_get_contents(CERT_CACHE) : null;
        }
        ftruncate($stamp, 0);
        rewind($stamp);
        fwrite($stamp, (string) time());
        fflush($stamp);
        $fresh = httpGet(GOOGLE_CERTS);
        if ($fresh === null || !is_array(json_decode($fresh, true))) return null;
        writePrivateCache(CERT_CACHE, $fresh);
        return $fresh;
    } finally {
        flock($stamp, LOCK_UN);
        fclose($stamp);
    }
}

/**
 * サービスアカウントの OAuth2 アクセストークン。自己署名の JWT を Google に渡して交換し、有効な間は $cachePath に覚える。
 *
 * 以前は、通知・Firestore 用（serviceAccessToken）とアカウント照会用（accountAccessToken）が、範囲と置き場所だけが違う
 * ほぼ同じ処理を別々に持っていた。署名の検査が2つあると、微妙に間違える場所が2つになる。
 *
 * 失敗は RuntimeException（'no_service_key' か 'oauth_failed'）。どう断るかは呼び出し側が決める。
 *
 * @param ?callable $exchange 試験用。署名した申請書（JWT）を受けて、Google の返事（配列）を返す。無ければ本物の通信をする。
 */
function serviceAccountToken(string $scope, string $cachePath, ?callable $exchange = null, string $keyPath = SERVICE_KEY): string
{
    if (is_readable($cachePath)) {
        $cached = json_decode((string) file_get_contents($cachePath), true);
        // 古い版が書いた記録は、期限の名前が違った（expires）。どちらも読む。
        $expires = is_array($cached) ? (int) ($cached['expires_at'] ?? $cached['expires'] ?? 0) : 0;
        if ($expires > time() + 60 && is_string($cached['token'] ?? null)) return $cached['token'];
    }

    $key = json_decode((string) @file_get_contents($keyPath), true);
    if (!is_array($key) || !isset($key['client_email'], $key['private_key'])) throw new RuntimeException('no_service_key');

    $now = time();
    $header = base64UrlEncode(json_encode(['alg' => 'RS256', 'typ' => 'JWT']));
    $claims = base64UrlEncode(json_encode([
        'iss'   => $key['client_email'],
        'scope' => $scope,
        'aud'   => 'https://oauth2.googleapis.com/token',
        'iat'   => $now,
        'exp'   => $now + 3600,
    ]));

    $signature = '';
    if (!openssl_sign("$header.$claims", $signature, $key['private_key'], OPENSSL_ALGO_SHA256)) throw new RuntimeException('oauth_failed');
    $assertion = "$header.$claims." . base64UrlEncode($signature);

    if ($exchange !== null) {
        $result = $exchange($assertion);
    } else {
        $ch = curl_init('https://oauth2.googleapis.com/token');
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_POST           => true,
            CURLOPT_POSTFIELDS     => http_build_query([
                'grant_type' => 'urn:ietf:params:oauth:grant-type:jwt-bearer',
                'assertion'  => $assertion,
            ]),
            CURLOPT_TIMEOUT        => 15,
        ]);
        $raw = curl_exec($ch);
        unset($ch);
        $result = json_decode((string) $raw, true);
    }
    if (!is_array($result) || !isset($result['access_token']) || !is_string($result['access_token'])) throw new RuntimeException('oauth_failed');

    writePrivateCache($cachePath, json_encode([
        'token'      => $result['access_token'],
        'expires_at' => $now + (int) ($result['expires_in'] ?? 3600),
    ]));

    return $result['access_token'];
}

/** 通知（FCM）と Firestore を読み書きするためのトークン。 */
function serviceAccessToken(): string
{
    try {
        return serviceAccountToken(
            'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore',
            TOKEN_CACHE,
        );
    } catch (RuntimeException $error) {
        fail(500, $error->getMessage());
    }
}

/** 同時要求の途中で、他のプロセスに不完全な認証キャッシュを読ませない。 */
function writePrivateCache(string $path, string $value): void
{
    $temporary = tempnam(dirname($path), '.auth-cache-');
    if ($temporary === false) fail(503, 'cache_unavailable');
    try {
        chmod($temporary, 0600);
        if (file_put_contents($temporary, $value, LOCK_EX) === false || !rename($temporary, $path)) {
            fail(503, 'cache_write_failed');
        }
    } finally {
        if (is_file($temporary)) unlink($temporary);
    }
}

function firestoreGet(string $path, string $accessToken): ?array
{
    $raw = httpGet(FIRESTORE . '/' . $path, ["Authorization: Bearer $accessToken"]);
    return $raw === null ? null : json_decode($raw, true);
}

/** 認可済み会話の公開メタデータだけを並列取得する。本文ドキュメントは渡さない。 */
function firestoreGetMany(array $paths, string $accessToken): array {
    require_once __DIR__ . '/HttpBatch.php';
    $requests = [];
    foreach ($paths as $path) $requests[$path] = ['url'=>FIRESTORE . '/' . $path, 'headers'=>["Authorization: Bearer $accessToken"]];
    $results = [];
    foreach (HttpBatch::send($requests) as $path => [$status, $raw]) {
        if ($status === 404) { $results[$path] = null; continue; }
        $document = json_decode($raw, true);
        if ($status < 200 || $status >= 300 || !is_array($document)) fail(503, 'push_metadata_unavailable');
        $results[$path] = $document;
    }
    return $results;
}
/**
 * アカウント状態の照会と、Firestoreの文書の取得を同時に行う。
 *
 * 照会を先に済ませると、通知が毎回約0.3秒遅れる。60秒以内に有効と確かめていれば照会を省き、
 * そうでなければ照会を文書の取得と並べて送る。照会が「有効」と返るまで、取得した文書は返さない。
 * 照会できない・無効のときは、文書を使わずに止める。
 *
 * @param array{uid: string, authTime: int} $claims verifyIdTokenClaims の結果
 */
function firestoreGetManyForAccount(array $claims, array $paths, string $accessToken, ?AccountStatusCache $cache = null, ?callable $send = null, ?int $now = null): array {
    require_once __DIR__ . '/HttpBatch.php';
    require_once __DIR__ . '/account_service.php';
    require_once __DIR__ . '/AccountTokenStatus.php';
    $now ??= time();
    $known = $cache?->peek($claims['uid'], $claims['authTime'], $now);
    if ($known === false) fail(401, 'session_revoked');
    $requests = [];
    if ($known === null) $requests['account'] = accountLookupRequest($claims['uid']);
    foreach ($paths as $path) $requests['doc:' . $path] = ['url'=>FIRESTORE . '/' . $path, 'headers'=>["Authorization: Bearer $accessToken"]];
    $replies = ($send ?? [HttpBatch::class, 'send'])($requests);
    if ($known === null) {
        [$status, $raw] = $replies['account'] ?? [0, ''];
        $current = AccountTokenStatus::fromLookup($status, $raw, $claims['uid'], $claims['authTime']);
        if ($current === null) fail(503, 'account_request_failed');
        if (!$current) {
            $cache?->forget($claims['uid']);
            fail(401, 'session_revoked');
        }
        $cache?->store($claims['uid'], json_decode($raw, true)['users'][0], $now);
    }
    // 取れなかった文書は firestoreGet と同じく null。会話が無ければ呼び出し側が断り、
    // 送信者のプロフィールが一時的に取れなくても、名前なしで通知は送れる。
    $results = [];
    foreach ($paths as $path) {
        [$status, $raw] = $replies['doc:' . $path] ?? [0, ''];
        $document = $status >= 200 && $status < 300 ? json_decode($raw, true) : null;
        $results[$path] = is_array($document) ? $document : null;
    }
    return $results;
}
function httpPostJsonMany(string $url, array $payloads, array $headers): array {
    require_once __DIR__ . '/HttpBatch.php';
    $requests = [];
    foreach ($payloads as $key => $payload) $requests[$key] = ['url'=>$url, 'method'=>'POST', 'body'=>$payload, 'headers'=>$headers];
    return HttpBatch::send($requests);
}

/** Firestore の REST 形式は、どの値も型のタグで包む。 */
function fieldString(array $document, string $name): ?string
{
    return $document['fields'][$name]['stringValue'] ?? null;
}

function fieldStringArray(array $document, string $name): array
{
    $values = $document['fields'][$name]['arrayValue']['values'] ?? [];
    return array_values(array_filter(array_map(
        static fn ($v) => $v['stringValue'] ?? null,
        $values
    )));
}
