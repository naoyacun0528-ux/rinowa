<?php
declare(strict_types=1);

/**
 * 窓口ごとに同じ書き方をしていた、要求の入口の確認をまとめたもの。
 * 断るときは push_auth.php の fail() を使う（コードだけを返す）。
 */

/** POST 以外は断る。 */
function requirePost(string $code = 'method'): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') fail(405, $code);
}

/**
 * Authorization の Bearer トークンを取り出す。無ければ 401。
 * CGI で動く PHP には、.htaccess の書き換えを通したものが REDIRECT_ 付きで届くことがある。
 */
function bearerToken(): string
{
    $header = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
    if (!is_string($header) || !preg_match('/^Bearer\s+(\S+)$/i', trim($header), $match)) fail(401, 'no_token');
    return $match[1];
}

/**
 * 別のサイトのページから送られた要求を断る。
 * Web は Origin が付く。Android は付かないので、$allowNoOrigin のときは無くてもよい（あるときは自サイトと照合する）。
 * 独自ヘッダーは別サイトのページからは付けられない。
 */
function requireSameSite(bool $allowNoOrigin): void
{
    $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
    $originAllowed = $origin === 'https://echo.nextlab.blog' || ($allowNoOrigin && $origin === '');
    if (!$originAllowed || ($_SERVER['HTTP_X_REQUESTED_WITH'] ?? '') !== 'XmlHttpRequest') fail(403, 'origin');
}
