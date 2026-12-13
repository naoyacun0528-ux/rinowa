<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once __DIR__ . '/../DeviceVerification.php';

function check(bool $condition, string $label): void
{
    if (!$condition) { fwrite(STDERR, "FAIL: $label\n"); exit(1); }
    echo "ok: $label\n";
}

$directory = sys_get_temp_dir() . '/rinowa-device-verification-' . bin2hex(random_bytes(4));
$curve = str_repeat('A', 43);
$other = str_repeat('B', 43);
$now = 1_800_000_000;
$verification = new DeviceVerification($directory, 'test-key');

check(DeviceVerification::validDevice('ABCDEFGHIJ') && !DeviceVerification::validDevice('a b') && !DeviceVerification::validDevice(''), '端末IDの形');
check(DeviceVerification::validCurve($curve) && !DeviceVerification::validCurve('short'), '公開鍵の形');

// 発行と照合。
$issued = $verification->issue('u1', 'DEV1', $curve, $now);
check(isset($issued['code']) && preg_match('/^\d{6}$/', $issued['code']) === 1, '6桁のコードを発行');
check($verification->verify('u1', 'DEV1', $curve, '000000' === $issued['code'] ? '111111' : '000000', $now + 1) === 'wrong', '違うコードは拒否');
check($verification->verify('u1', 'DEV1', $other, $issued['code'], $now + 2) === 'none', '別の公開鍵では照合しない');
check($verification->verify('u1', 'DEV2', $curve, $issued['code'], $now + 2) === 'none', '別の端末IDでは照合しない');
check($verification->verify('u2', 'DEV1', $curve, $issued['code'], $now + 2) === 'none', '別のアカウントでは照合しない');
check($verification->verify('u1', 'DEV1', $curve, $issued['code'], $now + 3) === 'ok', '正しいコードで通る');
check($verification->verify('u1', 'DEV1', $curve, $issued['code'], $now + 4) === 'none', 'コードは1回しか使えない');

// 期限。
$issued = $verification->issue('u1', 'DEV3', $curve, $now + 100);
check(isset($issued['code']), '期限切れ用に発行');
check($verification->verify('u1', 'DEV3', $curve, $issued['code'], $now + 100 + 601) === 'expired', '10分を過ぎたら失効');
check($verification->verify('u1', 'DEV3', $curve, $issued['code'], $now + 100 + 602) === 'none', '失効したコードは残らない');

// 再送の間隔と回数。
$time = $now + 1000;
$first = $verification->issue('u3', 'DEV4', $curve, $time);
check(isset($first['code']), '最初は発行');
$again = $verification->issue('u3', 'DEV4', $curve, $time + 10);
check(($again['retryAfter'] ?? 0) === 50, '60秒以内の再送は待たせる');
for ($i = 1; $i < 5; $i++) check(isset($verification->issue('u3', 'DEV4', $curve, $time + 61 * $i)['code']), "再送 $i");
$limited = $verification->issue('u3', 'DEV4', $curve, $time + 61 * 5);
check(isset($limited['retryAfter']) && $limited['retryAfter'] > 60, '1時間5回を超えたら止める');

// 試行回数。総当たりを許さない。
$locked = $verification->issue('u4', 'DEV5', $curve, $now + 5000);
$wrong = $locked['code'] === '123456' ? '654321' : '123456';
$results = [];
for ($i = 0; $i < 5; $i++) $results[] = $verification->verify('u4', 'DEV5', $curve, $wrong, $now + 5001 + $i);
check($results === ['wrong', 'wrong', 'wrong', 'wrong', 'locked'], '5回間違えたら無効にする');
check($verification->verify('u4', 'DEV5', $curve, $locked['code'], $now + 5010) === 'none', '無効にしたあとは正しいコードでも通らない');

// 形式の悪いコードは数えて拒否する。
$bad = $verification->issue('u5', 'DEV6', $curve, $now + 7000);
check($verification->verify('u5', 'DEV6', $curve, 'abcdef', $now + 7001) === 'wrong', '数字以外は拒否');

// 記録ファイルに生のコードを残さない。
$stored = '';
foreach (glob($directory . '/*.json') as $file) $stored .= file_get_contents($file);
check(strpos($stored, '"code"') === false && strpos($stored, '"mac"') !== false, '記録にはコードそのものではなく照合用の値だけを書く');
foreach (glob($directory . '/*.json') as $file) unlink($file);
rmdir($directory);
echo "PASS device verification\n";
