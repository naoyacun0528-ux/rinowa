<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once dirname(__DIR__).'/TurnCredentialCache.php';
function turnCheck(bool $ok, string $label): void { if (!$ok) throw new RuntimeException($label); }
$root = sys_get_temp_dir().'/rinowa-turn-'.bin2hex(random_bytes(8)); mkdir($root, 0700);
$path = $root.'/cache';
$config = ['keyId'=>'synthetic-key', 'apiToken'=>'synthetic-secret', 'ttl'=>3600];
$issued = 0;
$issuer = static function() use (&$issued): array {
    $issued++;
    return ['urls'=>['turn:synthetic.invalid?transport=udp'], 'username'=>'fixture-'.$issued, 'credential'=>'synthetic-grant'];
};
try {
    $first = TurnCredentialCache::obtain($path, $config, $issuer, 10000);
    turnCheck($first['expiresAt'] === 13600 && $issued === 1, 'initial_grant');
    $cached = TurnCredentialCache::obtain($path, $config, $issuer, 10500);
    turnCheck($cached === $first && $issued === 1, 'cached_deadline_not_extended');
    $changed = TurnCredentialCache::obtain($path, array_replace($config, ['apiToken'=>'rotated-fixture']), $issuer, 10500);
    turnCheck($issued === 2 && $changed['servers'][0]['username'] === 'fixture-2', 'token_rotation');
    TurnCredentialCache::obtain($path, array_replace($config, ['keyId'=>'other-key']), $issuer, 10500);
    turnCheck($issued === 3, 'key_id_rotation');
    $short = TurnCredentialCache::obtain($path, array_replace($config, ['ttl'=>60]), $issuer, 10500);
    turnCheck($issued === 4 && $short['expiresAt'] === 10560, 'reduced_ttl_invalidates_old_grant');
    TurnCredentialCache::obtain($path, array_replace($config, ['ttl'=>60]), $issuer, 10501);
    turnCheck($issued === 4, 'short_grant_cache_usable');
    $offline = TurnCredentialCache::obtain($path, $config, static fn()=>null, 20000);
    turnCheck($offline === null, 'expired_grant_not_used_during_outage');
    file_put_contents($path, '{broken');
    turnCheck(TurnCredentialCache::obtain($path, $config, $issuer, 20000) !== null, 'corrupt_cache_rebuilt');
    turnCheck(TurnCredentialCache::obtain($path, $config, $issuer, 1000) !== null && $issued === 6, 'backwards_clock_rejects_far_future_cache');
    unlink($path);
    turnCheck(TurnCredentialCache::obtain($path, $config, static fn()=>['urls'=>'https://unexpected.invalid','username'=>'x','credential'=>'y'], 30000) === null, 'invalid_urls_rejected');
    turnCheck(TurnCredentialCache::obtain($path, $config, static fn()=>['urls'=>'turn:synthetic.invalid','username'=>'','credential'=>''], 30000) === null, 'missing_turn_credentials_rejected');
    $long = TurnCredentialCache::obtain($path, array_replace($config, ['ttl'=>999999]), $issuer, 30000);
    turnCheck($long['expiresAt'] === 30000+172800, 'maximum_ttl');
    if (PHP_OS_FAMILY !== 'Windows') turnCheck((fileperms($path) & 0777) === 0600, 'cache_is_private');
    echo "PASS TURN cache: configuration rotation, real deadline, short and capped TTL, outage, corruption, clock drift and invalid provider response\n";
} finally { foreach (glob($root.'/*') ?: [] as $file) unlink($file); rmdir($root); }
