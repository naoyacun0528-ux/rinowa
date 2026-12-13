<?php
declare(strict_types=1);

/** 署名が正しく期限内でも、退会・無効化・セッション失効後のトークンは使えない。 */
final class AccountTokenStatus
{
    public static function current(array $user, string $uid, int $authenticatedAt): bool
    {
        if (($user['localId'] ?? '') !== $uid || ($user['disabled'] ?? false) !== false) return false;
        $validSince = $user['validSince'] ?? '0';
        if (!is_string($validSince) && !is_int($validSince)) return false;
        if (!preg_match('/^[0-9]{1,12}$/D', (string) $validSince)) return false;
        return $authenticatedAt >= (int) $validSince;
    }

    /**
     * accounts:lookup の返事から判定する。照会自体が失敗したときは null（有効とも無効とも言えない）。
     * 削除済みのアカウントは users が空で返るので、無効として扱う。
     */
    public static function fromLookup(int $status, string $body, string $uid, int $authenticatedAt): ?bool
    {
        if ($status < 200 || $status >= 300) return null;
        $reply = json_decode($body, true);
        if (!is_array($reply)) return null;
        $user = $reply['users'][0] ?? [];
        return is_array($user) && self::current($user, $uid, $authenticatedAt);
    }
}
