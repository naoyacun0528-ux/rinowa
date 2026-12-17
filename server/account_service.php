<?php
declare(strict_types=1);
require_once __DIR__ . '/push_auth.php';
require_once __DIR__ . '/MailRecipientQuota.php';

function accountServiceFailure(bool $throwOnFailure): never
{
    if ($throwOnFailure) throw new RuntimeException("service_unavailable");
    fail(503, "service_unavailable");
}

function accountAccessToken(bool $throwOnFailure = false): string
{
    try {
        return serviceAccountToken('https://www.googleapis.com/auth/identitytoolkit', '/home/rinowa/rinowa-secrets/.account_access');
    } catch (RuntimeException $error) {
        accountServiceFailure($throwOnFailure);
    }
}

function accountRequest(string $action, array $input, bool $throwOnFailure = false): array
{
    // 触るのは Firebase Authentication の情報だけ。Firestore やメッセージの文書は読まない。
    [$status, $response] = httpPostJson('https://identitytoolkit.googleapis.com/v1/projects/' . PROJECT_ID . '/accounts:' . $action, $input, ['Authorization: Bearer ' . accountAccessToken($throwOnFailure)]);
    $result = json_decode((string) $response, true);
    if ($status < 200 || $status >= 300 || !is_array($result)) {
        if ($throwOnFailure) throw new RuntimeException('account_request_failed');
        fail($status >= 500 ? 503 : 400, 'account_request_failed');
    }
    return $result;
}

/** accounts:lookup の要求。並列の束に入れて送るために、送らずに形だけ返す。 */
function accountLookupRequest(string $uid): array
{
    return [
        'url' => 'https://identitytoolkit.googleapis.com/v1/projects/' . PROJECT_ID . '/accounts:lookup',
        'method' => 'POST',
        'body' => ['localId' => [$uid]],
        'headers' => ['Authorization: Bearer ' . accountAccessToken()],
    ];
}

function accountUser(string $uid): array
{
    // 同じHTTP要求での重複照合だけを避ける。要求をまたぐ失効判定のキャッシュは持たない。
    static $checked = [];
    if (isset($checked[$uid])) return $checked[$uid];
    $users = accountRequest('lookup', ['localId' => [$uid]])['users'] ?? [];
    $user = $users[0] ?? [];
    if (($user['localId'] ?? '') !== $uid || ($user['disabled'] ?? false)) fail(403, 'account_unavailable');
    return $checked[$uid] = $user;
}

function accountAction(string $action, array $input): array
{
    $config = json_decode((string) file_get_contents(__DIR__ . '/firebase-public.json'), true);
    [$status, $response] = httpPostJson('https://identitytoolkit.googleapis.com/v1/accounts:' . $action . '?key=' . rawurlencode($config['apiKey']), $input, []);
    $result = json_decode((string) $response, true);
    if ($status < 200 || $status >= 300 || !is_array($result)) fail(400, 'invalid_link');
    return $result;
}

function accountSend(string $email, string $subject, string $body): void
{
    if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strpbrk($email, "\r\n") !== false) throw new RuntimeException('invalid_email');
    $configPath = '/home/rinowa/rinowa-secrets/rinowa-mail.json';
    if (!is_readable($configPath)) throw new RuntimeException('mail_unavailable');
    $config = json_decode((string) file_get_contents($configPath), true);
    require_once '/home/rinowa/rinowa-secrets/vendor/autoload.php';
    $mail = new PHPMailer\PHPMailer\PHPMailer(true);
    try {
        // 既定はこのサーバーのメール機能で出す（パスワードが要らない）。別のサーバーから出すときだけ、設定に host を書く。
        if (($config['host'] ?? '') === '') {
            $mail->isMail();
        } else {
            $mail->isSMTP(); $mail->Host = $config['host']; $mail->SMTPAuth = true;
            $mail->Username = $config['username']; $mail->Password = $config['password'];
            $mail->SMTPSecure = PHPMailer\PHPMailer\PHPMailer::ENCRYPTION_SMTPS; $mail->Port = 465;
        }
        // 設定に鍵があれば DKIM で署名する。対になる公開鍵は DNS の <selector>._domainkey に置く。
        $dkim = $config['dkim'] ?? null;
        if (is_array($dkim) && is_readable((string) ($dkim['key'] ?? ''))) {
            $mail->DKIM_domain = substr((string) strrchr($config['from'], '@'), 1);
            $mail->DKIM_selector = (string) ($dkim['selector'] ?? '');
            $mail->DKIM_private = (string) $dkim['key'];
            $mail->DKIM_identity = $config['from'];
        }
        $mail->Timeout = 15; $mail->CharSet = 'UTF-8'; $mail->SMTPDebug = 0;
        $mail->setFrom($config['from'], 'Rinowa'); $mail->Sender = $config['from']; $mail->addAddress($email);
        $mail->Subject = $subject; $mail->Body = $body; $mail->send();
    } catch (Throwable $error) { throw new RuntimeException('mail_unavailable'); }
}

