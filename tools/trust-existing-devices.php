<?php
/**
 * 署名の鍵（ed25519）の記録が無い確認済みの端末に、いま公開している鍵を書き足す。サーバー上で動かす。
 *
 *   php8.3 trust-existing-devices.php --dry-run   数えるだけ。何も書かない
 *   php8.3 trust-existing-devices.php             記録に鍵を書き足す
 *
 * 端末を新しく確認済みにはしない。取り消した端末も、記録の無い端末も、数えて報告するだけ。
 */
declare(strict_types=1);
if (PHP_SAPI !== 'cli') exit(1);

$root = getenv('RINOWA_SERVER_ROOT') ?: '/home/rinowa/domains/rinowa.net/public_html';
require_once $root . '/push_auth.php';
require_once $root . '/TrustedDevices.php';

$dryRun = in_array('--dry-run', $argv, true);
$trusted = TrustedDevices::live();
$token = serviceAccessToken();
$parent = 'projects/' . PROJECT_ID . '/databases/(default)/documents';
$page = 200;
$after = null;
$seen = 0; $already = 0; $pinned = 0;
$untrusted = 0; $mismatched = []; $unreadable = []; $unmatched = [];

do {
    $structured = [
        'from' => [['collectionId' => 'cryptoDevices', 'allDescendants' => true]],
        'orderBy' => [['field' => ['fieldPath' => '__name__'], 'direction' => 'ASCENDING']],
        'limit' => $page,
    ];
    if ($after !== null) $structured['startAt'] = ['values' => [['referenceValue' => $after]], 'before' => false];
    [$status, $body] = httpPostJson('https://firestore.googleapis.com/v1/' . $parent . ':runQuery', ['structuredQuery' => $structured], ['Authorization: Bearer ' . $token]);
    $rows = json_decode($body, true);
    if ($status !== 200 || !is_array($rows)) throw new RuntimeException('query_failed:' . $status);
    $documents = [];
    foreach ($rows as $row) if (isset($row['document'])) $documents[] = $row['document'];

    foreach ($documents as $document) {
        if (!preg_match('#/documents/users/([^/]+)/cryptoDevices/([^/]+)$#', $document['name'], $match)) continue;
        [, $uid, $device] = $match;
        $seen++;
        $keys = json_decode($document['fields']['json']['stringValue'] ?? '', true)['keys'] ?? [];
        $curve = $keys['curve25519:' . $device] ?? null;
        $sign = $keys['ed25519:' . $device] ?? null;
        if (!is_string($curve) || $curve === '' || !is_string($sign) || $sign === '') { $unreadable[] = substr(hash('sha256', $uid . $device), 0, 8); continue; }
        // Rules は、公開中の鍵の束にこの公開鍵が決まった形で入っていることを見る。合わない端末は締め出される。
        $raw = $document['fields']['json']['stringValue'];
        if (!preg_match('~^.*"curve25519:' . preg_quote($device, '~') . '":"' . str_replace('~', '\~', TrustedDevices::curvePattern($curve)) . '".*$~s', $raw)) {
            $unmatched[] = substr(hash('sha256', $uid . $device), 0, 8);
            continue;
        }
        $stored = $trusted->curveOf($uid, $device);
        if ($stored === null) {
            $untrusted++;
        } elseif ($stored === $curve) {
            $already++;
            if ($dryRun ? !$trusted->signingKeyKnown($uid, $device) : $trusted->pinSigningKey($uid, $device, $sign)) $pinned++;
        } else {
            $mismatched[] = substr(hash('sha256', $uid . $device), 0, 8);
        }
    }
    $after = $documents ? end($documents)['name'] : null;
} while (count($documents) === $page);

// 誰の端末かは出さない。数と、確認できなかったものの短い識別子だけ。
echo json_encode([
    'dryRun' => $dryRun, 'devicesSeen' => $seen,
    'alreadyTrusted' => $already, 'signingKeyAdded' => $pinned, 'notTrusted' => $untrusted, 'keyChanged' => $mismatched, 'unreadable' => $unreadable, 'ruleWouldReject' => $unmatched,
], JSON_UNESCAPED_UNICODE), PHP_EOL;
