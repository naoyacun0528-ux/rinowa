<?php
declare(strict_types=1);

/**
 * 端末の印が入った、ログインの証明。
 *
 * パスワードで直接ログインした証明からは、どのアカウントかしか分からない。メールの確認を済ませた端末には、
 * 端末IDの印を入れた証明（Firebase のカスタムトークン）を渡し、ログインし直させる。印はそのログインにだけ付き、
 * 証明を更新しても残る。Rules と、このサーバーの窓口は、印の無い証明を断る。
 *
 * 発行するのは、確認のときに渡した合言葉を示した端末にだけ（device-verify.php の session）。
 */
final class DeviceSession
{
    private const AUDIENCE = 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit';
    /** すぐに引き換えるものなので短くする。 */
    private const LIFETIME = 300;

    /** @param array{client_email:string, private_key:string} $key サービスアカウントの鍵 */
    public static function token(string $uid, string $device, array $key, int $now): string
    {
        $encode = static fn(array $part): string => base64UrlEncode(json_encode($part, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
        $body = $encode(['alg' => 'RS256', 'typ' => 'JWT']) . '.' . $encode([
            'iss' => $key['client_email'], 'sub' => $key['client_email'], 'aud' => self::AUDIENCE,
            'iat' => $now, 'exp' => $now + self::LIFETIME,
            'uid' => $uid, 'claims' => ['device' => $device],
        ]);
        $signature = '';
        if (!openssl_sign($body, $signature, $key['private_key'], OPENSSL_ALGO_SHA256)) throw new RuntimeException('session_sign_failed');
        return $body . '.' . base64UrlEncode($signature);
    }

    /** 取り消した端末の目印。証明は更新され続けて切れないので、窓口はここを見て断る。 */
    public static function revokedMark(string $directory, string $uid, string $device): string
    {
        return $directory . '/' . hash('sha256', $uid . ':' . $device) . '.revoked';
    }

    /**
     * この証明を、確認済みの端末のものとして受け取ってよいか。
     * @param array{provider:string, uid:string, device?:string} $claims verifyIdTokenClaims の結果
     */
    public static function accepted(array $claims, string $directory): bool
    {
        $device = $claims['device'] ?? '';
        return $claims['provider'] === 'custom' && $device !== ''
            && !is_file(self::revokedMark($directory, $claims['uid'], $device));
    }
}
