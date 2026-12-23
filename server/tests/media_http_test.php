<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }

// 開発機でだけ実行する。公開領域からは実行しない。
// 本物の窓口を複製し、差し替えるのは本人確認・
// 非公開の保存場所・運用設定の3つだけ（試験用の作り物に置き換える）。
function checkHttp(bool $condition, string $label): void {
    if (!$condition) throw new RuntimeException($label);
}
function removeFixture(string $path): void {
    foreach (scandir($path) ?: [] as $name) {
        if ($name === '.' || $name === '..') continue;
        $child = $path . '/' . $name;
        if (is_dir($child)) removeFixture($child); else unlink($child);
    }
    rmdir($path);
}
$root = sys_get_temp_dir() . '/rinowa-http-' . bin2hex(random_bytes(8));
mkdir($root, 0700); mkdir($root . '/storage', 0700);
$source = dirname(__DIR__);
foreach (['MediaQuota.php', 'RequestIdentity.php', 'RequestHeaders.php', 'media_guard.php', 'media_common.php', 'media.php', 'media_get.php', 'media_delete.php', 'media_bind.php', 'media_maintenance.php'] as $name) {
    $text = file_get_contents($source . '/' . $name);
    if ($name === 'media_common.php') $text = str_replace("'/home/rinowa/rinowa-media'", var_export($root . '/storage', true), $text);
    if ($name === 'media_guard.php') {
        $begin = strpos($text, 'function mediaPolicy(): array {');
        $end = strpos($text, 'function mediaGuard(): MediaQuota {');
        $text = substr($text, 0, $begin) . "function mediaPolicy(): array { return ['app_check'=>'monitor', 'limits'=>['account_bytes'=>32, 'total_bytes'=>48, 'upload_bytes_per_day'=>128, 'download_bytes_per_day'=>128]]; }\n" . substr($text, $end);
    }
    file_put_contents($root . '/' . $name, $text);
}
file_put_contents($root . '/push_auth.php', <<<'PHP'
<?php
function fail(int $status, string $code): never { http_response_code($status); echo json_encode(['error'=>$code]); exit; }
function verifyIdToken(string $token): string { if (!in_array($token, ['test-one','test-two','test-three'], true)) fail(401, 'bad_token'); return $token; }
function verifyIdTokenRecent(string $token): string { return verifyIdToken($token); }
function serviceAccessToken(): string { return 'synthetic'; }
function firestoreGet(string $path, string $token): ?array { return in_array($path, ['conversations/synthetic-room','conversations/other-room'], true) ? ['memberIds'=>json_decode((string)file_get_contents(__DIR__.'/members.json'),true)] : null; }
function fieldStringArray(array $document, string $name): array { return $document[$name] ?? []; }
PHP);
file_put_contents($root.'/members.json', json_encode(['test-one','test-two']));
$socket = stream_socket_server('tcp://127.0.0.1:0', $errno, $error);
checkHttp($socket !== false, 'port_allocation');
$port = (int)substr(strrchr(stream_socket_get_name($socket, false), ':'), 1); fclose($socket);
$base = 'http://127.0.0.1:' . $port . '/';
$server = proc_open([PHP_BINARY, '-S', '127.0.0.1:' . $port, '-t', $root],
    [0=>['pipe','r'], 1=>['file',$root.'/stdout','a'], 2=>['file',$root.'/stderr','a']], $pipes, null,
    ['PHP_CLI_SERVER_WORKERS'=>'4'] + getenv());
