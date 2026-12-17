<?php
declare(strict_types=1);

/**
 * 管理者ページに出す、全体の使用量。
 *
 * 出すのは合計だけで、誰が・誰とは出さない（docs/PRIVACY_PRINCIPLES.md「集計優先」）。
 * conversations 配下に触れるのは2つだけ:
 *   - messages は COUNT。Firestore が件数だけを返すので、文書は1件も受け取らない
 *   - calls は kind・startedAt・answeredAt・endedAt の4項目だけを選んで読む
 * ここに読む項目を足す前に、PRIVACY_PRINCIPLES を読むこと。
 *
 * 通信は外から渡す。
 *   $send(array $requests): array   HttpBatch::send と同じ形（url / method / body）→ [状態コード, 本文]
 */
final class AdminStats
{
    public const DAYS = 30;
    private const BUCKETS = 8;
    private const JST = 9 * 3600;

    /** @param callable(array): array $send */
    public function __construct(private $send, private string $base) {}

    /**
     * 写真・動画が置かれた時刻の一覧。保管場所を全部歩くので、結果を1時間覚える。
     * 画面の「更新」を続けて押しても歩き直さない。
     *
     * @return list<int>
     */
    public static function mediaTimes(string $objects, string $cachePath, int $now): array
    {
        if (is_file($cachePath) && $now - (int) filemtime($cachePath) < 3600) {
            $cached = json_decode((string) file_get_contents($cachePath), true);
            if (is_array($cached)) return $cached;
        }
        $times = [];
        if (!is_dir($objects)) return $times;
        foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($objects, FilesystemIterator::SKIP_DOTS)) as $file) {
            // 原本は圧縮版と対で置かれるので、数えるのは圧縮版だけ。
            if ($file->isFile() && preg_match('/^[0-9a-f]{64}\.perm$/', $file->getFilename())) $times[] = (int) $file->getMTime();
        }
        if (file_put_contents($cachePath, json_encode($times), LOCK_EX) !== false) @chmod($cachePath, 0600);
        return $times;
    }

    /**
     * @param list<array> $accounts AdminAccounts::list() の結果
     * @param array<string, list<int>> $known 締まった日の、3時間ごとの件数（前回までの結果）
     * @param list<int> $mediaTimes 写真・動画が置かれた時刻
     * @return array{0: array, 1: array<string, list<int>>} [画面に出す集計, 次回のために覚える日ごとの件数]
     */
    public function compute(int $now, array $accounts, array $known, array $mediaTimes): array
    {
        $today = intdiv($now + self::JST, 86400) * 86400 - self::JST;
        $first = $today - (self::DAYS - 1) * 86400;
        $width = intdiv(86400, self::BUCKETS);

        $requests = ['total' => $this->count(null, null)];
        $wanted = [];
        for ($day = $first; $day <= $today; $day += 86400) {
            $key = gmdate('Y-m-d', $day + self::JST);
            $cached = $known[$key] ?? null;
            if ($day < $today && is_array($cached) && count($cached) === self::BUCKETS) continue;
            $wanted[$key] = $day;
            for ($b = 0; $b < self::BUCKETS; $b++) {
                $requests["$key/$b"] = $this->count($day + $b * $width, $day + ($b + 1) * $width);
            }
        }
        $requests['calls'] = $this->query('calls', ['kind', 'startedAt', 'answeredAt', 'endedAt'], $first);
        $requests['devices'] = $this->query('trustedDevices', ['platform', 'revoked'], null);
        $replies = ($this->send)($requests);

        $days = [];
        $daily = [];
        $hours = array_fill(0, self::BUCKETS, 0);
        for ($day = $first; $day <= $today; $day += 86400) {
            $key = gmdate('Y-m-d', $day + self::JST);
            if (isset($wanted[$key])) {
                $counts = [];
                for ($b = 0; $b < self::BUCKETS; $b++) $counts[] = self::countOf($replies["$key/$b"]);
            } else {
                $counts = array_map('intval', $known[$key]);
            }
            $days[$key] = $counts;
            $daily[] = array_sum($counts);
            foreach ($counts as $b => $n) $hours[$b] += $n;
        }

        $calls = ['audio' => ['count' => 0, 'seconds' => 0], 'video' => ['count' => 0, 'seconds' => 0]];
        foreach (self::documents($replies['calls']) as $fields) {
            $kind = $fields['kind']['stringValue'] ?? '';
            if (!isset($calls[$kind])) continue;
            $calls[$kind]['count']++;
            $answered = self::time($fields['answeredAt'] ?? null);
            $ended = self::time($fields['endedAt'] ?? null);
            // 応答時刻を書かない古い版の通話と、応答されなかった通話は、回数にだけ入る。
            if ($answered !== null && $ended !== null && $ended > $answered) $calls[$kind]['seconds'] += min(86400, $ended - $answered);
        }

        $platforms = ['android' => 0, 'web' => 0];
        foreach (self::documents($replies['devices']) as $fields) {
            if (($fields['revoked']['booleanValue'] ?? false) === true) continue;
            $platform = $fields['platform']['stringValue'] ?? '';
            if (isset($platforms[$platform])) $platforms[$platform]++;
        }

        $active = 0;
        $registered = 0;
        $suspended = 0;
        foreach ($accounts as $account) {
            if ($account['disabled']) { $suspended++; continue; }
            $registered++;
            if ($account['lastSeenAt'] > $now - 7 * 86400) $active++;
        }

        $media = count(array_filter($mediaTimes, static fn(int $at): bool => $at >= $first));
        return [[
            'computedAt' => $now,
            'users' => ['registered' => $registered, 'active7' => $active, 'suspended' => $suspended],
            'messages' => [
                'total' => self::countOf($replies['total']),
                'month' => array_sum($daily),
                'week' => array_sum(array_slice($daily, -7)),
                'previousWeek' => array_sum(array_slice($daily, -14, 7)),
                'daily' => $daily,
            ],
            'hours' => $hours,
            'calls' => $calls,
            'media' => ['month' => $media, 'total' => count($mediaTimes)],
            'devices' => $platforms,
        ], $days];
    }

    private function count(?int $from, ?int $to): array
    {
        $query = ['from' => [['collectionId' => 'messages', 'allDescendants' => true]]];
        if ($from !== null) {
            $query['where'] = ['compositeFilter' => ['op' => 'AND', 'filters' => [
                self::since('sentAt', 'GREATER_THAN_OR_EQUAL', $from),
                self::since('sentAt', 'LESS_THAN', $to),
            ]]];
        }
        return ['url' => $this->base . ':runAggregationQuery', 'method' => 'POST', 'body' => [
            'structuredAggregationQuery' => [
                'structuredQuery' => $query,
                'aggregations' => [['alias' => 'n', 'count' => (object) []]],
            ],
        ]];
    }

    private function query(string $collection, array $fields, ?int $from): array
    {
        $query = [
            'from' => [['collectionId' => $collection, 'allDescendants' => true]],
            'select' => ['fields' => array_map(static fn(string $f): array => ['fieldPath' => $f], $fields)],
            'limit' => 20000,
        ];
        if ($from !== null) $query['where'] = self::since('startedAt', 'GREATER_THAN_OR_EQUAL', $from);
        return ['url' => $this->base . ':runQuery', 'method' => 'POST', 'body' => ['structuredQuery' => $query]];
    }

    private static function since(string $field, string $op, int $at): array
    {
        return ['fieldFilter' => [
            'field' => ['fieldPath' => $field], 'op' => $op,
            'value' => ['timestampValue' => gmdate('Y-m-d\TH:i:s\Z', $at)],
        ]];
    }

    private static function countOf(array $reply): int
    {
        [$status, $raw] = $reply;
        $value = $status === 200 ? (json_decode($raw, true)[0]['result']['aggregateFields']['n']['integerValue'] ?? null) : null;
        if ($value === null) throw new RuntimeException('stats_unavailable');
        return (int) $value;
    }

    /** @return list<array> 各文書の fields */
    private static function documents(array $reply): array
    {
        [$status, $raw] = $reply;
        $rows = $status === 200 ? json_decode($raw, true) : null;
        if (!is_array($rows)) throw new RuntimeException('stats_unavailable');
        $out = [];
        foreach ($rows as $row) if (isset($row['document'])) $out[] = $row['document']['fields'] ?? [];
        return $out;
    }

    private static function time(mixed $value): ?int
    {
        $text = is_array($value) ? ($value['timestampValue'] ?? null) : null;
        if (!is_string($text)) return null;
        $at = strtotime($text);
        return $at === false ? null : $at;
    }
}
