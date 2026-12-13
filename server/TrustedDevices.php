<?php
declare(strict_types=1);

/**
 * メールのコードで確認済みの端末の記録。`users/{uid}/trustedDevices/{端末ID}` に、公開鍵とともに置く。
 *
 * 書けるのはサーバーだけ（Firestore の Rules はクライアントの書き込みを断る）。
 * Rules は、ここに記録のある端末にだけ暗号鍵の公開を許す。だから確認なしの端末は会話に参加できない。
 *
 * 通信は $http に切り出してあり、試験では本物の Firestore なしで動かせる。
 *   $http(string $method, string $url, ?array $json): array{int, array}   // [状態コード, 返事]
 */
final class TrustedDevices
{
    /** @param callable(string, string, ?array): array{0:int, 1:array} $http */
    public function __construct(
        private $http,
        private string $base,
        private string $lockDir = '',
    ) {}

    public static function live(): self
    {
        $http = static function (string $method, string $url, ?array $json): array {
            $ch = curl_init($url);
            $headers = ['Authorization: Bearer ' . serviceAccessToken()];
            if ($json !== null) $headers[] = 'Content-Type: application/json';
            curl_setopt_array($ch, [
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_CUSTOMREQUEST => $method,
                CURLOPT_HTTPHEADER => $headers,
                CURLOPT_TIMEOUT => 15,
            ]);
            if ($json !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($json, JSON_UNESCAPED_UNICODE));
            $response = curl_exec($ch);
            $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            unset($ch);
            $decoded = is_string($response) ? json_decode($response, true) : null;
            return [$status, is_array($decoded) ? $decoded : []];
        };
        return new self($http, FIRESTORE);
    }

    /** この端末の確認済みの公開鍵。記録が無ければ null。 */
    public function curveOf(string $uid, string $device): ?string
    {
        $fields = $this->record($uid, $device);
        // 失効済みの記録を、同じ公開鍵というだけで確認済みに戻さない。
        if ($fields === null || ($fields['revoked']['booleanValue'] ?? false) === true) return null;
        $curve = $fields['curve25519']['stringValue'] ?? null;
        return is_string($curve) && $curve !== '' ? $curve : null;
    }

    /** 記録の項目。無ければ null。 */
    private function record(string $uid, string $device): ?array
    {
        [$status, $reply] = ($this->http)('GET', $this->document($uid, $device), null);
        if ($status === 404) return null;
        if ($status !== 200) throw new RuntimeException('trusted_devices_unavailable');
        return is_array($reply['fields'] ?? null) ? $reply['fields'] : [];
    }

    /** このアカウントに、確認済みの端末が1台でもあるか。 */
    public function hasAny(string $uid): bool
    {
        [$status, $reply] = ($this->http)('GET', $this->base . '/users/' . rawurlencode($uid) . '/trustedDevices?pageSize=1', null);
        if ($status === 404) return false;
        if ($status !== 200) throw new RuntimeException('trusted_devices_unavailable');
        return !empty($reply['documents']);
    }

    /**
     * Rules が鍵の束と見比べるための正規表現。公開鍵（base64）のうち、正規表現で意味を持つ文字だけを逃がす。
     * '/' の前のバックスラッシュは、JSON の書き方によっては付くので、あってもなくてもよい形にする。
     */
    public static function curvePattern(string $curve): string
    {
        // 出来上がりは「+」が「\+」、「/」が「\\?/」（バックスラッシュ1個が任意）。
        return str_replace(['+', '/'], ['\\+', '\\\\?/'], $curve);
    }

    /**
     * 一覧で見分けるための名前（機種名やブラウザ名）。端末が自分で名乗るもので、確かめたものではない。
     * 制御文字を除き、40文字までにする。
     */
    public static function label(string $value): string
    {
        $clean = trim((string) preg_replace('/\p{C}+/u', ' ', $value));
        return mb_substr($clean, 0, 40);
    }

    public static function platform(string $value): string
    {
        return in_array($value, ['android', 'web'], true) ? $value : '';
    }

