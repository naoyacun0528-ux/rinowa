<?php
declare(strict_types=1);

/** 残すのはバイト数とハッシュにしたアカウントIDだけ。平文・鍵・要求の記録は残さない。 */
final class MediaLimitException extends RuntimeException {
    public function __construct(public readonly int $status, string $code) { parent::__construct($code); }
}
final class MediaQuota {
    private PDO $db;
    public const DEFAULTS = [
        'requests_per_minute' => 240, 'requests_per_day' => 20000,
        'ip_requests_per_minute' => 1200, 'ip_requests_per_day' => 200000,
        'account_objects' => 5000, 'total_objects' => 50000,
        'account_bytes' => 5 * 1024 ** 3, 'total_bytes' => 20 * 1024 ** 3,
        'upload_bytes_per_day' => 2 * 1024 ** 3, 'download_bytes_per_day' => 8 * 1024 ** 3,
        // 新しい保存利用者をまとめて制限し、多数UIDで総容量を使い切る速度を抑える。
        'new_owner_seconds' => 7 * 86400, 'new_owner_total_bytes' => 5 * 1024 ** 3,
        'total_upload_bytes_per_day' => 8 * 1024 ** 3,
        'new_owners_per_day' => 1000,
    ];
    private array $limits;
    public function __construct(string $path, array $limits = []) {
        $this->limits = array_replace(self::DEFAULTS, $limits);
        foreach ($this->limits as $key => $value) {
            if (!array_key_exists($key, self::DEFAULTS) || !is_int($value) || $value < 1) throw new RuntimeException('invalid_media_limits');
        }
        $this->db = new PDO('sqlite:' . $path, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        $this->db->exec('PRAGMA busy_timeout=5000');
        $this->db->exec('PRAGMA journal_mode=WAL');
        $this->db->exec('CREATE TABLE IF NOT EXISTS usage(owner TEXT PRIMARY KEY, minute INTEGER, minute_requests INTEGER, day INTEGER, day_requests INTEGER, uploaded INTEGER, downloaded INTEGER)');
        $this->db->exec('CREATE TABLE IF NOT EXISTS objects(id TEXT PRIMARY KEY, owner TEXT NOT NULL, bytes INTEGER NOT NULL, updated INTEGER NOT NULL)');
        $this->db->exec('CREATE INDEX IF NOT EXISTS object_owner ON objects(owner)');
        $this->db->exec('CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value INTEGER NOT NULL)');
        $this->db->exec('CREATE TABLE IF NOT EXISTS owners(owner TEXT PRIMARY KEY, first_seen INTEGER NOT NULL)');
        $this->db->exec('CREATE INDEX IF NOT EXISTS owner_age ON owners(first_seen)');
        $this->db->exec('CREATE TABLE IF NOT EXISTS daily_uploads(day INTEGER PRIMARY KEY, bytes INTEGER NOT NULL)');
        // 更新前から容量台帳に載っていた利用者は、新規利用者扱いへ戻さない。
        $legacyAge = time() - $this->limits['new_owner_seconds'];
        $migrate = $this->db->prepare('INSERT OR IGNORE INTO owners SELECT owner, ? FROM objects GROUP BY owner');
        $migrate->execute([$legacyAge]);
    }
    private function atomic(callable $action): mixed {
        $this->db->exec('BEGIN IMMEDIATE');
        try { $result = $action(); $this->db->exec('COMMIT'); return $result; }
        catch (Throwable $error) { $this->db->exec('ROLLBACK'); throw $error; }
    }
    private static function owner(string $uid): string { return hash('sha256', $uid); }
    private function usage(string $uid, int $now): array {
        $owner = self::owner($uid);
        $query = $this->db->prepare('SELECT * FROM usage WHERE owner=?'); $query->execute([$owner]);
        $row = $query->fetch(PDO::FETCH_ASSOC) ?: ['minute' => 0, 'minute_requests' => 0, 'day' => 0, 'day_requests' => 0, 'uploaded' => 0, 'downloaded' => 0];
        if ((int)$row['minute'] !== intdiv($now, 60)) { $row['minute'] = intdiv($now, 60); $row['minute_requests'] = 0; }
        if ((int)$row['day'] !== intdiv($now, 86400)) { $row['day'] = intdiv($now, 86400); $row['day_requests'] = $row['uploaded'] = $row['downloaded'] = 0; }
        $row['owner'] = $owner;
        return $row;
    }
    private function saveUsage(array $row): void {
        $query = $this->db->prepare('INSERT OR REPLACE INTO usage VALUES(?,?,?,?,?,?,?)');
        $query->execute([$row['owner'], $row['minute'], $row['minute_requests'], $row['day'], $row['day_requests'], $row['uploaded'], $row['downloaded']]);
    }
    public function request(string $uid, ?int $now = null): void {
        $this->requestBudget($uid, false, $now);
    }
    /** 共有回線の予算はUID別とは分ける。認証後のUID上限は必ず別途適用する。 */
    public function requestIp(string $ip, ?int $now = null): void {
        $this->requestBudget('ip:' . $ip, true, $now);
    }
    private function requestBudget(string $uid, bool $shared, ?int $now): void {
        $this->atomic(function () use ($uid, $shared, $now) {
            $row = $this->usage($uid, $now ?? time());
            $prefix = $shared ? 'ip_' : '';
            if (++$row['minute_requests'] > $this->limits[$prefix . 'requests_per_minute'] || ++$row['day_requests'] > $this->limits[$prefix . 'requests_per_day']) throw new MediaLimitException(429, 'media_rate_limit');
            $this->saveUsage($row);
        });
    }
    /** 書き込む前に容量を予約する。同じオブジェクトを別のUIDが横取りすることはできない。 */
    public function upload(string $uid, string $id, int $total, int $chunk, ?int $now = null): void {
        if ($total < 0 || $chunk < 0 || $chunk > $total) throw new RuntimeException('invalid_reservation');
        $this->atomic(function () use ($uid, $id, $total, $chunk, $now) {
            $clock = $now ?? time();
            $owner = self::owner($uid);
            $find = $this->db->prepare('SELECT * FROM objects WHERE id=?'); $find->execute([$id]); $old = $find->fetch(PDO::FETCH_ASSOC);
            if ($old && !hash_equals($old['owner'], $owner)) throw new MediaLimitException(409, 'upload_owned_by_another_account');
            if (!$old) {
                $count = $this->db->prepare('SELECT COUNT(*) FROM objects WHERE owner=?'); $count->execute([$owner]);
                if ((int)$count->fetchColumn() >= $this->limits['account_objects'] || (int)$this->db->query('SELECT COUNT(*) FROM objects')->fetchColumn() >= $this->limits['total_objects']) throw new MediaLimitException(413, 'media_object_quota');
            }
            $delta = $total - (int)($old['bytes'] ?? 0);
            if ($delta < 0) throw new MediaLimitException(409, 'storage_offset_mismatch');
            $sum = $this->db->prepare('SELECT COALESCE(SUM(bytes),0) FROM objects WHERE owner=?'); $sum->execute([$owner]);
            if ((int)$sum->fetchColumn() + $delta > $this->limits['account_bytes'] || (int)$this->db->query('SELECT COALESCE(SUM(bytes),0) FROM objects')->fetchColumn() + $delta > $this->limits['total_bytes']) throw new MediaLimitException(413, 'media_storage_quota');
            $known = $this->db->prepare('SELECT first_seen FROM owners WHERE owner=?');
            $known->execute([$owner]);
            if ($known->fetchColumn() === false) {
                $newOwners = $this->db->prepare('SELECT COUNT(*) FROM owners WHERE first_seen >= ?');
                $newOwners->execute([intdiv($clock, 86400) * 86400]);
                if ((int)$newOwners->fetchColumn() >= $this->limits['new_owners_per_day']) throw new MediaLimitException(429, 'new_owner_daily_limit');
            }
            $register = $this->db->prepare('INSERT OR IGNORE INTO owners VALUES(?,?)');
            $register->execute([$owner, $clock]);
            $age = $this->db->prepare('SELECT first_seen FROM owners WHERE owner=?');
            $age->execute([$owner]);
            $cutoff = $clock - $this->limits['new_owner_seconds'];
            if ((int)$age->fetchColumn() > $cutoff) {
                $pool = $this->db->prepare('SELECT COALESCE(SUM(objects.bytes),0) FROM objects JOIN owners USING(owner) WHERE owners.first_seen > ?');
                $pool->execute([$cutoff]);
                if ((int)$pool->fetchColumn() + $delta > min($this->limits['new_owner_total_bytes'], $this->limits['total_bytes'])) throw new MediaLimitException(413, 'new_owner_pool_quota');
            }
            $day = intdiv($clock, 86400);
            $global = $this->db->prepare('SELECT bytes FROM daily_uploads WHERE day=?');
            $global->execute([$day]);
            $dailyBytes = (int)$global->fetchColumn();
            if ($dailyBytes + $chunk > $this->limits['total_upload_bytes_per_day']) throw new MediaLimitException(429, 'global_upload_rate');
            $row = $this->usage($uid, $clock);
            if ($row['uploaded'] + $chunk > $this->limits['upload_bytes_per_day']) throw new MediaLimitException(429, 'media_upload_quota');
            $row['uploaded'] += $chunk; $this->saveUsage($row);
            $daily = $this->db->prepare('INSERT OR REPLACE INTO daily_uploads VALUES(?,?)');
            $daily->execute([$day, $dailyBytes + $chunk]);
            $save = $this->db->prepare('INSERT OR REPLACE INTO objects VALUES(?,?,?,?)'); $save->execute([$id, $owner, $total, $clock]);
        });
    }
    public function download(string $uid, int $bytes, ?int $now = null): void {
        if ($bytes < 0) throw new RuntimeException('invalid_download_bytes');
        $this->atomic(function () use ($uid, $bytes, $now) {
            $row = $this->usage($uid, $now ?? time());
            if ($row['downloaded'] + $bytes > $this->limits['download_bytes_per_day']) throw new MediaLimitException(429, 'media_download_quota');
            $row['downloaded'] += $bytes; $this->saveUsage($row);
        });
    }
    public function truncate(string $uid, string $id, int $bytes): void {
        if ($bytes < 0) throw new RuntimeException('invalid_truncation');
        $this->atomic(function () use ($uid, $id, $bytes) {
            $query = $this->db->prepare('UPDATE objects SET bytes=? WHERE id=? AND owner=? AND bytes>=?');
            $query->execute([$bytes, $id, self::owner($uid), $bytes]);
        });
    }
    public function release(string $id): void {
        $this->atomic(function () use ($id) { $query = $this->db->prepare('DELETE FROM objects WHERE id=?'); $query->execute([$id]); });
    }
    public function seed(string $id, string $uid, int $bytes): void {
        $query = $this->db->prepare('INSERT OR IGNORE INTO objects VALUES(?,?,?,?)'); $query->execute([$id, self::owner($uid), $bytes, time()]);
        $owner = $this->db->prepare('INSERT OR IGNORE INTO owners VALUES(?,?)');
        $owner->execute([self::owner($uid), time() - $this->limits['new_owner_seconds']]);
    }
    /** 既存分の取り込みは一度だけ、順番に行う。完了したものも途中のものも数える。 */
    public function adopt(string $root): void {
        $this->atomic(function () use ($root) {
            if ($this->db->query("SELECT value FROM meta WHERE key='adopted'")->fetchColumn()) return;
            $objects = $root . '/objects';
            if (is_dir($objects)) foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($objects, FilesystemIterator::SKIP_DOTS)) as $file) {
                if (!$file->isFile() || !preg_match('/^([0-9a-f]{64})\.(perm|orig)$/', $file->getFilename(), $match)) continue;
                $meta = is_file($file->getPathname() . '.json') ? json_decode((string)file_get_contents($file->getPathname() . '.json'), true) : null;
                $this->seed($match[1] . '.' . $match[2], (string)($meta['uid'] ?? 'legacy-unowned'), $file->getSize());
            }
            foreach (glob($root . '/parts/*.part') ?: [] as $part) {
                $meta = is_file($part . '.json') ? json_decode((string)file_get_contents($part . '.json'), true) : null;
                $this->seed(basename($part, '.part'), (string)($meta['uid'] ?? 'legacy-unowned'), (int)filesize($part));
            }
            $this->db->exec("INSERT INTO meta VALUES('adopted',1)");
        });
    }
    public function prune(?int $now = null): void {
        $query = $this->db->prepare('DELETE FROM usage WHERE day < ?'); $query->execute([intdiv($now ?? time(), 86400) - 2]);
        $daily = $this->db->prepare('DELETE FROM daily_uploads WHERE day < ?'); $daily->execute([intdiv($now ?? time(), 86400) - 2]);
        $owners = $this->db->prepare('DELETE FROM owners WHERE first_seen < ? AND owner NOT IN (SELECT owner FROM objects)');
        $owners->execute([($now ?? time()) - 30 * 86400]);
    }
}
