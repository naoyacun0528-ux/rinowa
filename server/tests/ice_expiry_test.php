<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
// 作り物の認証情報だけを使う。本番の TURN 設定やキャッシュは読まない。
$root = sys_get_temp_dir().'/rinowa-ice-'.bin2hex(random_bytes(8)); mkdir($root,0700);
function iceCheck(bool $ok, string $label): void { if (!$ok) throw new RuntimeException($label); }
try {
    $code = str_replace(
        ["'/home/rinowa/rinowa-secrets/.turn_cloudflare'", "'/home/rinowa/rinowa-secrets'"],
        [var_export($root.'/cache',true), var_export($root.'/secrets',true)],
        (string)file_get_contents(dirname(__DIR__).'/ice.php')
    );
    file_put_contents($root.'/ice.php',$code);
    copy(dirname(__DIR__).'/TurnCredentialCache.php', $root.'/TurnCredentialCache.php');
    copy(dirname(__DIR__).'/RequestHeaders.php', $root.'/RequestHeaders.php');
    require_once dirname(__DIR__).'/TurnCredentialCache.php';
    $fingerprint = TurnCredentialCache::configuration(['keyId'=>'fixture','apiToken'=>'fixture','ttl'=>3600])[3];
    file_put_contents($root.'/api_guard.php', '<?php function apiRate($a){} function apiAuthorized($a,$b){}');
    file_put_contents($root.'/push_auth.php', <<<'PHP'
<?php
function verifyIdToken($token){return 'synthetic';}
function verifyIdTokenRecent($token){return verifyIdToken($token);}
function httpPostJson($url,$body,$headers){return [200,json_encode(['iceServers'=>['urls'=>['turn:synthetic.invalid'],'username'=>'fixture-new','credential'=>'fixture-new']])];}
PHP);
    file_put_contents($root.'/turn_cloudflare.php', "<?php return ['keyId'=>'fixture','apiToken'=>'fixture','ttl'=>3600];");
    $servers=[['urls'=>['turn:synthetic.invalid'],'username'=>'fixture-cached','credential'=>'fixture-cached']];
    $expiry=time()+450;
    file_put_contents($root.'/cache',json_encode(['config'=>$fingerprint,'expires_at'=>$expiry,'servers'=>$servers]));
    $run = static function() use($root): array {
        $process=proc_open([PHP_BINARY,'-r','$_SERVER["REQUEST_METHOD"]="POST";$_SERVER["HTTP_AUTHORIZATION"]="Bearer fixture";require $argv[1];',$root.'/ice.php'],[0=>['pipe','r'],1=>['pipe','w'],2=>['pipe','w']],$pipes);
        fclose($pipes[0]);$response=stream_get_contents($pipes[1]);fclose($pipes[1]);$error=stream_get_contents($pipes[2]);fclose($pipes[2]);
        iceCheck(proc_close($process)===0 && $error==='', 'fixture_endpoint');return json_decode($response,true,512,JSON_THROW_ON_ERROR);
    };
    $cached=$run();iceCheck($cached['expiresAt']===$expiry && $cached['expiresIn']<=450 && $cached['expiresIn']>=445,'cached_grant_not_extended');
    iceCheck($cached['iceServers'][2]['username']==='fixture-cached','cached_credentials_reused');
    file_put_contents($root.'/cache',json_encode(['config'=>$fingerprint,'expires_at'=>time()+299,'servers'=>$servers]));
    $fresh=$run();iceCheck($fresh['expiresIn']>=3595 && $fresh['expiresIn']<=3600 && $fresh['iceServers'][2]['username']==='fixture-new','near_expiry_renewed');
    $again=$run();iceCheck($again['expiresAt']===$fresh['expiresAt'],'cache_preserves_renewed_deadline');
    unlink($root.'/turn_cloudflare.php');$stun=$run();iceCheck(count($stun['iceServers'])===2 && $stun['expiresIn']<=1800,'stun_fallback');
    echo "PASS ICE expiry: cached actual deadline, remaining seconds, early credential renewal, stable cache expiry and STUN fallback\n";
} finally { foreach(glob($root.'/*')?:[] as $file) unlink($file); rmdir($root); }
