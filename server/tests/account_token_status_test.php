<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require dirname(__DIR__) . '/AccountTokenStatus.php';
function must(bool $ok, string $label): void { if (!$ok) throw new RuntimeException($label); }
$user = ['localId' => 'synthetic', 'validSince' => '1000'];
must(AccountTokenStatus::current($user, 'synthetic', 1000), 'same_second_valid');
must(AccountTokenStatus::current($user, 'synthetic', 1001), 'fresh_login');
must(!AccountTokenStatus::current($user, 'synthetic', 999), 'revoked_session');
must(!AccountTokenStatus::current($user + ['disabled' => true], 'synthetic', 1001), 'disabled_account');
must(!AccountTokenStatus::current([], 'synthetic', 1001), 'deleted_account');
must(!AccountTokenStatus::current($user, 'different', 1001), 'owner_mismatch');
must(!AccountTokenStatus::current(array_replace($user, ['validSince' => 'broken']), 'synthetic', 1001), 'bad_server_metadata');
echo "PASS current, revoked, disabled, deleted accounts and invalid account metadata\n";
