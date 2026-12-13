<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
// 本物の窓口を、合成の置き場所で動かす。通信先は 127.0.0.1 だけ。認証と回数制限は、この窓口が使うぶんだけ差し替える。
function must(bool $ok, string $label): void { if (!$ok) throw new RuntimeException($label); }
$root = sys_get_temp_dir() . '/rinowa-update-' . bin2hex(random_bytes(8));
mkdir($root, 0700);
$source = dirname(__DIR__);
$code = str_replace("'/home/nextlab/echo-secrets/android-release.json'", var_export($root . '/release.json', true), (string) file_get_contents($source . '/android-update.php'));
file_put_contents($root . '/android-update.php', $code);
copy($source . '/AndroidRelease.php', $root . '/AndroidRelease.php');
file_put_contents($root . '/push_auth.php', '<?php function fail(int $s, string $c): never { http_response_code($s); echo json_encode(["error"=>$c]); exit; }');
file_put_contents($root . '/api_guard.php', '<?php function apiRate(string $e, ?string $u = null): void {}');
$socket = stream_socket_server('tcp://127.0.0.1:0');
$port = (int) substr(strrchr(stream_socket_get_name($socket, false), ':'), 1);
fclose($socket);
$server = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . $port, '-t', $root], [0 => ['pipe', 'r'], 1 => ['file', $root . '/out', 'a'], 2 => ['file', $root . '/err', 'a']], $pipes);
fclose($pipes[0]);
$request = function (string $method = 'GET') use ($port): array {
    $curl = curl_init('http://127.0.0.1:' . $port . '/android-update.php');
    curl_setopt_array($curl, [CURLOPT_RETURNTRANSFER => true, CURLOPT_CUSTOMREQUEST => $method, CURLOPT_TIMEOUT => 5, CURLOPT_NOBODY => $method === 'HEAD']);
    $body = (string) curl_exec($curl);
    $status = (int) curl_getinfo($curl, CURLINFO_HTTP_CODE);
    unset($curl);
    return [$status, $body];
};
try {
    for ($i = 0; $i < 40; $i++) { usleep(50000); if ($request()[0] === 204) break; }
    [$status] = $request();
    must($status === 204, 'no_release_is_204');

    $good = ['versionCode' => 150, 'versionName' => '0.24.1', 'sha256' => str_repeat('cd', 32), 'size' => 123456,
        'url' => 'https://echo.nextlab.blog/slug123/download.php?f=rinowa-0.24.1-release.apk', 'notes' => 'テスト', 'internalPath' => '/secret'];
    file_put_contents($root . '/release.json', json_encode($good));
    [$status, $body] = $request();
    $view = json_decode($body, true);
    must($status === 200 && $view['versionCode'] === 150 && $view['url'] === $good['url'], 'good_release_is_served');
    must(!array_key_exists('internalPath', $view), 'private_fields_are_not_served');

    file_put_contents($root . '/release.json', json_encode(['url' => 'https://evil.example/x'] + $good));
    must($request()[0] === 204, 'tampered_release_is_not_served');
    file_put_contents($root . '/release.json', 'not json');
    must($request()[0] === 204, 'corrupt_file_is_not_served');
    must($request('POST')[0] === 405, 'post_is_refused');
    file_put_contents($root . '/release.json', json_encode($good));
    must($request('HEAD')[0] === 200, 'head_is_allowed');
    echo "PASS android update endpoint: 204 without a release, public fields only, tampered files not served, methods\n";
} finally {
    proc_terminate($server); proc_close($server);
    foreach (glob($root . '/*') ?: [] as $file) if (is_file($file)) unlink($file);
    @rmdir($root);
}