function accountVerify(array $user, ?int &$retryAfter = null): bool
{
    if (($user['emailVerified'] ?? false) === true) return true;
    $email = $user['email'] ?? ''; if (!filter_var($email, FILTER_VALIDATE_EMAIL)) fail(400, 'invalid_email');
    $path = '/home/rinowa/rinowa-secrets/mail-state/' . hash('sha256', $user['localId']) . '.verify';
    $lock = fopen($path, 'c+'); if ($lock === false || !flock($lock, LOCK_EX)) fail(503, 'mail_unavailable');
    try {
        $old = trim(stream_get_contents($lock)); $record = json_decode($old, true);
        $sentAt = ctype_digit($old) ? (int) $old : (int) ($record['sentAt'] ?? 0);
        if ($sentAt > time() - 60) { $retryAfter = max(1, $sentAt + 60 - time()); return true; }
        if (is_array($record) && ($record['attemptAt'] ?? 0) > time() - 60) { $retryAfter = max(1, (int) $record['attemptAt'] + 60 - time()); return false; }
        $retryAfter = MailRecipientQuota::consume('/home/rinowa/rinowa-secrets/mail-recipient-quota', $email, time());
        if ($retryAfter > 0) return false;
        // 一度きりのリンクを作る前に予約する。残すのはアカウントIDだけ。
        $record = ['uid' => $user['localId'], 'sentAt' => 0, 'attemptAt' => time(), 'attempts' => (int) ($record['attempts'] ?? 0) + 1];
        rewind($lock); ftruncate($lock, 0); fwrite($lock, json_encode($record)); fflush($lock); chmod($path, 0600);
        try {
        $link = accountRequest('sendOobCode', ['requestType' => 'VERIFY_EMAIL', 'email' => $email, 'returnOobLink' => true], true)['oobLink'] ?? '';
        parse_str((string) parse_url($link, PHP_URL_QUERY), $params);
        $code = $params['oobCode'] ?? ''; if ($code === '') return false;
        $url = 'https://rinowa.net/app/?mode=verifyEmail&oobCode=' . rawurlencode($code);
        accountSend($email, 'Rinowaのメールアドレスを確認してください', "Rinowaへの登録を完了するには、以下のリンクを開いてください。\n\n$url\n\n心当たりがない場合は、このメールを破棄してください。\nパスワードをメールでお尋ねすることはありません。\nこのメールは送信専用です。\n"); }
        catch (Throwable $error) { return false; }
        $record['sentAt'] = time();
        rewind($lock); ftruncate($lock, 0); fwrite($lock, json_encode($record)); fflush($lock);
        return true;
    } finally { flock($lock, LOCK_UN); fclose($lock); }
}

function accountComplete(array $user): bool
{
    if (($user['emailVerified'] ?? false) !== true) fail(403, 'email_unverified');
    $email = $user['email'] ?? '';
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) return true;
    // この仕組みを入れる前に作られたアカウントには、ようこそメールを送らない。
    if ((int) ($user['createdAt'] ?? 0) < 1791126000000) return true;
    $path = '/home/rinowa/rinowa-secrets/mail-state/' . hash('sha256', $user['localId']) . '.complete';
    $lock = fopen($path, 'c+'); if ($lock === false || !flock($lock, LOCK_EX)) fail(503, 'mail_unavailable');
    try {
        $old = trim(stream_get_contents($lock));
        $record = json_decode($old, true);
        if (ctype_digit($old) || (is_array($record) && ($record['sentAt'] ?? 0) > 0)) return true;
        // 予約に入れるのはアカウントIDだけ。リンク・パスワード・メッセージは保存しない。
        rewind($lock); ftruncate($lock, 0); fwrite($lock, json_encode(['uid' => $user['localId'], 'sentAt' => 0])); fflush($lock); chmod($path, 0600);
        try { accountSend($email, 'Rinowaへの登録が完了しました', "Rinowaへの登録が完了しました。\n\n以下からRinowaを開けます。\nhttps://rinowa.net/app/\n\nこのメールにパスワードや会話の内容は含まれていません。\nこのメールは送信専用です。\n"); }
        catch (Throwable $error) { return false; }
        rewind($lock); ftruncate($lock, 0); fwrite($lock, json_encode(['uid' => $user['localId'], 'sentAt' => time()])); fflush($lock);
        return true;
    } finally { flock($lock, LOCK_UN); fclose($lock); }
}
