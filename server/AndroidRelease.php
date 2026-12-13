<?php
declare(strict_types=1);

/**
 * Android アプリ（アプリ内更新）に案内する、最新の版。
 *
 * 置き場所は公開領域の外（echo-secrets/android-release.json）。`tools/publish.sh` が APK を上げるときに、
 * 版・SHA-256・大きさ・取得先を書く。アプリはこの案内を見て APK を取り、署名と版を確かめてから入れる
 * （最後に守るのは Android の署名検査）。ここは、案内の形が正しいものだけを、必要な項目だけ返す。
 * Android 側の読み取り（UpdateManifest.kt）と同じ規則で、片方だけ緩めてはいけない。
 */
final class AndroidRelease
{
    public const HOST = 'echo.nextlab.blog';
    public const MAX_BYTES = 300 * 1024 * 1024;
    public const MAX_NOTES = 500;

    /** @return array{versionCode:int,versionName:string,sha256:string,size:int,url:string,notes:string}|null 形が合わなければ null */
    public static function publicView(mixed $record): ?array
    {
        if (!is_array($record)) return null;
        $code = $record['versionCode'] ?? null;
        $name = $record['versionName'] ?? null;
        $hash = $record['sha256'] ?? null;
        $size = $record['size'] ?? null;
        $url = $record['url'] ?? null;
        $notes = $record['notes'] ?? '';
        if (!is_int($code) || $code <= 0 || !is_string($name) || !is_string($hash) || !is_int($size) || !is_string($url) || !is_string($notes)) return null;
        if (!preg_match('/^\d{1,3}\.\d{1,3}\.\d{1,3}$/D', $name) || !preg_match('/^[0-9a-f]{64}$/D', $hash)) return null;
        if ($size < 1 || $size > self::MAX_BYTES || mb_strlen($notes) > self::MAX_NOTES) return null;
        $pattern = '#^https://' . preg_quote(self::HOST, '#') . '/[A-Za-z0-9_-]{1,64}/download\.php\?f=rinowa-(\d{1,3}\.\d{1,3}\.\d{1,3})-release\.apk$#D';
        // 版の名前が、ファイルの名前と食い違う案内は、取り違えか細工。
        if (!preg_match($pattern, $url, $match) || $match[1] !== $name) return null;
        return ['versionCode' => $code, 'versionName' => $name, 'sha256' => $hash, 'size' => $size, 'url' => $url, 'notes' => $notes];
    }
}
