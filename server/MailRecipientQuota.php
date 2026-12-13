<?php
declare(strict_types=1);

/** 宛先を保存せず、アカウントを変えた認証メールの大量送信も抑える。 */
final class MailRecipientQuota
{
    public static function consume(string $directory, string $email, int $now): int
    {
        [$local, $domain] = explode('@', strtolower(trim($email)), 2);
        if ($domain === 'gmail.com' || $domain === 'googlemail.com') {
            $local = str_replace('.', '', explode('+', $local, 2)[0]);
            $domain = 'gmail.com';
        }
        if (!is_dir($directory) && !mkdir($directory, 0700, true) && !is_dir($directory)) throw new RuntimeException('mail_quota_unavailable');
        $path = $directory . '/' . hash('sha256', $local . '@' . $domain) . '.json';
        $lock = fopen($path, 'c+');
        if ($lock === false || !flock($lock, LOCK_EX)) throw new RuntimeException('mail_quota_unavailable');
        try {
            $times = json_decode((string) stream_get_contents($lock), true);
            if (!is_array($times)) $times = [];
            $times = array_values(array_filter($times, static fn($at): bool => is_int($at) && $at > $now - 86400));
            $hour = array_values(array_filter($times, static fn(int $at): bool => $at > $now - 3600));
            if (count($times) >= 20) return max(1, min($times) + 86400 - $now);
            if (count($hour) >= 10) return max(1, min($hour) + 3600 - $now);
            $times[] = $now;
            rewind($lock); ftruncate($lock, 0); fwrite($lock, json_encode($times)); fflush($lock); chmod($path, 0600);
            return 0;
        } finally { flock($lock, LOCK_UN); fclose($lock); }
    }
}
