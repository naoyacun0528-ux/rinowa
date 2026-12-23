<?php
/**
 * 確認コードの送り先を、いまのアドレスに固定する（TrustedDevices::pinEmail）。サーバー上で動かす。
 *
 *   php8.3 pin-account-emails.php --dry-run   数えるだけ。何も書かない
 *   php8.3 pin-account-emails.php             まだ固定していないアカウントだけを書く
 *
 * これから確認する端末は、その場で固定される。これは、その前からあるアカウントのためのもの。
 * 確認済みの端末が1台も無いアカウントは、最初の端末のときに固定されるので、触らない。
 */
declare(strict_types=1);
if (PHP_SAPI !== 'cli') exit(1);

$root = getenv('RINOWA_SERVER_ROOT') ?: '/home/rinowa/domains/rinowa.net/public_html/api';
require_once $root . '/account_service.php';
require_once $root . '/TrustedDevices.php';

$dryRun = in_array('--dry-run', $argv, true);
$trusted = TrustedDevices::live();
$count = ['accounts' => 0, 'pinned' => 0, 'already' => 0, 'noDevice' => 0, 'noEmail' => 0];
$page = '';
do {
    $url = 'https://identitytoolkit.googleapis.com/v1/projects/' . PROJECT_ID . '/accounts:batchGet?maxResults=500' . ($page === '' ? '' : '&nextPageToken=' . rawurlencode($page));
    $reply = json_decode((string) httpGet($url, ['Authorization: Bearer ' . accountAccessToken(true)]), true);
    if (!is_array($reply)) throw new RuntimeException('accounts_unavailable');
    foreach ($reply['users'] ?? [] as $user) {
        $count['accounts']++;
        $uid = (string) $user['localId']; $email = (string) ($user['email'] ?? '');
        if ($email === '') { $count['noEmail']++; continue; }
        if (!$trusted->hasAny($uid)) { $count['noDevice']++; continue; }
        if ($trusted->pinnedEmail($uid) !== null) { $count['already']++; continue; }
        if (!$dryRun) $trusted->pinEmail($uid, $email);
        $count['pinned']++;
    }
    $page = (string) ($reply['nextPageToken'] ?? '');
} while ($page !== '');
// 誰のものかは出さない。数だけ。
echo json_encode(['dryRun' => $dryRun] + $count), PHP_EOL;
