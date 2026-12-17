<?php
/**
 * Rinowa — push 通知の送信。
 *
 * 配置先 https://rinowa.net/api/push.php
 *
 * ================================================================================
 * このファイルが読んでよいもの
 * ================================================================================
 *
 * このスクリプトは Firebase のサービスアカウントで認証する。サービスアカウントは
 * firestore.rules を丸ごと迂回する。あのファイルに書いた保護は全部——「管理者にも
 * 本文への特権的な読み取り経路を作らない」も含めて——このコードの前では効かない。
 *
 * だから制限はここに置く。読んでよいのは:
 *
 *   - conversations/{id}          呼び出し元が参加者か確かめるため
 *   - users/{uid}/devices         どこへ送るか知るため
 *   - users/{uid}/settings/app    受け取る側の通知設定のため
 *   - users/{senderUid}           本人確認済みの送信者の表示名のため
 *   - suspended/{uid}             運営が止めたアカウントには鳴らさないため
 *
 *   - conversations/{id}/messages 絶対に読まない。理由を問わず1件も。
 *
 * メッセージ本文は通知に載せない。受信端末が通常の権限で暗号文を取得して開く。
 *
 * 将来ここでメッセージの履歴が必要になったなら、その変更のほうが間違っている。
 * 別の方法を探すこと。
 *
 * ================================================================================
 * 認証
 * ================================================================================
 *
 * 呼び出し元は Firebase の ID トークンを送る。ここで Google の公開鍵に対して署名を
 * 検証し、uid はトークンから取る。要求の本文からは絶対に取らない。他人を名乗る
 * クライアントは、忘れられうる検査ではなく署名で弾かれる。
 */

declare(strict_types=1);
require_once __DIR__ . '/FcmRegistration.php';
require_once __DIR__ . '/PushRecipients.php';

header('Content-Type: application/json; charset=utf-8');

require_once __DIR__ . '/push_auth.php';
require_once __DIR__ . '/api_guard.php';
require_once __DIR__ . '/RequestHeaders.php';

// ---------------------------------------------------------------- 要求

requirePost();

apiRate('push');
$input = boundedJson();


// uid は検証済みのトークンから取る。本文が身元について何を言っていても無視する。
// アカウント状態の照会は、下で会話の取得と同時に行う。60秒以内に有効と確かめていれば省く
// （通知を約0.3秒遅らせないため）。
$claims = verifyIdTokenClaims(bearerToken());
$senderUid = $claims['uid'];
apiAuthorized('push', $senderUid);

if (!is_string($input['conversationId'] ?? null) || !preg_match('/^[A-Za-z0-9_-]{1,128}$/D', $input['conversationId'])) fail(400, 'bad_conversation');
foreach (['senderName', 'body', 'type', 'callId', 'messageId'] as $field) if (isset($input[$field]) && !is_string($input[$field])) fail(400, 'bad_request');
$conversationId = $input['conversationId'];
// 旧クライアントのbody/senderNameは型だけ確認し、本文・表示名としては使わない。
// 'message' か 'call'。既定は message。通話ができる前に作られたクライアントも、
// この項目の存在を知らないままこの窓口で動き続けられる。
$type           = (string) ($input['type'] ?? 'message');
$callId         = (string) ($input['callId'] ?? '');
$messageId = (string) ($input['messageId'] ?? '');
if ($messageId !== '' && !preg_match('/^[A-Za-z0-9_-]{1,128}$/D', $messageId)) fail(400, 'bad_message');
if (!in_array($type, ['message', 'call'], true)) fail(400, 'bad_type');
if ($type === 'call' && !preg_match('/^[A-Za-z0-9_-]{1,128}$/D', $callId)) fail(400, 'bad_call');

$accessToken = serviceAccessToken();

// 会話・送信者・通話の文書を、アカウント状態の照会と同時に取る。照会が有効と返るまで使わない。
$conversationPath = "conversations/$conversationId";
$profilePath = "users/" . rawurlencode($senderUid);
$callPath = "conversations/$conversationId/calls/$callId";
$first = firestoreGetManyForAccount(
    $claims,
    $type === 'call' ? [$conversationPath, $profilePath, $callPath] : [$conversationPath, $profilePath],
    $accessToken,
    accountStatusCache(),
);

// 参加者かどうか。これが無いと、アカウントさえあれば誰でもどの会話にも push できる。
$conversation = $first[$conversationPath];
if ($conversation === null) fail(404, 'no_conversation');

$memberIds = fieldStringArray($conversation, 'memberIds');
if (!in_array($senderUid, $memberIds, true)) fail(403, 'not_a_member');
if (count($memberIds) > 100) fail(403, 'bad_conversation');
if ($type === 'call') {
    $call = $first[$callPath];
    if (!$call || fieldString($call, 'callerId') !== $senderUid || fieldString($call, 'state') !== 'ringing') fail(403, 'not_a_ringing_caller');
}

