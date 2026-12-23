<?php
declare(strict_types=1);

require_once __DIR__ . '/DeviceSession.php';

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

    /** 端末ごとの合言葉の形式（サーバー発行の64桁16進・256bit乱数）。 */
    public static function validSecret(string $value): bool
    {
        return (bool) preg_match('/^[0-9a-f]{64}$/', $value);
    }

    /** 通知登録の端末ID（UUIDやweb-UUID）。 */
    public static function validPushDevice(string $value): bool
    {
        return (bool) preg_match('/^[A-Za-z0-9_.-]{1,128}$/', $value);
    }

    /**
     * Firestore へ保存する合言葉のハッシュ。生の合言葉はサーバーにも Firestore にも残さない。
     * trustedDevices は本人から読めるため、生値を置くとパスワードを知るだけの端末に盗まれる。
     */
    public static function secretHash(string $uid, string $device, string $secret): string
    {
        return hash('sha256', 'rinowa-device-secret-v1:' . $uid . ':' . $device . ':' . $secret);
    }

    public function trust(
        string $uid,
        string $device,
        string $curve,
        string $ed25519,
        int $now,
        string $label = '',
        string $platform = '',
    ): string {
        return $this->withAccountLock($uid, function () use ($uid, $device, $curve, $ed25519, $now, $label, $platform): string {
            return $this->writeTrust($uid, $device, $curve, $ed25519, $now, $label, $platform);
        });
    }

    private function writeTrust(
        string $uid,
        string $device,
        string $curve,
        string $ed25519,
        int $now,
        string $label,
        string $platform,
    ): string {
        $secret = bin2hex(random_bytes(32));
        $fields = [
            'curve25519' => ['stringValue' => $curve],
            'curvePattern' => ['stringValue' => self::curvePattern($curve)],
            'ed25519' => ['stringValue' => $ed25519],
            'ed25519Pattern' => ['stringValue' => self::curvePattern($ed25519)],
            'secretHash' => ['stringValue' => self::secretHash($uid, $device, $secret)],
            'verifiedAt' => ['timestampValue' => gmdate('Y-m-d\TH:i:s\Z', $now)],
            'revoked' => ['booleanValue' => false],
        ];
        if ($label !== '') $fields['label'] = ['stringValue' => $label];
        if ($platform !== '') $fields['platform'] = ['stringValue' => $platform];
        $this->patch($uid, $device, $fields);
        $mark = $this->revokedMark($uid, $device);
        if ($mark !== null && is_file($mark) && !unlink($mark)) throw new RuntimeException('trusted_devices_unavailable');
        return $secret;
    }

    public function signingKeyKnown(string $uid, string $device): bool
    {
        return isset($this->record($uid, $device)['ed25519']);
    }

    /** 署名の鍵の記録が無い端末に、いま公開している鍵を書き足す（tools/trust-existing-devices.php 用）。合言葉は変えない。 */
    public function pinSigningKey(string $uid, string $device, string $ed25519): bool
    {
        return $this->withAccountLock($uid, function () use ($uid, $device, $ed25519): bool {
            $stored = $this->record($uid, $device);
            if ($stored === null || isset($stored['ed25519'])) return false;
            $this->patch($uid, $device, [
                'ed25519' => ['stringValue' => $ed25519],
                'ed25519Pattern' => ['stringValue' => self::curvePattern($ed25519)],
            ]);
            return true;
        });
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
            if ($stored === null) return false;
            $already = ($stored['revoked']['booleanValue'] ?? false) === true;
            if (!$already) $this->patch($uid, $device, [
                'revoked' => ['booleanValue' => true],
                'revokedAt' => ['timestampValue' => gmdate('Y-m-d\TH:i:s\Z', $now)],
            ]);
            // ログインの証明は残るので、このサーバーの窓口で断るための目印も置く。
            $mark = $this->revokedMark($uid, $device);
            if ($mark !== null && !touch($mark)) throw new RuntimeException('trusted_devices_unavailable');
            // 失効済みでもここは通す。前回が途中で落ちていれば、やり直しで消し切る。
            // 公開鍵が先。これが消えれば、ほかの端末はもう会話の鍵を渡さない。
            // ワンタイム鍵は親を消しても残るので別に消す。数が多く、時間がかかるのはこちら。
            $keys = $this->base . '/users/' . rawurlencode($uid) . '/cryptoDevices/' . rawurlencode($device);
            [$status] = ($this->http)('DELETE', $keys, null);
            if ($status !== 200 && $status !== 404) throw new RuntimeException('trusted_devices_unavailable');
            $this->deleteCollection($keys . '/oneTimeKeys');
            return !$already;
        });
    }

    /** 印の入った証明を渡した時刻。どの端末が使い始めたかを知るために残す。 */
    public function sessionOpened(string $uid, string $device, int $now): void
    {
        $this->patch($uid, $device, ['sessionAt' => ['timestampValue' => gmdate('Y-m-d\TH:i:s\Z', $now)]]);
    }

    /**
     * 確認コードの送り先を、いまのアドレスに固定する。固定済みなら変えない。
     *
     * パスワードを知っている人は、Firebase のアカウントのアドレスを自分のものに変えられる。送り先がそれに
     * 付いていくと、新しい端末を足すためのコードが、その人に届いてしまう。
     */
    public function pinEmail(string $uid, string $email): void
    {
        if ($email === '' || $this->pinnedEmail($uid) !== null) return;
        [$status] = ($this->http)('PATCH', $this->guard($uid) . '?updateMask.fieldPaths=address', ['fields' => ['address' => ['stringValue' => $email]]]);
        if ($status !== 200) throw new RuntimeException('trusted_devices_unavailable');
    }

    /** 固定した送り先。まだ無ければ null。クライアントからは読めない場所にある。 */
    public function pinnedEmail(string $uid): ?string
    {
        [$status, $reply] = ($this->http)('GET', $this->guard($uid), null);
        if ($status === 404) return null;
        if ($status !== 200) throw new RuntimeException('trusted_devices_unavailable');
        return $reply['fields']['address']['stringValue'] ?? null;
    }

    private function guard(string $uid): string
    {
        return $this->base . '/users/' . rawurlencode($uid) . '/guard/email';
    }

    /** この端末の通知登録（FCM トークン）をサーバー経由で消す。 */
    public function unregisterPush(string $uid, string $pushDevice): bool
    {
        if (!self::validPushDevice($pushDevice)) throw new InvalidArgumentException('invalid_push_device');
        $url = $this->base . '/users/' . rawurlencode($uid) . '/devices/' . rawurlencode($pushDevice);
        [$status] = ($this->http)('DELETE', $url, null);
        if ($status !== 200 && $status !== 404) throw new RuntimeException('trusted_devices_unavailable');
        return $status === 200;
    }

    /** 退会時に、サーバー管理下の端末鍵・ワンタイム鍵・信頼記録・通知登録をまとめて消す。 */
    public function eraseAllDevices(string $uid): void
    {
        $this->withAccountLock($uid, function () use ($uid): void {
            $userRoot = $this->base . '/users/' . rawurlencode($uid);
            for ($page = 0; $page < 20; $page++) {
                [$status, $reply] = ($this->http)('GET', $userRoot . '/cryptoDevices?pageSize=100&mask.fieldPaths=__name__', null);
                if ($status === 404) break;
                if ($status !== 200) throw new RuntimeException('trusted_devices_unavailable');
                $names = array_values(array_filter(array_map(static fn($row) => $row['name'] ?? null, $reply['documents'] ?? []), 'is_string'));
                if ($names === []) break;
                foreach ($names as $name) {
                    $devId = rawurldecode(basename($name));
                    $this->deleteCollection($userRoot . '/cryptoDevices/' . rawurlencode($devId) . '/oneTimeKeys');
                }
                [$status] = ($this->http)('POST', $this->base . ':commit', ['writes' => array_map(static fn(string $name) => ['delete' => $name], $names)]);
                if ($status !== 200) throw new RuntimeException('trusted_devices_unavailable');
            }
            $this->deleteCollection($userRoot . '/trustedDevices');
            $this->deleteCollection($userRoot . '/devices');
            $this->deleteCollection($userRoot . '/guard');
        });
    }

    private function deleteCollection(string $collectionUrl, int $maxPages = 20): void
    {
        for ($page = 0; $page < $maxPages; $page++) {
            [$status, $reply] = ($this->http)('GET', $collectionUrl . '?pageSize=300&mask.fieldPaths=__name__', null);
            if ($status === 404) break;
            if ($status !== 200) throw new RuntimeException('trusted_devices_unavailable');
            $names = array_values(array_filter(array_map(static fn($row) => $row['name'] ?? null, $reply['documents'] ?? []), 'is_string'));
            if ($names === []) break;
            [$status] = ($this->http)('POST', $this->base . ':commit', ['writes' => array_map(static fn(string $name) => ['delete' => $name], $names)]);
            if ($status !== 200) throw new RuntimeException('trusted_devices_unavailable');
        }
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
    /**
     * この端末が確認なしで使ってよいか。最初の端末として新規登録した場合は合言葉も返す。
     * @return array{verified:bool, secret:string}
     */
    public function checkWithSecret(
        string $uid,
        string $device,
        string $curve,
        string $ed25519,
        int $now,
        string $label = '',
        string $platform = '',
    ): array {
        // 最初の端末の自動確認は、同一アカウントへの同時2要求で2台とも通る競合を防ぐため直列化する。
        return $this->withAccountLock($uid, function () use ($uid, $device, $curve, $ed25519, $now, $label, $platform): array {
            $stored = $this->record($uid, $device);
            $known = $stored === null || ($stored['revoked']['booleanValue'] ?? false) === true ? null : ($stored['curve25519']['stringValue'] ?? null);
            if (is_string($known) && $known !== '') {
                if (!hash_equals($known, $curve)) return ['verified' => false, 'secret' => ''];
                // 署名の鍵の記録が無い端末も通さない。ここで書き足すと、パスワードだけを知る人の鍵を記録してしまう。
                if (!hash_equals($stored['ed25519']['stringValue'] ?? '', $ed25519)) return ['verified' => false, 'secret' => ''];
                $this->describe($uid, $device, $stored, $label, $platform);
                return ['verified' => true, 'secret' => ''];
            }
            if ($this->hasAny($uid)) return ['verified' => false, 'secret' => ''];
            $secret = $this->writeTrust($uid, $device, $curve, $ed25519, $now, $label, $platform);
            return ['verified' => true, 'secret' => $secret];
        });
    }

    public function check(
        string $uid,
        string $device,
        string $curve,
        string $ed25519,
        int $now,
        string $label = '',
        string $platform = '',
    ): bool {
        return $this->checkWithSecret($uid, $device, $curve, $ed25519, $now, $label, $platform)['verified'];
    }

    /** 錠と、取り消しの目印を置く場所。試験では空のことがある。 */
    private function stateDir(): string
    {
        if ($this->lockDir !== '') return $this->lockDir;
        return defined('DEVICE_MARKS') && defined('FIRESTORE') && $this->base === FIRESTORE ? DEVICE_MARKS : '';
    }

    private function revokedMark(string $uid, string $device): ?string
    {
        $dir = $this->stateDir();
        return $dir === '' ? null : DeviceSession::revokedMark($dir, $uid, $device);
    }

    /**
     * @template T
     * @param callable(): T $operation
     * @return T
     */
    private function withAccountLock(string $uid, callable $operation): mixed
    {
        $dir = $this->stateDir();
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

    /**
     * 確認済みで、公開鍵と端末固有の合言葉まで一致するか。最初の端末として登録することはしない。
     * 公開値（端末ID・公開鍵）だけでは他人がなりすませるため、確認時に自動発行した合言葉の照合を必須とする。
     */
    public function trusted(string $uid, string $device, string $curve, string $secret = ''): bool
    {
        if (!self::validSecret($secret)) return false;
        $stored = $this->record($uid, $device);
        if ($stored === null || ($stored['revoked']['booleanValue'] ?? false) === true) return false;
        $known = $stored['curve25519']['stringValue'] ?? '';
        $storedHash = $stored['secretHash']['stringValue'] ?? '';
        if ($known === '' || $storedHash === '') return false;
        return hash_equals($known, $curve) && hash_equals($storedHash, self::secretHash($uid, $device, $secret));
    }

    private function document(string $uid, string $device): string
    {
        return $this->base . '/users/' . rawurlencode($uid) . '/trustedDevices/' . rawurlencode($device);
    }
}