    public function trust(
        string $uid,
        string $device,
        string $curve,
        int $now,
        string $label = '',
        string $platform = '',
        string $ed25519 = '',
    ): void {
        $this->withAccountLock($uid, function () use ($uid, $device, $curve, $now, $label, $platform, $ed25519): void {
            $this->writeTrust($uid, $device, $curve, $now, $label, $platform, $ed25519);
        });
    }

    private function writeTrust(
        string $uid,
        string $device,
        string $curve,
        int $now,
        string $label,
        string $platform,
        string $ed25519,
    ): void {
        $fields = [
            'curve25519' => ['stringValue' => $curve],
            'curvePattern' => ['stringValue' => self::curvePattern($curve)],
            'verifiedAt' => ['timestampValue' => gmdate('Y-m-d\TH:i:s\Z', $now)],
            'revoked' => ['booleanValue' => false],
        ];
        if ($ed25519 !== '') {
            $fields['ed25519'] = ['stringValue' => $ed25519];
            $fields['ed25519Pattern'] = ['stringValue' => self::curvePattern($ed25519)];
        }
        if ($label !== '') $fields['label'] = ['stringValue' => $label];
        if ($platform !== '') $fields['platform'] = ['stringValue' => $platform];
        $this->patch($uid, $device, $fields);
    }

    /** 名前が変わっていれば書き直す（移行で記録した端末には名前が無いため）。 */
    private function describe(string $uid, string $device, array $stored, string $label, string $platform): void
    {
        $fields = [];
        if ($label !== '' && ($stored['label']['stringValue'] ?? '') !== $label) $fields['label'] = ['stringValue' => $label];
        if ($platform !== '' && ($stored['platform']['stringValue'] ?? '') !== $platform) $fields['platform'] = ['stringValue' => $platform];
        if ($fields !== []) $this->patch($uid, $device, $fields);
    }

    /**
     * このアカウントの確認済みの端末（失効したものは除く）。新しく確認したものから並べる。
     * @return list<array{device:string, label:string, platform:string, verifiedAt:string}>
     */
    public function list(string $uid): array
    {
        [$status, $reply] = ($this->http)('GET', $this->base . '/users/' . rawurlencode($uid) . '/trustedDevices?pageSize=100', null);
        if ($status === 404) return [];
        if ($status !== 200) throw new RuntimeException('trusted_devices_unavailable');
        $rows = [];
        foreach ($reply['documents'] ?? [] as $document) {
            $fields = $document['fields'] ?? [];
            if (($fields['revoked']['booleanValue'] ?? false) === true) continue;
            $rows[] = [
                'device' => rawurldecode(basename((string) ($document['name'] ?? ''))),
                'label' => (string) ($fields['label']['stringValue'] ?? ''),
                'platform' => (string) ($fields['platform']['stringValue'] ?? ''),
                'verifiedAt' => (string) ($fields['verifiedAt']['timestampValue'] ?? ''),
            ];
        }
        usort($rows, static fn(array $a, array $b): int => strcmp($b['verifiedAt'], $a['verifiedAt']));
        return $rows;
    }

    /**
     * 端末を取り消す。記録を失効にし、公開していた暗号鍵を消す。
     *
     * 鍵が消えると、ほかの端末はこの端末に新しい会話の鍵を渡さなくなる。
     * 取り消された端末がもう一度使うには、メールの認証コードからやり直す（trust で失効が外れる）。
     * すでに端末の中にあるメッセージまでは消せない。
     */
    public function revoke(string $uid, string $device, int $now): bool
    {
        return $this->withAccountLock($uid, function () use ($uid, $device, $now): bool {
            $stored = $this->record($uid, $device);
            if ($stored === null || ($stored['revoked']['booleanValue'] ?? false) === true) return false;
            $this->patch($uid, $device, [
                'revoked' => ['booleanValue' => true],
                'revokedAt' => ['timestampValue' => gmdate('Y-m-d\TH:i:s\Z', $now)],
            ]);
            $keys = $this->base . '/users/' . rawurlencode($uid) . '/cryptoDevices/' . rawurlencode($device);
            // ワンタイム鍵は親を消しても残るので、先に消す。数が多くても止まらないよう、回数に上限を置く。
            for ($page = 0; $page < 20; $page++) {
                [$status, $reply] = ($this->http)('GET', $keys . '/oneTimeKeys?pageSize=300&mask.fieldPaths=__name__', null);
                if ($status === 404) break;
                if ($status !== 200) throw new RuntimeException('trusted_devices_unavailable');
                $names = array_values(array_filter(array_map(static fn($row) => $row['name'] ?? null, $reply['documents'] ?? []), 'is_string'));
                if ($names === []) break;
                [$status] = ($this->http)('POST', $this->base . ':commit', ['writes' => array_map(static fn(string $name) => ['delete' => $name], $names)]);
                if ($status !== 200) throw new RuntimeException('trusted_devices_unavailable');
            }
            [$status] = ($this->http)('DELETE', $keys, null);
            if ($status !== 200 && $status !== 404) throw new RuntimeException('trusted_devices_unavailable');
            return true;
        });
    }

