<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
// 本物の通信・本物の鍵は使わない。合成の鍵と、差し替えた「Google の返事」だけで確かめる（fail() は push_auth.php のもの。この試験では呼ばれない）。
require_once __DIR__ . '/../push_auth.php';
function expect(bool $condition, string $label): void { if (!$condition) throw new RuntimeException($label); }

$root = sys_get_temp_dir() . '/rinowa-token-' . bin2hex(random_bytes(8));
mkdir($root, 0700);
try {
    $pair = openssl_pkey_new(['private_key_bits' => 2048, 'private_key_type' => OPENSSL_KEYTYPE_RSA]);
    expect($pair !== false, 'rsa_fixture');
    openssl_pkey_export($pair, $private);
    $public = openssl_pkey_get_details($pair)['key'];
    $keyPath = $root . '/key.json';
    file_put_contents($keyPath, json_encode(['client_email' => 'fixture@example.invalid', 'private_key' => $private]));
    $cache = $root . '/cache';

    $calls = 0; $seen = null;
    $exchange = function (string $assertion) use (&$calls, &$seen): array { $calls++; $seen = $assertion; return ['access_token' => "fixture-token-$calls", 'expires_in' => 3600]; };

    // 1回目は Google へ。署名した申請書の中身と署名を確かめる。
    $token = serviceAccountToken('scope-a scope-b', $cache, $exchange, $keyPath);
    expect($token === 'fixture-token-1' && $calls === 1, 'first_exchange');
    [$head, $body, $signature] = explode('.', $seen);
    $claims = json_decode(base64UrlDecode($body), true);
    expect(json_decode(base64UrlDecode($head), true)['alg'] === 'RS256', 'algorithm');
    expect($claims['scope'] === 'scope-a scope-b' && $claims['iss'] === 'fixture@example.invalid' && $claims['aud'] === 'https://oauth2.googleapis.com/token', 'claims');
    expect($claims['exp'] - $claims['iat'] === 3600, 'lifetime');
    expect(openssl_verify("$head.$body", base64UrlDecode($signature), $public, OPENSSL_ALGO_SHA256) === 1, 'signature_verifies');

    // 有効な間は、覚えたものを返す。
    expect(serviceAccountToken('scope-a scope-b', $cache, $exchange, $keyPath) === 'fixture-token-1' && $calls === 1, 'cache_hit');

    // 期限が60秒以内なら取り直す。
    file_put_contents($cache, json_encode(['token' => 'stale', 'expires_at' => time() + 30]));
    expect(serviceAccountToken('scope-a', $cache, $exchange, $keyPath) === 'fixture-token-2', 'near_expiry_refreshes');

    // 古い版が書いた記録（期限の名前が expires）も読む。
    file_put_contents($cache, json_encode(['token' => 'legacy', 'expires' => time() + 3000]));
    expect(serviceAccountToken('scope-a', $cache, $exchange, $keyPath) === 'legacy' && $calls === 2, 'legacy_cache_format');

    // 壊れた記録は無視して取り直す。
    file_put_contents($cache, 'not json');
    expect(serviceAccountToken('scope-a', $cache, $exchange, $keyPath) === 'fixture-token-3', 'corrupt_cache');

    // 失敗はコードつきの例外。通信の失敗・鍵が無い・鍵が壊れている。
    @unlink($cache);
    $code = static function (callable $run): string { try { $run(); return 'ok'; } catch (RuntimeException $e) { return $e->getMessage(); } };
    expect($code(fn () => serviceAccountToken('s', $cache, fn () => ['error' => 'denied'], $keyPath)) === 'oauth_failed', 'refused_exchange');
    expect($code(fn () => serviceAccountToken('s', $cache, fn () => null, $keyPath)) === 'oauth_failed', 'empty_exchange');
    expect($code(fn () => serviceAccountToken('s', $cache, $exchange, $root . '/missing.json')) === 'no_service_key', 'missing_key');
    file_put_contents($keyPath, '{"client_email":"x"}');
    expect($code(fn () => serviceAccountToken('s', $cache, $exchange, $keyPath)) === 'no_service_key', 'incomplete_key');
    expect(!is_file($cache), 'failure_leaves_no_cache');

    // 覚えたファイルは本人だけが読める（Windows では権限の検査をしない）。
    if (DIRECTORY_SEPARATOR === '/') {
        file_put_contents($keyPath, json_encode(['client_email' => 'fixture@example.invalid', 'private_key' => $private]));
        serviceAccountToken('s', $cache, $exchange, $keyPath);
        expect((fileperms($cache) & 0777) === 0600, 'private_cache');
    }
    echo "PASS service token: signed request, cache, legacy cache, refresh window and failure codes\n";
} finally {
    foreach (glob($root . '/{,.}*', GLOB_BRACE) ?: [] as $file) if (is_file($file)) unlink($file);
    @rmdir($root);
}
