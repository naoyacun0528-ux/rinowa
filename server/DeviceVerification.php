<?php
declare(strict_types=1);

/**
 * メールで届く6桁のコードの発行と照合。
 *
 * ここが持つのは「いま有効なコード1件」と送信の履歴だけ。コードが合った端末を確認済みにする記録は
 * `TrustedDevices` が Firestore に書く。コードそのものは保存せず、照合用の値だけを残す。
 */
final class DeviceVerification
{
    private const CODE_LIFETIME = 600;
    private const RESEND_INTERVAL = 60;
    private const SENDS_PER_HOUR = 5;
    private const ATTEMPTS = 5;

    public function __construct(private string $directory, private string $key) {}

    public static function validDevice(string $value): bool
    {
        return preg_match('/^[A-Za-z0-9_.-]{1,100}$/', $value) === 1;
    }

    public static function validCurve(string $value): bool
    {
        return preg_match('/^[A-Za-z0-9+\/=_-]{32,100}$/', $value) === 1;
    }

    /** @return array{code?: string, retryAfter?: int} */
    public function issue(string $uid, string $device, string $curve, int $now): array
    {
        return $this->locked($uid, function (array &$record) use ($uid, $device, $curve, $now): array {
            $sends = array_values(array_filter($record['sends'], static fn($at): bool => $at > $now - 3600));
            if ($sends !== [] && max($sends) > $now - self::RESEND_INTERVAL) {
                return ['retryAfter' => max($sends) + self::RESEND_INTERVAL - $now];
            }
            if (count($sends) >= self::SENDS_PER_HOUR) return ['retryAfter' => min($sends) + 3600 - $now];
            $code = sprintf('%06d', random_int(0, 999999));
            $sends[] = $now;
            $record['sends'] = $sends;
            $record['pending'] = [
                'device' => $device,
                'curve' => $curve,
                'mac' => $this->mac($uid, $device, $curve, $code),
                'expires' => $now + self::CODE_LIFETIME,
                'attempts' => 0,
            ];
            return ['code' => $code];
        });
    }

    /** @return string ok | wrong | expired | locked | none */
    public function verify(string $uid, string $device, string $curve, string $code, int $now): string
    {
        return $this->locked($uid, function (array &$record) use ($uid, $device, $curve, $code, $now): string {
            $pending = $record['pending'];
            if (!is_array($pending) || $pending['device'] !== $device || $pending['curve'] !== $curve) return 'none';
            if ($pending['expires'] < $now) {
                $record['pending'] = null;
                return 'expired';
            }
            if ($pending['attempts'] >= self::ATTEMPTS) {
                $record['pending'] = null;
                return 'locked';
            }
            if (preg_match('/^\d{6}$/', $code) !== 1 || !hash_equals($pending['mac'], $this->mac($uid, $device, $curve, $code))) {
                $record['pending']['attempts'] = $pending['attempts'] + 1;
                if ($record['pending']['attempts'] >= self::ATTEMPTS) {
                    $record['pending'] = null;
                    return 'locked';
                }
                return 'wrong';
            }
            $record['pending'] = null;
            return 'ok';
        });
    }

    private function mac(string $uid, string $device, string $curve, string $code): string
    {
        return hash_hmac('sha256', $uid . '|' . $device . '|' . $curve . '|' . $code, $this->key);
    }

    private function locked(string $uid, callable $work): mixed
    {
        if (!is_dir($this->directory) && !mkdir($this->directory, 0700, true) && !is_dir($this->directory)) {
            throw new RuntimeException('device_verification_unavailable');
        }
        $path = $this->directory . '/' . hash('sha256', $uid) . '.json';
        $lock = fopen($path, 'c+');
        if ($lock === false || !flock($lock, LOCK_EX)) throw new RuntimeException('device_verification_unavailable');
        try {
            $record = json_decode((string) stream_get_contents($lock), true);
            if (!is_array($record)) $record = [];
            $record += ['pending' => null, 'sends' => []];
            $result = $work($record);
            rewind($lock);
            ftruncate($lock, 0);
            fwrite($lock, json_encode($record));
            fflush($lock);
            chmod($path, 0600);
            return $result;
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }
}