    private function patch(string $uid, string $device, array $fields): void
    {
        $mask = implode('&', array_map(static fn(string $name) => 'updateMask.fieldPaths=' . $name, array_keys($fields)));
        [$status] = ($this->http)('PATCH', $this->document($uid, $device) . '?' . $mask, ['fields' => $fields]);
        if ($status !== 200) throw new RuntimeException('trusted_devices_unavailable');
    }

    /**
     * この端末が、確認なしで使ってよいか。
     *
     * - 記録のある端末は、記録の公開鍵と一致するときだけ。同じIDで鍵が違えば別の端末として扱う。
     * - 記録が1台も無いアカウントの最初の端末は、守る相手がいないのでその場で確認済みにする。
     */
    public function check(
        string $uid,
        string $device,
        string $curve,
        int $now,
        string $label = '',
        string $platform = '',
        string $ed25519 = '',
    ): bool {
        // 最初の端末の自動確認は、同一アカウントへの同時2要求で2台とも通る競合を防ぐため直列化する。
        return $this->withAccountLock($uid, function () use ($uid, $device, $curve, $now, $label, $platform, $ed25519): bool {
            $stored = $this->record($uid, $device);
            $known = $stored === null || ($stored['revoked']['booleanValue'] ?? false) === true ? null : ($stored['curve25519']['stringValue'] ?? null);
            if (is_string($known) && $known !== '') {
                if (!hash_equals($known, $curve)) return false;
                $knownEd = $stored['ed25519']['stringValue'] ?? '';
                if ($knownEd !== '' && $ed25519 !== '' && !hash_equals($knownEd, $ed25519)) return false;
                $this->describe($uid, $device, $stored, $label, $platform);
                return true;
            }
            if ($this->hasAny($uid)) return false;
            $this->writeTrust($uid, $device, $curve, $now, $label, $platform, $ed25519);
            return true;
        });
    }

    /**
     * @template T
     * @param callable(): T $operation
     * @return T
     */
    private function withAccountLock(string $uid, callable $operation): mixed
    {
        $dir = $this->lockDir;
        if ($dir === '' && defined('FIRESTORE') && $this->base === FIRESTORE) {
            $dir = '/home/nextlab/echo-secrets/trusted-locks';
        }
        if ($dir === '') return $operation();
        if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
            throw new RuntimeException('trusted_devices_unavailable');
        }
        $path = $dir . '/' . hash('sha256', $uid) . '.lock';
        $handle = @fopen($path, 'c+b');
        if ($handle === false) throw new RuntimeException('trusted_devices_unavailable');
        @chmod($path, 0600);
        try {
            if (!flock($handle, LOCK_EX)) throw new RuntimeException('trusted_devices_unavailable');
            return $operation();
        } finally {
            flock($handle, LOCK_UN);
            fclose($handle);
        }
    }

    /** 確認済みで、公開鍵も一致するか。最初の端末として登録することはしない。 */
    public function trusted(string $uid, string $device, string $curve): bool
    {
        $stored = $this->curveOf($uid, $device);
        return $stored !== null && hash_equals($stored, $curve);
    }

    private function document(string $uid, string $device): string
    {
        return $this->base . '/users/' . rawurlencode($uid) . '/trustedDevices/' . rawurlencode($device);
    }
}