// 旧Webは空の名前を送っていた。表示名は、認証済みの送信者のプロフィールから取る。
// 本文の文書はこの窓口では読まない。
$senderProfile = $first[$profilePath];
$profileName = trim(fieldString($senderProfile ?? [], 'displayName') ?? '');
$senderName = $profileName !== '' ? mb_substr($profileName, 0, 40) : 'ユーザー';

$recipients = pushRecipients($conversation, $memberIds, $senderUid);
if ($recipients === []) { echo json_encode(['sent' => 0]); exit; }

$isGroup = fieldString($conversation, 'type') === 'group';
$title   = $isGroup
    ? ((fieldString($conversation, 'title') ?: 'グループ'))
    : ($senderName !== '' ? $senderName : '新しいメッセージ');

$sent = 0;
$stale = [];
$paths = [];
foreach ($recipients as $uid) {
    $owner = rawurlencode($uid);
    $paths[] = "users/$owner/settings/app";
    $paths[] = "users/$owner/devices";
    $paths[] = "suspended/$owner";
}
$metadata = firestoreGetMany($paths, $accessToken);
$deliveries = []; $destinations = [];

foreach ($recipients as $uid) {
    // 止めているあいだは鳴らさない。登録は消さないので、解除すればまた届く。
    if (($metadata["suspended/" . rawurlencode($uid)] ?? null) !== null) continue;

    // 自分の画面に何が出るかを決めるのは受け取る側で、送る側ではない。
    $settings = $metadata["users/" . rawurlencode($uid) . "/settings/app"] ?? null;
    $showBody = true;
    if (is_array($settings) && isset($settings['fields']['notificationShowsBody']['booleanValue'])) {
        $showBody = (bool) $settings['fields']['notificationShowsBody']['booleanValue'];
    }

    $devices = $metadata["users/" . rawurlencode($uid) . "/devices"] ?? null;
    foreach (array_slice($devices['documents'] ?? [], 0, 100) as $device) {
        $fcmToken = $device['fields']['fcmToken']['stringValue'] ?? null;
        if ($fcmToken === null) continue;

        $visibleBody = $type === 'call' ? '通話の着信です' : ($showBody ? '新しいメッセージ' : 'メッセージが届きました');

        $destinations[] = [$uid, $device];
        $deliveries[] = [
            'message' => [
                'token' => $fcmToken,
                'data'  => [
                    'type'           => $type,
                    'callId'         => $callId,
                    'conversationId' => $conversationId,
                    'senderName'     => $senderName,
                    'senderId'       => $senderUid,
                    'recipientId'    => $uid,
                    'messageId'      => $messageId,
                    'showBody'       => $showBody ? '1' : '0',
                    'title'          => $title,
                    'body'           => $visibleBody,
                ],
                // 着信は Doze を突き抜けないと着信にならない。同時に期限も要る。
                // 発信側があきらめた30秒後に鳴り始める端末は、遅れた通知ではなく
                // 間違った通知。
                'android' => $type === 'call'
                    ? ['priority' => 'high', 'ttl' => '30s']
                    : ['priority' => 'high'],
                // ブラウザ（ホーム画面に追加したアプリを含む）は Web Push で届く。
                // 届かなかった着信は期限で捨てる。終わった通話が後から鳴らないように。
                ...($type === 'call' ? ['webpush' => ['headers' => ['Urgency' => 'high', 'TTL' => '30']]] : []),
            ],
        ];
    }
}
$failed = 0;
foreach (httpPostJsonMany(FCM_ENDPOINT, $deliveries, ["Authorization: Bearer $accessToken"]) as $index => [$status, $response]) {
        [$uid, $device] = $destinations[$index];
        if ($status >= 200 && $status < 300) {
            $sent++;
        } elseif (fcmRegistrationExpired($status, $response)) {
            // アプリが消されたか、トークンが入れ替わった。
            //
            // ここでの削除だけを許す理由。
            //
            // この企画の他のどこでも、サーバーが誰かのデータを消すことは許していないし、
            // その原則は保つ価値がある。ここが例外なのは2つの理由から。拒否された
            // トークンは人についてのデータではなく、FCM がいま「違う」と言った宛先
            // そのものであること。そして、他に片付けられるのは、もう存在しない端末
            // だけであること。放っておくと溜まり、送信のたびに届かない要求の費用を払い、
            // 返事は延々と「sent 1, stale 1」になる。それは配達の不具合のように読め、
            // 本物の不具合を隠す。
            //
            // **消しているのは宛先であって、メッセージではない。** このサーバーが
            // 会話の中身に触れないという禁止は、そのまま。
            $reference = $device['name'] ?? '';
            $deleted = false;
            if ($reference !== '') {
                $deleted = httpDelete(
                    'https://firestore.googleapis.com/v1/' . $reference,
                    ["Authorization: Bearer $accessToken"]
                );
            }
            $stale[] = [
                'uid'     => $uid,
                'device'  => basename($reference),
                'removed' => $deleted,
            ];
        } else { $failed++; }
}

echo json_encode(['sent' => $sent, 'failed' => $failed, 'stale' => $stale]);
