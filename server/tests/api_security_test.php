<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
// 手元で CLI から使う試験用の部品。本物の認証情報・アカウント・メッセージ・通知は使わない。
$root = sys_get_temp_dir() . '/rinowa-api-' . bin2hex(random_bytes(8));
mkdir($root, 0700);
$source = dirname(__DIR__);
function must(bool $condition, string $label): void { if (!$condition) throw new RuntimeException($label); }
function removeTest(string $path): void { foreach (scandir($path) ?: [] as $name) { if ($name === '.' || $name === '..') continue; $child = $path . '/' . $name; if (is_dir($child)) removeTest($child); else unlink($child); } rmdir($path); }
try {
    $key = openssl_pkey_new(['private_key_bits' => 2048, 'private_key_type' => OPENSSL_KEYTYPE_RSA]);
    must($key !== false, 'rsa_fixture');
    $certificate = openssl_pkey_get_details($key)['key'];
    file_put_contents($root . '/certs.json', json_encode(['synthetic' => $certificate]));
    file_put_contents($root . '/remote.json', json_encode(['synthetic' => $certificate]));
    $auth = str_replace("'/home/rinowa/rinowa-secrets/.google_certs'", var_export($root . '/certs.json', true), file_get_contents($source . '/push_auth.php'));
    // Google への通信だけ、手元のファイルを読む形に差し替える。行った回数も数える。
    $auth = str_replace('httpGet(GOOGLE_CERTS)', '(file_put_contents(__DIR__."/fetches", "x", FILE_APPEND) ? file_get_contents(__DIR__."/remote.json") : null)', $auth);
    // 切り替えの途中でも、試験は断るほうの設定で行う。端末の印の目印は、試験用の場所を見る。
    $auth = preg_replace('/const DEVICE_PROOF_REQUIRED = \w+;/', 'const DEVICE_PROOF_REQUIRED = true;', $auth, 1, $required);
    must($required === 1, 'device_proof_switch');
    $auth = str_replace("'/home/rinowa/rinowa-secrets/trusted-locks'", var_export($root . '/marks', true), $auth);
    mkdir($root . '/marks'); copy($source . '/DeviceSession.php', $root . '/DeviceSession.php');
    file_put_contents($root . '/auth.php', $auth);
    copy($source . '/AccountTokenStatus.php', $root . '/AccountTokenStatus.php');
    file_put_contents($root . '/account_service.php', '<?php function accountUser(string $uid):array { return ["localId"=>$uid==="deleted"?"":$uid,"disabled"=>$uid==="disabled","validSince"=>$uid==="revoked"?(string)(time()-10):"0"]; }');
    file_put_contents($root . '/verify.php', '<?php require __DIR__."/auth.php"; register_shutdown_function(function(){echo "\\nstatus=".(http_response_code()?:200);}); echo verifyIdToken($argv[1], ($argv[2]??"")==="allow", ($argv[2]??"")!=="");');
    // 名前だけの「確認していない端末も使う窓口」。端末の印を求める窓口は、$device で試す。
    $base = ['aud'=>'echo-cfe37', 'iss'=>'https://securetoken.google.com/echo-cfe37', 'iat'=>time(), 'exp'=>time()+3600, 'auth_time'=>time(), 'sub'=>'synthetic-owner', 'firebase'=>['sign_in_provider'=>'google.com']];
    $encode = static fn(array $value): string => rtrim(strtr(base64_encode(json_encode($value)), '+/', '-_'), '=');
    $verify = function (array $claims, string $algorithm = 'RS256', bool $allow = false, bool $tamper = false, string $kid = 'synthetic', string $gate = 'any') use ($key, $encode, $root): string {
        $input = $encode(['alg'=>$algorithm, 'kid'=>$kid]) . '.' . $encode($claims);
        openssl_sign($input, $signature, $key, OPENSSL_ALGO_SHA256);
        if ($tamper) $signature[0] = chr(ord($signature[0]) ^ 1);
        $token = $input . '.' . rtrim(strtr(base64_encode($signature), '+/', '-_'), '=');
        $process = proc_open([PHP_BINARY, $root . '/verify.php', $token, $allow ? 'allow' : $gate], [0=>['pipe','r'],1=>['pipe','w'],2=>['pipe','w']], $pipes);
        fclose($pipes[0]); $output = stream_get_contents($pipes[1]); fclose($pipes[1]); fclose($pipes[2]); proc_close($process); return $output;
    };
    must(str_contains($verify($base), 'synthetic-owner') && str_contains($verify($base), 'status=200'), 'valid_token');
    foreach ([['aud'=>'other'], ['iss'=>'https://other.invalid'], ['exp'=>time()-1], ['iat'=>time()+120], ['auth_time'=>time()+120], ['sub'=>['synthetic']], ['exp'=>'future']] as $change) must(str_contains($verify(array_replace($base, $change)), 'status=401'), 'invalid_claim');
    must(str_contains($verify($base, 'HS256'), 'status=401'), 'wrong_algorithm');
    must(str_contains($verify($base, 'RS256', false, true), 'status=401'), 'bad_signature');
    foreach (['revoked', 'disabled', 'deleted'] as $subject) {
        must(str_contains($verify(array_replace($base, ['sub'=>$subject,'auth_time'=>time()-20])), 'status=401'), 'inactive_account_denied');
    }
    $unverified = array_replace($base, ['firebase'=>['sign_in_provider'=>'password'], 'email_verified'=>false]);
    must(str_contains($verify($unverified), 'status=403'), 'unverified_denied');
    must(str_contains($verify($unverified, 'RS256', true), 'status=200'), 'verification_mail_still_possible');
    echo "PASS real token signature, issuer/audience/time/subject/algorithm and verification gates\n";

    // 端末の印。パスワードや Google で直接ログインした証明では、普通の窓口を通れない。
    $device = array_replace($base, ['firebase'=>['sign_in_provider'=>'custom'], 'device'=>'DEV1']);
    $gated = fn(array $claims): string => $verify($claims, 'RS256', false, false, 'synthetic', '');
    must(str_contains($gated($base), 'device_required') && str_contains($gated($base), 'status=403'), 'plain_sign_in_denied');
    must(str_contains($gated(array_replace($base, ['device'=>'DEV1'])), 'status=403'), 'claim_without_custom_provider_denied');
    must(str_contains($gated($device), 'synthetic-owner') && str_contains($gated($device), 'status=200'), 'verified_device_accepted');
    foreach ([[], ['device'=>''], ['device'=>5]] as $odd) {
        $claims = $odd + $device; if ($odd === []) unset($claims['device']);
        must(str_contains($gated($claims), 'status=403'), 'custom_without_device_denied');
    }
    require_once $source . '/DeviceSession.php';
    touch(DeviceSession::revokedMark($root . '/marks', 'synthetic-owner', 'DEV1'));
    must(str_contains($gated($device), 'device_required'), 'revoked_device_denied');
    must(str_contains($gated(['device'=>'DEV2'] + $device), 'status=200'), 'other_device_unaffected');
    echo "PASS device proof: plain sign-in, forged claim and revoked device are refused\n";

    // 発行する証明の形。
    function base64UrlEncode(string $input): string { return rtrim(strtr(base64_encode($input), '+/', '-_'), '='); }
    openssl_pkey_export($key, $pem, null, getenv('OPENSSL_CONF') ? ['config'=>getenv('OPENSSL_CONF')] : null);
    $minted = explode('.', DeviceSession::token('u1', 'DEV1', ['client_email'=>'svc@example.invalid', 'private_key'=>$pem], 1000));
    $open = static fn(string $part): string => base64_decode(strtr($part, '-_', '+/'));
    $body = json_decode($open($minted[1]), true);
    must($body['uid'] === 'u1' && $body['claims'] === ['device'=>'DEV1'] && $body['iss'] === 'svc@example.invalid' && $body['sub'] === $body['iss'] && $body['exp'] === 1300, 'minted_claims');
    must(openssl_verify($minted[0] . '.' . $minted[1], $open($minted[2]), $certificate, OPENSSL_ALGO_SHA256) === 1, 'minted_signature');
    echo "PASS the session token carries only the account and the device\n";

    // 鍵の入れ替え。覚えている証明書に無い鍵IDでも、Google 側にあれば1回の取り直しで通る。
    $fetches = static fn(): int => is_file($root . '/fetches') ? strlen((string) file_get_contents($root . '/fetches')) : 0;
    must($fetches() === 0, 'known_key_needs_no_fetch');
    file_put_contents($root . '/remote.json', json_encode(['synthetic' => $certificate, 'rotated' => $certificate]));
    must(str_contains($verify($base, 'RS256', false, false, 'rotated'), 'status=200') && $fetches() === 1, 'rotated_key_accepted');
    must(str_contains($verify($base, 'RS256', false, false, 'rotated'), 'status=200') && $fetches() === 1, 'rotated_key_is_cached');
    must(str_contains($verify($base, 'RS256', false, false, 'invented'), 'status=401') && $fetches() === 1, 'unknown_key_is_rate_limited');
    file_put_contents($root . '/certs.json.retry', (string) (time() - 61));
    must(str_contains($verify($base, 'RS256', false, false, 'invented'), 'status=401') && $fetches() === 2, 'unknown_key_refetches_after_a_minute');
    file_put_contents($root . '/certs.json.retry', (string) (time() - 61));
    file_put_contents($root . '/remote.json', 'not json');
    must(str_contains($verify($base, 'RS256', false, false, 'invented'), 'status=401'), 'broken_response_denied');
    must(str_contains($verify($base), 'status=200'), 'broken_response_keeps_cached_keys');
    echo "PASS signing key rotation: one rate-limited refetch, broken responses do not replace the cache\n";

    foreach (['push.php', 'PushRecipients.php', 'RequestHeaders.php', 'FcmRegistration.php', 'api_guard.php', 'media_guard.php', 'MediaQuota.php', 'RequestIdentity.php'] as $file) {
        $text = file_get_contents($source . '/' . $file);
        if ($file === 'api_guard.php') $text = str_replace('/home/rinowa/rinowa-secrets/api-', $root . '/api-', $text);
        file_put_contents($root . '/' . $file, $text);
    }
    // 差し替えるのは情報の取得と配送だけ。権限の確認は本物の窓口がそのまま行う。
    file_put_contents($root . '/push_auth.php', <<<'PHP'
<?php
const FCM_ENDPOINT='https://unused.invalid'; const MAX_BODY_CHARS=200;
function fail(int $status,string $code):never{http_response_code($status);echo json_encode(['error'=>$code]);exit;}
function verifyIdToken(string $token):string{if(!in_array($token,['member','outsider','recipient'],true))fail(401,'bad_token');return $token;}
function verifyIdTokenClaims(string $token):array{if(!in_array($token,['member','outsider','recipient','revoked'],true))fail(401,'bad_token');return ['uid'=>$token,'authTime'=>time()];}
function requireDevice(array $claims):void{}
function accountStatusCache(){return null;}
function firestoreGetManyForAccount(array $claims,array $paths,string $token,$cache=null):array{if($claims['uid']==='revoked')fail(401,'session_revoked');$rows=[];foreach($paths as $path)$rows[$path]=firestoreGet($path,$token);return $rows;}
function serviceAccessToken():string{return 'synthetic';}
function firestoreGet(string $path,string $token):?array{
 if($path==='conversations/room')return ['fields'=>['memberIds'=>['arrayValue'=>['values'=>[['stringValue'=>'member'],['stringValue'=>'recipient']]]]]];
 if($path==='conversations/pending')return ['fields'=>['memberIds'=>['arrayValue'=>['values'=>[['stringValue'=>'member'],['stringValue'=>'recipient']]]],'acceptedBy'=>['arrayValue'=>['values'=>[['stringValue'=>'member']]]]]];
 if($path==='suspended/recipient' && is_file(__DIR__.'/suspended.flag'))return ['fields'=>[]];
 if($path==='conversations/room/calls/call')return ['fields'=>['callerId'=>['stringValue'=>'member'],'state'=>['stringValue'=>'ringing']]];
 if($path==='users/recipient/devices')return ['documents'=>[['fields'=>['fcmToken'=>['stringValue'=>'synthetic-device']]]]];
 if(str_starts_with($path,'users/'))return ['fields'=>['displayName'=>['stringValue'=>'Synthetic']]];
 return null;
}
function firestoreGetMany(array $paths,string $token):array{$rows=[];foreach($paths as $path)$rows[$path]=firestoreGet($path,$token);return $rows;}
function httpPostJsonMany(string $url,array $payloads,array $headers):array{return array_map(fn($payload)=>httpPostJson($url,$payload,$headers),$payloads);}
function fieldString(array $doc,string $name):?string{return $doc['fields'][$name]['stringValue']??null;}
function fieldStringArray(array $doc,string $name):array{return array_column($doc['fields'][$name]['arrayValue']['values']??[],'stringValue');}
function httpPostJson(string $url,array $payload,array $headers):array{file_put_contents(__DIR__.'/delivery.json',json_encode($payload));return [200,'{}'];}
PHP);
    $socket=stream_socket_server('tcp://127.0.0.1:0');$port=(int)substr(strrchr(stream_socket_get_name($socket,false),':'),1);fclose($socket);
    $server=proc_open([PHP_BINARY,'-S','127.0.0.1:'.$port,'-t',$root],[0=>['pipe','r'],1=>['file',$root.'/stdout','a'],2=>['file',$root.'/stderr','a']],$pipes);fclose($pipes[0]);
    $request=function(string $owner,array $body)use($port):int{$curl=curl_init('http://127.0.0.1:'.$port.'/push.php');curl_setopt_array($curl,[CURLOPT_RETURNTRANSFER=>true,CURLOPT_POST=>true,CURLOPT_POSTFIELDS=>json_encode($body),CURLOPT_HTTPHEADER=>['Authorization: Bearer '.$owner,'Content-Type: application/json'],CURLOPT_TIMEOUT=>5]);curl_exec($curl);$status=curl_getinfo($curl,CURLINFO_HTTP_CODE);unset($curl);return $status;};
    try {
        for($i=0;$i<40;$i++){usleep(50000);if($request('invalid',['conversationId'=>'room'])===401)break;}
        must($request('revoked',['conversationId'=>'room'])===401,'revoked_sender_push');
        must($request('outsider',['conversationId'=>'room'])===403,'nonmember_push');
        must($request('member',['conversationId'=>'room/../other'])===400,'path_injection');
        must($request('recipient',['conversationId'=>'room','type'=>'call','callId'=>'call'])===403,'callee_cannot_impersonate_caller');
        must($request('member',['conversationId'=>'room','type'=>'call','callId'=>'missing'])===403,'missing_call');
        must($request('member',['conversationId'=>'room'])===200,'member_push');
        // 承認していない相手には通知を送らない（招待で相手の端末を鳴らせてはいけない）。
        @unlink($root.'/delivery.json');
        must($request('member',['conversationId'=>'pending'])===200,'pending_push_accepted_by_endpoint');
        must(!is_file($root.'/delivery.json'),'unaccepted_recipient_is_not_notified');
        must($request('member',['conversationId'=>'room'])===200,'member_push_again');
        $message=json_decode(file_get_contents($root.'/delivery.json'),true)['message'];
        must($message['token']==='synthetic-device' && !isset($message['webpush']),'message_delivery_has_no_call_expiry');
        must($request('member',['conversationId'=>'room','type'=>'call','callId'=>'call'])===200,'ringing_caller');
        $call=json_decode(file_get_contents($root.'/delivery.json'),true)['message'];
        must($call['data']['callId']==='call' && $call['webpush']['headers']===['Urgency'=>'high','TTL'=>'30'],'web_call_priority_and_expiry');
        must($call['android']===['priority'=>'high','ttl'=>'30s'],'android_call_priority_and_expiry');
        // 運営が止めたアカウントの端末は鳴らさず、解除すればまた届く。
        @unlink($root.'/delivery.json');
        touch($root.'/suspended.flag');
        must($request('member',['conversationId'=>'room'])===200,'suspended_push_accepted_by_endpoint');
        must(!is_file($root.'/delivery.json'),'suspended_recipient_is_not_notified');
        unlink($root.'/suspended.flag');
        must($request('member',['conversationId'=>'room'])===200,'restored_push');
        must(is_file($root.'/delivery.json'),'restored_recipient_is_notified');
        $last=0;for($i=0;$i<125;$i++)$last=$request('member',['conversationId'=>'room']);
        must($last===429,'uid_request_limit');
        echo "PASS endpoint membership, path validation, caller authority, valid delivery and rate limit\n";
    } finally { proc_terminate($server); proc_close($server); }
} finally { removeTest($root); }