checkHttp(is_resource($server), 'server_start'); fclose($pipes[0]);
function handleHttp(string $path, string $method = 'GET', string $body = '', string $owner = 'test-one', array $headers = []) {
    global $base;
    // 上げるときは必ず会話を付ける。付けない場合を試すときは、空のヘッダーを渡す。
    if (str_starts_with($path, 'media.php') && !preg_grep('/^X-Rinowa-Conversation:/', $headers)) $headers[] = 'X-Rinowa-Conversation: synthetic-room';
    $curl = curl_init($base . $path);
    curl_setopt_array($curl, [CURLOPT_CUSTOMREQUEST=>$method, CURLOPT_RETURNTRANSFER=>true,
        CURLOPT_HTTPHEADER=>array_merge(['Authorization: Bearer '.$owner], $headers), CURLOPT_TIMEOUT=>10]);
    if ($method === 'POST') curl_setopt($curl, CURLOPT_POSTFIELDS, $body);
    return $curl;
}
function requestHttp(string $path, string $method = 'GET', string $body = '', string $owner = 'test-one', array $headers = []): array {
    $curl = handleHttp($path, $method, $body, $owner, $headers);
    $response = curl_exec($curl); $status = curl_getinfo($curl, CURLINFO_HTTP_CODE); unset($curl);
    return [$status, $response];
}
try {
    $ready = false;
    for ($i=0; $i<50; $i++) { if (requestHttp('media_get.php')[0] === 400) { $ready=true; break; } usleep(100000); }
    checkHttp($ready, 'server_readiness');
    $content = 'fixture-ciphertext'; $id = hash('sha256', $content);
    checkHttp(requestHttp('media.php?id='.$id.'&offset=0', 'POST', substr($content,0,4), 'test-one', ['X-Rinowa-Conversation:'])[0] === 400, 'conversation_required');
    checkHttp(requestHttp('media.php?id='.$id.'&offset=0', 'POST', substr($content,0,4))[0] === 200, 'first_chunk');
    checkHttp(requestHttp('media.php?id='.$id.'&offset=4', 'POST', '', 'test-two')[0] === 403, 'owner_hijack');
    checkHttp(requestHttp('media.php?id='.$id.'&offset=0', 'POST', 'x')[0] === 409, 'stale_offset');
    checkHttp(requestHttp('media.php?id='.$id.'&offset=4&final=1', 'POST', substr($content,4))[0] === 200, 'final_chunk');
    $download = requestHttp('media_get.php?id='.$id);
    checkHttp($download === [200,$content], 'download_round_trip');
    checkHttp(requestHttp('media_get.php?id='.$id, 'GET', '', 'test-one', ['Range: bytes=1-3']) === [206,substr($content,1,3)], 'range_download');
    checkHttp(json_decode(requestHttp('media_delete.php?id='.$id.'&class=perm', 'POST', '', 'test-two')[1],true)['removed'] === [], 'foreign_delete');
    $overflow = str_repeat('z', 16);
    checkHttp(requestHttp('media.php?id='.hash('sha256',$overflow).'&final=1', 'POST', $overflow)[0] === 413, 'storage_limit_http');
    checkHttp(json_decode(requestHttp('media_delete.php?id='.$id.'&class=perm', 'POST')[1],true)['removed'] === ['perm'], 'owner_delete');
    checkHttp(requestHttp('media_get.php?id='.$id)[0] === 404, 'deleted_object');
    $original = 'original'; $originalId = hash('sha256', $original);
    checkHttp(requestHttp('media.php?id='.$originalId.'&class=orig&final=1', 'POST', $original)[0] === 200, 'original_upload');
    checkHttp(requestHttp('media_get.php?id='.$originalId.'&class=orig') === [200,$original], 'fresh_original_readable');
    $originalPath = $root.'/storage/objects/'.substr($originalId,0,2).'/'.substr($originalId,2,2).'/'.$originalId.'.orig';
    touch($originalPath, time() - 30 * 86400);
    checkHttp(requestHttp('media_get.php?id='.$originalId.'&class=orig', 'HEAD')[0] === 404, 'expired_head_denied');
    checkHttp(requestHttp('media_get.php?id='.$originalId.'&class=orig', 'GET', '', 'test-one', ['Range: bytes=0-1'])[0] === 404, 'expired_range_denied');
    checkHttp(requestHttp('media_get.php?id='.$originalId.'&class=orig')[0] === 404, 'expired_get_denied_without_sweep');
    $permanent = 'permanent'; $permanentId = hash('sha256', $permanent);
    checkHttp(requestHttp('media.php?id='.$permanentId.'&final=1', 'POST', $permanent)[0] === 200, 'retention_perm_upload');
    $maintenance = escapeshellarg(PHP_BINARY).' '.escapeshellarg($root.'/media_maintenance.php');
    $report = json_decode((string)shell_exec($maintenance), true);
    checkHttp(($report['removed'] ?? null) === 1 && !is_file($originalPath), 'maintenance_removes_expired_original');
    checkHttp(requestHttp('media_get.php?id='.$permanentId) === [200,$permanent], 'maintenance_preserves_perm');
    checkHttp((json_decode((string)shell_exec($maintenance), true)['removed'] ?? null) === 0, 'maintenance_idempotent');
    checkHttp(requestHttp('media_maintenance.php')[0] === 404, 'maintenance_not_public');
    checkHttp(requestHttp('media.php?id='.$originalId.'&class=orig&final=1', 'POST', $original)[0] === 200, 'expired_quota_released');
    $metadata = json_decode((string)file_get_contents($originalPath.'.json'), true); $metadata['expiresAt'] = time()-1;
    file_put_contents($originalPath.'.json', json_encode($metadata));
    checkHttp(requestHttp('media_get.php?id='.$originalId.'&class=orig')[0] === 404, 'metadata_can_shorten_expiry');
    checkHttp((json_decode((string)shell_exec($maintenance), true)['removed'] ?? null) === 1, 'metadata_deadline_swept');
    checkHttp(json_decode(requestHttp('media_delete.php?id='.$permanentId.'&class=perm', 'POST')[1],true)['removed'] === ['perm'], 'retention_perm_cleanup');
    $badId = hash('sha256','different');
    checkHttp(requestHttp('media.php?id='.$badId.'&final=1', 'POST', 'bad')[0] === 422, 'hash_rejection');
    // 本物の PHP プロセス2つが同じ位置に同時に書く。追記できるのはちょうど1つだけ。
    $partId = hash('sha256','parallel-final'); $multi = curl_multi_init(); $handles=[];
    for ($i=0; $i<2; $i++) { $curl=handleHttp('media.php?id='.$partId.'&offset=0', 'POST', 'same'); $handles[]=$curl; curl_multi_add_handle($multi,$curl); }
    do { $result=curl_multi_exec($multi,$active); if ($active) curl_multi_select($multi,1); } while ($active && $result===CURLM_OK);
    $statuses=[]; foreach ($handles as $curl) { $statuses[]=curl_getinfo($curl,CURLINFO_HTTP_CODE); curl_multi_remove_handle($multi,$curl); } unset($curl, $handles, $multi);
    sort($statuses); checkHttp($statuses === [200,409], 'parallel_offset_atomicity');
    checkHttp(filesize($root.'/storage/parts/'.$partId.'.perm.part') === 4, 'parallel_bytes_not_doubled');
    $db = new PDO('sqlite:'.$root.'/storage/quota.sqlite');
    checkHttp((int)$db->query('SELECT SUM(bytes) FROM objects')->fetchColumn() === 4, 'reservation_matches_files');
    unset($db);
    // 別々のアップロードが、別プロセスから同じアカウントの容量を取り合う。
    $multi = curl_multi_init(); $handles=[];
    foreach (['a','b'] as $letter) { $bytes=str_repeat($letter,20); $curl=handleHttp('media.php?id='.hash('sha256',$bytes).'&final=1', 'POST', $bytes); $handles[]=$curl; curl_multi_add_handle($multi,$curl); }
    do { $result=curl_multi_exec($multi,$active); if ($active) curl_multi_select($multi,1); } while ($active && $result===CURLM_OK);
    $statuses=[]; foreach ($handles as $curl) { $statuses[]=curl_getinfo($curl,CURLINFO_HTTP_CODE); curl_multi_remove_handle($multi,$curl); } unset($curl, $handles, $multi);
    sort($statuses); checkHttp($statuses === [200,413], 'parallel_account_quota');
    $db = new PDO('sqlite:'.$root.'/storage/quota.sqlite');
    checkHttp((int)$db->query('SELECT SUM(bytes) FROM objects')->fetchColumn() === 24, 'concurrent_quota_not_exceeded'); unset($db);
    $bound = 'bound!'; $boundId = hash('sha256', $bound); $roomHeader = ['X-Rinowa-Conversation: synthetic-room'];
    checkHttp(requestHttp('media.php?id='.$boundId.'&final=1', 'POST', $bound, 'test-three', $roomHeader)[0] === 403, 'nonmember_upload_denied');
    checkHttp(requestHttp('media.php?id='.$boundId.'&final=1', 'POST', $bound, 'test-one', $roomHeader)[0] === 200, 'bound_upload');
    checkHttp(requestHttp('media_get.php?id='.$boundId, 'GET', '', 'test-two') === [200,$bound], 'member_download');
    checkHttp(requestHttp('media_get.php?id='.$boundId, 'GET', '', 'test-three')[0] === 403, 'nonmember_download_denied');
    file_put_contents($root.'/members.json', json_encode(['test-one']));
    checkHttp(requestHttp('media_get.php?id='.$boundId, 'GET', '', 'test-two')[0] === 403, 'former_member_download_denied');
    checkHttp(requestHttp('media_get.php?id='.$boundId) === [200,$bound], 'owner_download');
    // 古い参照を結び付けられるのは記録上の持ち主だけ。受け取った側にはできない。
    file_put_contents($root.'/members.json', json_encode(['test-one','test-two']));
    function bindingRequest(string $id, string $owner = 'test-one', string $room = 'synthetic-room'): array {
        return requestHttp('media_bind.php', 'POST', json_encode(['conversation'=>$room,'objects'=>[['id'=>$id,'class'=>'perm']]]), $owner, ['Content-Type: application/json']);
    }
    function bindingStatus(array $reply): string { checkHttp($reply[0] === 200, 'binding_endpoint_status'); return json_decode($reply[1],true)['results'][0]['status']; }
    $meta = $root.'/storage/objects/'.substr($boundId,0,2).'/'.substr($boundId,2,2).'/'.$boundId.'.perm.json';
    $record=json_decode((string)file_get_contents($meta),true); $record['conversation']=null; file_put_contents($meta,json_encode($record));
    checkHttp(bindingRequest($boundId, 'test-three')[0] === 403, 'migration_nonmember_denied');
    checkHttp(bindingStatus(bindingRequest($boundId, 'test-two')) === 'not_owner', 'recipient_cannot_claim');
    checkHttp(bindingStatus(bindingRequest($boundId)) === 'bound', 'legacy_owner_migrated');
    checkHttp(bindingStatus(bindingRequest($boundId)) === 'already_bound', 'migration_idempotent');
    checkHttp(bindingStatus(bindingRequest($boundId, 'test-one', 'other-room')) === 'conflict', 'cannot_rebind');
    checkHttp(requestHttp('media_get.php?id='.$boundId, 'HEAD', '', 'test-three')[0] === 403, 'migrated_object_protected');
    checkHttp(requestHttp('media.php?id='.$boundId.'&final=1', 'POST', '', 'test-two', $roomHeader)[0] === 403, 'duplicate_cannot_claim');
    checkHttp(requestHttp('media.php?id='.$boundId.'&final=1', 'POST', '', 'test-one', ['X-Rinowa-Conversation: other-room'])[0] === 409, 'duplicate_cannot_rebind');
    $record['conversation']=null; unset($record['uid']); file_put_contents($meta,json_encode($record));
    checkHttp(bindingStatus(bindingRequest($boundId)) === 'not_owner', 'unknown_owner_never_inferred');
    checkHttp(bindingStatus(bindingRequest(hash('sha256','missing-object'))) === 'missing', 'expired_missing_object_skipped');
    checkHttp(requestHttp('media_bind.php', 'POST', json_encode(['conversation'=>'synthetic-room','objects'=>[['id'=>$boundId,'class'=>'perm'],['id'=>'invalid','class'=>'perm']]]))[0] === 400, 'whole_request_validated');
    checkHttp(requestHttp('media_bind.php', 'POST', str_repeat('x',8193))[0] === 413, 'migration_body_limit');
    // 予約のあとでファイルを開けなかったときは、予約した容量を返す。
    file_put_contents($root.'/members.json', json_encode(['test-one','test-two','test-three']));
    $blockedId = hash('sha256', 'zz');
    mkdir($root.'/storage/parts/'.$blockedId.'.perm.part', 0700, true);
    checkHttp(requestHttp('media.php?id='.$blockedId.'&offset=0', 'POST', 'zz', 'test-three')[0] === 500, 'unopenable_part_fails');
    $db = new PDO('sqlite:'.$root.'/storage/quota.sqlite');
    checkHttp((int)$db->query("SELECT COALESCE(SUM(bytes),0) FROM objects WHERE id='".$blockedId.".perm'")->fetchColumn() === 0, 'unopenable_part_releases_reservation'); unset($db);
    echo "PASS legacy migration: owner-only, member-only, idempotent, no rebinding, unknown-owner refusal\n";
    echo "PASS conversation-bound upload/download, outsiders and former members denied\n";
    echo "PASS: HTTP chunk resume, ownership, hash, range, quota, deletion, concurrent offsets\n";
} finally {
    // 試験用サーバーのプロセス群を、PHP の子プロセスごと止める。
    $status=proc_get_status($server);
    if (function_exists('posix_kill') && $status['running']) {
        exec('pkill -TERM -P '.(int)$status['pid']);
    }
    proc_terminate($server); proc_close($server);
    removeFixture($root);
}
