<?php
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8'); header('Cache-Control: no-store');
require_once __DIR__ . '/account_service.php';
require_once __DIR__ . '/api_guard.php';
require_once __DIR__ . '/RequestHeaders.php';
// 共通部品がどれを読み込むかに頼らない。ここで使うものは全部ここで読む。
require_once __DIR__ . '/MailRecipientQuota.php';
require_once __DIR__ . '/DeviceVerification.php';
require_once __DIR__ . '/TrustedDevices.php';
require_once __DIR__ . '/DriveSessionStore.php';
requirePost();
// Web は Origin が付く。Android は付かないので、あるときだけ自サイトと照合する。
// 独自ヘッダーは別サイトのページからは付けられない。
requireSameSite(true);
apiRate('device');
$uid = verifyIdToken(bearerToken(), false, true); apiAuthorized('device', $uid);

try {
    $user = accountUser($uid);
    if (!($user['emailVerified'] ?? false) && !empty($user['passwordHash'])) fail(403, 'email_unverified');
    $input = boundedJson(4096);
    $kind = (string) ($input['kind'] ?? '');
    $device = (string) ($input['device'] ?? ''); $curve = (string) ($input['curve25519'] ?? '');
    $ed25519 = (string) ($input['ed25519'] ?? '');
    if (!DeviceVerification::validDevice($device) || !DeviceVerification::validCurve($curve)) fail(400, 'bad_request');
    // 署名の鍵も記録する。無いままだと、確認済みの端末の署名の鍵だけを、あとから差し替えられる。
    if (($kind === 'status' || $kind === 'verify') && !DeviceVerification::validCurve($ed25519)) fail(400, 'bad_request');

    // 一覧で見分けるための名前。端末が名乗るだけのもので、確認には使わない。
    $label = TrustedDevices::label((string) ($input['label'] ?? ''));
    $platform = TrustedDevices::platform((string) ($input['platform'] ?? ''));

    $trusted = TrustedDevices::live();
    // 確認済みか。このアカウントで最初の端末なら、守る相手がいないのでその場で確認済みにし合言葉を返す。
    if ($kind === 'status') {
        $checked = $trusted->checkWithSecret($uid, $device, $curve, $ed25519, time(), $label, $platform);
        $reply = ['verified' => $checked['verified']];
        if ($checked['secret'] !== '') {
            $reply['secret'] = $checked['secret'];
            $trusted->pinEmail($uid, (string) ($user['email'] ?? ''));
        }
        echo json_encode($reply); exit;
    }
    // 端末の印の入ったログインの証明・端末の一覧・取り消し・通知登録解除・退会は、合言葉を持つ確認済み端末からだけ。
    // パスワードや公開鍵（cryptoDevices）を知るだけの未確認端末に、本人の端末を締め出させない。
    if (in_array($kind, ['session', 'list', 'revoke', 'unregister-push', 'delete-account'], true)) {
        $secret = (string) ($input['secret'] ?? '');
        if (!$trusted->trusted($uid, $device, $curve, $secret)) fail(403, 'not_trusted');
        if ($kind === 'session') {
            $trusted->pinEmail($uid, (string) ($user['email'] ?? ''));
            $key = json_decode((string) file_get_contents(SERVICE_KEY), true, 8, JSON_THROW_ON_ERROR);
            $token = DeviceSession::token($uid, $device, $key, time());
            $trusted->sessionOpened($uid, $device, time());
            echo json_encode(['token' => $token]); exit;
        }
        if ($kind === 'list') {
            $rows = array_map(static fn(array $row): array => $row + ['current' => $row['device'] === $device], $trusted->list($uid));
            echo json_encode(['devices' => $rows], JSON_UNESCAPED_UNICODE); exit;
        }
        if ($kind === 'unregister-push') {
            $pushDevice = (string) ($input['pushDevice'] ?? '');
            if (!TrustedDevices::validPushDevice($pushDevice)) fail(400, 'bad_request');
            echo json_encode(['removed' => $trusted->unregisterPush($uid, $pushDevice)]); exit;
        }
        if ($kind === 'delete-account') {
            // 開いたままの端末を触った人には消させない。パスワードや Google で、たった今本人確認した証明を求める。
            // 端末の印の証明は、開くだけで新しくなるので、本人確認の代わりにはならない。
            $proof = verifyIdTokenClaims(bearerToken());
            if ($proof['provider'] === 'custom' || $proof['authTime'] < time() - 900) fail(401, 'reauth_required');
            // 端末の記録が消えると、もうここへは来られない。Drive の接続を先に切る。
            DriveSessionStore::live()->disconnect($uid);
            $trusted->eraseAllDevices($uid);
            accountRequest('delete', ['localId' => $uid], true);
            echo json_encode(['deleted' => true]); exit;
        }
        $target = (string) ($input['target'] ?? '');
        if (!DeviceVerification::validDevice($target)) fail(400, 'bad_request');
        // 自分自身はログアウトで外す。ここで取り消すと、確認済みの端末が1台も残らないことがある。
        if ($target === $device) fail(400, 'self');
        echo json_encode(['revoked' => $trusted->revoke($uid, $target, time())]); exit;
    }

    $secrets = '/home/rinowa/rinowa-secrets';
    $keyPath = $secrets . '/device-verify.key';
    if (!is_readable($keyPath)) {
        // 初回生成の競合と権限露出を防ぐため、排他ロックの下で 0600 の一時ファイルから原子的に配置する。
        $lock = @fopen($keyPath . '.lock', 'c+b');
        if ($lock === false || !flock($lock, LOCK_EX)) fail(503, 'service_unavailable');
        try {
            @chmod($keyPath . '.lock', 0600);
            if (!is_readable($keyPath)) {
                $tmp = $keyPath . '.tmp.' . bin2hex(random_bytes(8));
                if (file_put_contents($tmp, bin2hex(random_bytes(32))) === false || !chmod($tmp, 0600) || !rename($tmp, $keyPath)) {
                    @unlink($tmp);
                    fail(503, 'service_unavailable');
                }
            }
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }
    $key = trim((string) file_get_contents($keyPath));
    if ($key === '') fail(503, 'service_unavailable');
    $verification = new DeviceVerification($secrets . '/device-verify', $key);

    if ($kind === 'request') {
        $email = $trusted->pinnedEmail($uid) ?? (string) ($user['email'] ?? '');
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) fail(409, 'no_email');
        // 連打は端末ごとの間隔制限で先に止め、メールの宛先上限は実際に送るときだけ使う。
        $issued = $verification->issue($uid, $device, $curve, time());
        if (isset($issued['retryAfter'])) { header('Retry-After: ' . $issued['retryAfter']); fail(429, 'too_soon'); }
        $retry = MailRecipientQuota::consume($secrets . '/device-mail-quota', $email, time());
        if ($retry > 0) { header('Retry-After: ' . $retry); fail(429, 'mail_limit'); }
        try {
            accountSend($email, 'Rinowa の認証コード', "Rinowa の認証コード: {$issued['code']}\n\n" .
                "このコードは10分間有効です。新しい端末でRinowaにログインするために、画面に入力してください。\n" .
                "心当たりがない場合は、このメールを無視してください。コードは他の人に教えないでください。\n");
        } catch (Throwable $error) { fail(503, 'mail_unavailable'); }
        echo json_encode(['ok' => true, 'retryAfter' => 60]); exit;
    }
    if ($kind === 'verify') {
        $result = $verification->verify($uid, $device, $curve, (string) ($input['code'] ?? ''), time());
        if ($result !== 'ok') { echo json_encode(['verified' => false, 'reason' => $result]); exit; }
        $secret = $trusted->trust($uid, $device, $curve, $ed25519, time(), $label, $platform);
        echo json_encode(['verified' => true, 'secret' => $secret]); exit;
    }
} catch (Throwable $error) {
    // 原因は記録し、利用者へはコードだけ返す。コードやメールアドレスは書かない。
    error_log('device-verify: ' . get_class($error) . ': ' . $error->getMessage());
    fail(503, 'service_unavailable');
}
fail(400, 'bad_request');
