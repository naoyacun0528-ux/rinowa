<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
// fail() は終了するので、ここでは例外に置き換える。
function fail(int $status, string $code): never { throw new RuntimeException("$status:$code"); }
require_once __DIR__ . '/../RequestHeaders.php';
function expect(bool $condition, string $label): void { if (!$condition) throw new RuntimeException($label); }
function outcome(callable $run): string { try { $run(); return 'ok'; } catch (RuntimeException $e) { return $e->getMessage(); } }

$_SERVER = [];
expect(outcome('requirePost') === '405:method', 'get_is_refused');
expect(outcome(fn () => requirePost('method_not_allowed')) === '405:method_not_allowed', 'custom_code');
$_SERVER['REQUEST_METHOD'] = 'POST';
expect(outcome('requirePost') === 'ok', 'post_is_accepted');

$_SERVER = [];
expect(outcome('bearerToken') === '401:no_token', 'missing_header');
foreach (['Basic abc', 'Bearer', 'Bearer ', 'Bearer a b', 'bearer'] as $bad) {
    $_SERVER = ['HTTP_AUTHORIZATION' => $bad];
    expect(outcome('bearerToken') === '401:no_token', "bad_header:$bad");
}
$_SERVER = ['HTTP_AUTHORIZATION' => 'Bearer abc.def.ghi'];
expect(bearerToken() === 'abc.def.ghi', 'token_is_returned');
$_SERVER = ['HTTP_AUTHORIZATION' => 'bearer   abc.def.ghi  '];
expect(bearerToken() === 'abc.def.ghi', 'case_and_spaces');
$_SERVER = ['REDIRECT_HTTP_AUTHORIZATION' => 'Bearer redirected'];
expect(bearerToken() === 'redirected', 'redirect_header');

$ajax = ['HTTP_X_REQUESTED_WITH' => 'XmlHttpRequest'];
$_SERVER = $ajax;
expect(outcome(fn () => requireSameSite(true)) === 'ok', 'android_has_no_origin');
expect(outcome(fn () => requireSameSite(false)) === '403:origin', 'web_only_needs_origin');
$_SERVER = $ajax + ['HTTP_ORIGIN' => 'https://echo.nextlab.blog'];
expect(outcome(fn () => requireSameSite(false)) === 'ok', 'own_origin');
$_SERVER = $ajax + ['HTTP_ORIGIN' => 'https://evil.example'];
expect(outcome(fn () => requireSameSite(true)) === '403:origin', 'foreign_origin');
$_SERVER = ['HTTP_ORIGIN' => 'https://echo.nextlab.blog'];
expect(outcome(fn () => requireSameSite(true)) === '403:origin', 'custom_header_required');
echo "PASS request headers: method, bearer token and same-site checks\n";
