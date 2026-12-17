<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }

// 運用者が入れた SDK との結合試験。非公開の場所で CLI から実行する。
$private = $argv[1] ?? '/home/rinowa/rinowa-secrets';
require_once $private . '/vendor/autoload.php';
$cache = new Symfony\Component\Cache\Adapter\FilesystemAdapter('rinowa-appcheck', 21600, $private . '/appcheck-public-keys');
$credentials = $private . '/service-account.json';
if (($argv[2] ?? '') === '--synthetic') {
    // CIでは架空のRSA鍵をメモリ上で作り、実プロジェクトの資格情報を使わない。
    $key = openssl_pkey_new(['private_key_bits' => 2048, 'private_key_type' => OPENSSL_KEYTYPE_RSA]);
    openssl_pkey_export($key, $pem);
    $credentials = ['type' => 'service_account', 'project_id' => 'echo-cfe37',
        'private_key_id' => 'synthetic', 'private_key' => $pem,
        'client_email' => 'synthetic@echo-cfe37.iam.gserviceaccount.com', 'client_id' => '123456789',
        'token_uri' => 'https://oauth2.googleapis.com/token'];
}
$check = (new Kreait\Firebase\Factory())->withServiceAccount($credentials)
    ->withProjectId('echo-cfe37')->withKeySetCache($cache)->createAppCheck();
if (!(new ReflectionClass(Kreait\Firebase\AppCheck\VerifyAppCheckTokenResponse::class))->hasProperty('appId')) {
    throw new RuntimeException('unsupported_app_check_sdk');
}
$rejected = false;
try { $check->verifyToken('not.a.valid-token'); }
catch (Kreait\Firebase\Exception\AppCheck\InvalidAppCheckToken $error) { $rejected = true; }
if (!$rejected) throw new RuntimeException('invalid_token_accepted');
echo "PASS: standard App Check SDK initialization, public key cache, malformed token rejection\n";
