<?php
declare(strict_types=1);

/** 短命TURN資格情報の保存。設定変更・期限切れ・壊れたキャッシュを再利用しない。 */
final class TurnCredentialCache {
    public static function configuration(array $config): array {
        $ttl = max(60, min(172800, (int)($config['ttl'] ?? 3600)));
        $key = (string)($config['keyId'] ?? '');
        $token = (string)($config['apiToken'] ?? '');
        return [$ttl, $key, $token, hash('sha256', json_encode([$key, $token, $ttl], JSON_THROW_ON_ERROR))];
    }
    private static function servers(mixed $raw): ?array {
        if (!is_array($raw)) return null;
        $entries = isset($raw['urls']) ? [$raw] : $raw;
        if (!array_is_list($entries) || count($entries) < 1 || count($entries) > 8) return null;
        $normal = [];
        foreach ($entries as $entry) {
            if (!is_array($entry)) return null;
            $urls = $entry['urls'] ?? null;
            if (is_string($urls)) $urls = [$urls];
            if (!is_array($urls) || !array_is_list($urls) || !$urls || count($urls) > 8) return null;
            foreach ($urls as $url) {
                if (!is_string($url) || strlen($url) > 2048 || !preg_match('/^(?:turns?|stuns?):[^\x00-\x20\x7f]+$/D', $url)) return null;
            }
            $username = $entry['username'] ?? '';
            $credential = $entry['credential'] ?? '';
            if (!is_string($username) || !is_string($credential) || strlen($username) > 4096 || strlen($credential) > 4096) return null;
            foreach ($urls as $url) if (str_starts_with($url, 'turn') && ($username === '' || $credential === '')) return null;
            $normal[] = ['urls' => $urls, 'username' => $username, 'credential' => $credential];
        }
        return $normal;
    }
    private static function read(string $path, string $fingerprint, int $ttl, int $now): ?array {
        $raw = is_readable($path) ? @file_get_contents($path) : false;
        $cached = $raw === false ? null : json_decode($raw, true);
        $deadline = is_array($cached) ? ($cached['expires_at'] ?? null) : null;
        $margin = min(300, max(10, intdiv($ttl, 10)));
        if (!is_int($deadline) || $deadline <= $now + $margin || $deadline > $now + $ttl + 5 ||
            !is_string($cached['config'] ?? null) || !hash_equals($fingerprint, $cached['config'])) return null;
        $servers = self::servers($cached['servers'] ?? null);
        return $servers === null ? null : ['servers' => $servers, 'expiresAt' => $deadline];
    }
    /** issuerは認証済み提供元の応答だけを返す。本文やUIDは保存しない。 */
    public static function obtain(string $path, array $config, callable $issuer, ?int $now = null): ?array {
        [$ttl, $key, $token, $fingerprint] = self::configuration($config);
        if ($key === '' || $token === '' || str_contains($key, 'ここに')) return null;
        $clock = $now ?? time();
        $cached = self::read($path, $fingerprint, $ttl, $clock);
        if ($cached !== null) return $cached;
        $lock = @fopen($path . '.lock', 'c');
        if ($lock === false) return null;
        @chmod($path . '.lock', 0600);
        try {
            $until = microtime(true) + 3;
            while (!flock($lock, LOCK_EX | LOCK_NB)) {
                if (microtime(true) >= $until) return null;
                usleep(20000);
            }
            // 他の要求が更新を終えた場合は、その資格情報と元の期限を使う。
            $clock = $now ?? time();
            $cached = self::read($path, $fingerprint, $ttl, $clock);
            if ($cached !== null) return $cached;
            $servers = self::servers($issuer($key, $token, $ttl));
            if ($servers === null) return null;
            $deadline = $clock + $ttl;
            if ($deadline <= ($now ?? time()) + 5) return null;
            $temporary = @tempnam(dirname($path), '.turn-');
            if ($temporary !== false) {
                try {
                    @chmod($temporary, 0600);
                    $written = @file_put_contents($temporary, json_encode(['config' => $fingerprint, 'expires_at' => $deadline, 'servers' => $servers], JSON_THROW_ON_ERROR));
                    if ($written === false || !@rename($temporary, $path)) error_log('turn_cache_write_failed');
                } finally { if (is_file($temporary)) @unlink($temporary); }
            } else error_log('turn_cache_write_failed');
            return ['servers' => $servers, 'expiresAt' => $deadline];
        } finally { flock($lock, LOCK_UN); fclose($lock); }
    }
}
