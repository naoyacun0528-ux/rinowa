<?php
declare(strict_types=1);

/** Googleの許可だけを保持する。バックアップ本文・暗号鍵・パスワードは受け取らない。 */
final class DriveSessionStore
{
    public function __construct(private string $directory, private string $keyPath) {}

    public static function live(): self
    {
        return new self('/home/rinowa/rinowa-secrets/drive-sessions', '/home/rinowa/rinowa-secrets/drive-session.key');
    }

    /** 接続を切る。控えを消すだけでは Google 側で使えるままになるので、先に失効させる。 */
    public function disconnect(string $uid, ?callable $revoke = null): void
    {
        $revoke ??= self::revokeAtGoogle(...);
        $this->withRecord($uid, static function (array $record, callable $save) use ($revoke): void {
            if ($record !== [] && !$revoke($record['refreshToken'])) throw new RuntimeException('revoke_failed');
            $save([]);
        });
    }

    private static function revokeAtGoogle(string $token): bool
    {
        $ch = curl_init('https://oauth2.googleapis.com/revoke');
        curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => http_build_query(['token' => $token]), CURLOPT_TIMEOUT => 15]);
        $reply = json_decode((string) curl_exec($ch), true);
        $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        unset($ch);
        return $status === 200 || ($reply['error'] ?? '') === 'invalid_token';
    }

    /** 同じ利用者の更新を直列化。データ本体のrenameと独立したロックを使う。 */
    public function withRecord(string $uid, callable $operation): mixed
    {
        if ($uid === '' || strlen($uid) > 128) throw new RuntimeException('invalid_owner');
        $this->ensureDirectory($this->directory);
        $owner = hash('sha256', $uid);
        $path = $this->directory . '/' . $owner . '.json';
        $lock = fopen($this->directory . '/' . $owner . '.lock', 'c');
        if ($lock === false) throw new RuntimeException('session_lock_failed');
        try {
            if (!chmod($this->directory . '/' . $owner . '.lock', 0600) || !flock($lock, LOCK_EX)) {
                throw new RuntimeException('session_lock_failed');
            }
            $key = $this->masterKey();
            $save = function (array $record) use ($path, $owner, $key): void {
                $this->validate($record);
                if ($record === []) {
                    if (is_file($path) && !unlink($path)) throw new RuntimeException('session_delete_failed');
                    return;
                }
                $iv = random_bytes(12);
                $encrypted = openssl_encrypt(json_encode($record, JSON_THROW_ON_ERROR), 'aes-256-gcm', $key,
                    OPENSSL_RAW_DATA, $iv, $tag, 'rinowa-drive-session-v1:' . $owner, 16);
                if ($encrypted === false) throw new RuntimeException('session_encrypt_failed');
                $this->atomicWrite($path, json_encode(['version' => 1, 'iv' => base64_encode($iv),
                    'tag' => base64_encode($tag), 'sealed' => base64_encode($encrypted)], JSON_THROW_ON_ERROR));
            };
            $record = [];
            if (is_file($path) && filesize($path) > 0) {
                if (filesize($path) > 32768) throw new RuntimeException('session_too_large');
                $stored = json_decode((string) file_get_contents($path), true, 16, JSON_THROW_ON_ERROR);
                if (!is_array($stored)) throw new RuntimeException('invalid_session');
                if (array_key_exists('version', $stored)) {
                    if ($stored['version'] !== 1) throw new RuntimeException('invalid_session_version');
                    $iv = base64_decode($stored['iv'] ?? '', true);
                    $tag = base64_decode($stored['tag'] ?? '', true);
                    $sealed = base64_decode($stored['sealed'] ?? '', true);
                    if ($iv === false || strlen($iv) !== 12 || $tag === false || strlen($tag) !== 16 || $sealed === false) {
                        throw new RuntimeException('invalid_session');
                    }
                    $plain = openssl_decrypt($sealed, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag,
                        'rinowa-drive-session-v1:' . $owner);
                    if ($plain === false) throw new RuntimeException('session_authentication_failed');
                    $record = json_decode($plain, true, 16, JSON_THROW_ON_ERROR);
                } else {
                    // 旧形式は内容を出力せず、処理を始める前に暗号化して原子的に置き換える。
                    $record = $stored;
                    $this->validate($record);
                    $save($record);
                }
            }
            $this->validate($record);
            return $operation($record, $save);
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    private function validate(mixed $record): void
    {
        if ($record === []) return;
        if (!is_array($record) || array_diff(array_keys($record), ['refreshToken', 'accountId', 'email'])) {
            throw new RuntimeException('invalid_session');
        }
        foreach (['refreshToken' => 8192, 'accountId' => 256, 'email' => 320] as $field => $limit) {
            if (!is_string($record[$field] ?? null) || $record[$field] === '' || strlen($record[$field]) > $limit) {
                throw new RuntimeException('invalid_session');
            }
        }
    }

    private function masterKey(): string
    {
        $this->ensureDirectory(dirname($this->keyPath));
        $lock = fopen($this->keyPath . '.lock', 'c');
        if ($lock === false) throw new RuntimeException('session_key_unavailable');
        try {
            if (!chmod($this->keyPath . '.lock', 0600) || !flock($lock, LOCK_EX)) throw new RuntimeException('session_key_unavailable');
            if (!is_file($this->keyPath)) {
                // 保存済みの暗号文があるのに鍵が無い場合は作り直さない。
                // 間違った鍵で上書きして復旧不能にするより、控えを保全して停止する。
                foreach (glob($this->directory . '/*.json') ?: [] as $existing) {
                    $stored = json_decode((string) file_get_contents($existing), true);
                    if (is_array($stored) && array_key_exists('version', $stored)) {
                        throw new RuntimeException('session_key_unavailable');
                    }
                }
                $this->atomicWrite($this->keyPath, random_bytes(32));
            }
            $key = file_get_contents($this->keyPath);
            if ($key === false || strlen($key) !== 32 || !chmod($this->keyPath, 0600)) {
                throw new RuntimeException('session_key_unavailable');
            }
            return $key;
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    private function ensureDirectory(string $path): void
    {
        if (!is_dir($path) && !mkdir($path, 0700, true) && !is_dir($path)) throw new RuntimeException('session_directory_failed');
        if (!chmod($path, 0700)) throw new RuntimeException('session_directory_failed');
    }

    private function atomicWrite(string $path, string $value): void
    {
        $temporary = tempnam(dirname($path), '.drive-');
        if ($temporary === false) throw new RuntimeException('session_write_failed');
        try {
            if (!chmod($temporary, 0600)) throw new RuntimeException('session_write_failed');
            $stream = fopen($temporary, 'wb');
            if ($stream === false) throw new RuntimeException('session_write_failed');
            try {
                if (fwrite($stream, $value) !== strlen($value) || !fflush($stream) || !fsync($stream)) {
                    throw new RuntimeException('session_write_failed');
                }
            } finally { fclose($stream); }
            if (!rename($temporary, $path)) throw new RuntimeException('session_write_failed');
        } finally { if (is_file($temporary)) unlink($temporary); }
    }
}
