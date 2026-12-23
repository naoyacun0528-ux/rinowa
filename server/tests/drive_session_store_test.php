<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require dirname(__DIR__) . '/DriveSessionStore.php';
$root = sys_get_temp_dir() . '/rinowa-drive-' . bin2hex(random_bytes(8));
mkdir($root, 0700);
function must(bool $ok, string $label): void { if (!$ok) throw new RuntimeException($label); }
function rejects(callable $run, string $label): void {
    try { $run(); } catch (Throwable $error) { return; }
    throw new RuntimeException($label);
}
function removeFixture(string $path): void {
    foreach (scandir($path) ?: [] as $name) {
        if ($name === '.' || $name === '..') continue;
        $child = $path . '/' . $name;
        if (is_dir($child)) removeFixture($child); else unlink($child);
    }
    rmdir($path);
}
try {
    $store = new DriveSessionStore($root . '/records', $root . '/keys/master');
    $record = ['refreshToken' => 'synthetic-refresh-token', 'accountId' => 'synthetic-google-id', 'email' => 'fixture@example.invalid'];
    $store->withRecord('owner', function ($old, $save) use ($record) { must($old === [], 'new_empty'); $save($record); });
    $path = $root . '/records/' . hash('sha256', 'owner') . '.json';
    $sealed = file_get_contents($path);
    must(!str_contains($sealed, 'synthetic') && !str_contains($sealed, 'example.invalid'), 'no_plaintext');
    must((fileperms($path) & 0777) === 0600 && (fileperms($root . '/keys/master') & 0777) === 0600, 'private_permissions');
    $store->withRecord('owner', function ($read, $save) use ($record) { must($read === $record, 'reopen_identity'); });
    $other = $root . '/records/' . hash('sha256', 'other') . '.json';
    file_put_contents($other, $sealed);
    rejects(fn() => $store->withRecord('other', fn() => null), 'owner_binding');
    $tampered = json_decode($sealed, true); $tampered['tag'] = base64_encode(random_bytes(16));
    file_put_contents($path, json_encode($tampered));
    rejects(fn() => $store->withRecord('owner', fn() => null), 'tamper_denied');
    file_put_contents($path, $sealed);
    file_put_contents($other, json_encode($record));
    $store->withRecord('other', function ($read) use ($record) { must($read === $record, 'legacy_preserved'); });
    must(!str_contains(file_get_contents($other), 'synthetic'), 'legacy_migrated');
    $before = file_get_contents($path);
    rejects(fn() => $store->withRecord('owner', function ($old, $save) { $save(['refreshToken' => 'invalid']); }), 'invalid_schema');
    must(file_get_contents($path) === $before, 'failed_write_keeps_previous');
    rejects(fn() => $store->disconnect('owner', fn() => false), 'revoke_failure_is_reported');
    must(is_file($path), 'revoke_failure_keeps_record');
    $revoked = [];
    $store->disconnect('owner', function ($token) use (&$revoked) { $revoked[] = $token; return true; });
    must($revoked === ['synthetic-refresh-token'], 'revoked_at_google');
    $store->disconnect('owner', fn() => throw new RuntimeException('nothing_to_revoke'));
    must(!is_file($path), 'disconnect_erased');
    file_put_contents($root . '/keys/master', 'broken');
    rejects(fn() => $store->withRecord('other', fn() => null), 'no_key_reset');
    unlink($root . '/keys/master');
    rejects(fn() => $store->withRecord('other', fn() => null), 'missing_key_keeps_ciphertext');
    must(!is_file($root . '/keys/master'), 'missing_key_not_recreated');
    echo "PASS Drive token encryption, owner binding, tamper, atomic preservation, migration, erasure and key loss\n";
} finally { removeFixture($root); }
