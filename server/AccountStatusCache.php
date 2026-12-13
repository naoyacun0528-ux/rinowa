<?php
declare(strict_types=1);

/**
 * 「このアカウントは有効だった」という照会結果を、短い間だけ覚える。
 *
 * 通知・写真・動画・通話の準備は短い間に何度も来るので、毎回0.3秒の照会を払わない。
 * 覚えるのは有効だった結果だけで、無効・削除・失効の結果は覚えない（次の要求でまた照会する）。
 * 記録はUIDのハッシュを名前にし、中身は validSince と照会した時刻だけ。
 */
final class AccountStatusCache
{
    public function __construct(private string $directory, private int $seconds = 60) {}

    /** @param callable(): array $lookup Authenticationの利用者情報を返す */
    public function current(string $uid, int $authTime, int $now, callable $lookup): bool
    {
        $known = $this->peek($uid, $authTime, $now);
        if ($known !== null) return $known;
        $user = $lookup();
        if (!AccountTokenStatus::current($user, $uid, $authTime)) {
            $this->forget($uid);
            return false;
        }
        $this->store($uid, $user, $now);
        return true;
    }

    /** 覚えている結果。覚えていない・古いときは null（照会が必要）。 */
    public function peek(string $uid, int $authTime, int $now): ?bool
    {
        $path = $this->path($uid);
        $cached = is_file($path) ? json_decode((string) @file_get_contents($path), true) : null;
        if (
            !is_array($cached)
            || !is_int($cached['validSince'] ?? null)
            || !is_int($cached['checkedAt'] ?? null)
            || $cached['checkedAt'] > $now
            || $now - $cached['checkedAt'] >= $this->seconds
        ) {
            return null;
        }
        return $authTime >= $cached['validSince'];
    }

    /** 照会で有効と確かめた利用者情報を覚える。呼ぶ側が有効と確かめてから渡すこと。 */
    public function store(string $uid, array $user, int $now): void
    {
        $this->remember($this->path($uid), ['validSince' => (int) ($user['validSince'] ?? 0), 'checkedAt' => $now]);
    }

    /** 古い「有効」を残さない。 */
    public function forget(string $uid): void
    {
        $path = $this->path($uid);
        if (is_file($path)) @unlink($path);
    }

    private function path(string $uid): string
    {
        return $this->directory . '/' . hash('sha256', $uid) . '.json';
    }

    private function remember(string $path, array $record): void
    {
        // 覚えられなくても判定は済んでいる。次の要求でまた照会するだけ。
        if (!is_dir($this->directory) && !@mkdir($this->directory, 0700, true) && !is_dir($this->directory)) return;
        $temporary = @tempnam($this->directory, '.status-');
        if ($temporary === false) return;
        if (@file_put_contents($temporary, json_encode($record), LOCK_EX) === false || !@chmod($temporary, 0600) || !@rename($temporary, $path)) {
            @unlink($temporary);
        }
    }
}
