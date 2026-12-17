<?php
declare(strict_types=1);
// Run only through private SSH/CLI. Credentials and access tokens never leave the server.
if (PHP_SAPI !== 'cli') exit(1);
$directory = $argv[1] ?? '';
if (!is_dir($directory) || !str_starts_with(realpath($directory), '/home/rinowa/rinowa-checks/')) throw new RuntimeException('private_directory_required');
$key = json_decode((string)file_get_contents('/home/rinowa/rinowa-secrets/service-account.json'), true);
$encode = static fn(array $value): string => rtrim(strtr(base64_encode(json_encode($value)), '+/', '-_'), '=');
$jwt = $encode(['alg'=>'RS256','typ'=>'JWT']) . '.' . $encode(['iss'=>$key['client_email'],'scope'=>'https://www.googleapis.com/auth/cloud-platform','aud'=>'https://oauth2.googleapis.com/token','iat'=>time(),'exp'=>time()+3600]);
openssl_sign($jwt, $signature, $key['private_key'], OPENSSL_ALGO_SHA256);
$curl = curl_init('https://oauth2.googleapis.com/token');
curl_setopt_array($curl,[CURLOPT_RETURNTRANSFER=>true,CURLOPT_POST=>true,CURLOPT_POSTFIELDS=>http_build_query(['grant_type'=>'urn:ietf:params:oauth:grant-type:jwt-bearer','assertion'=>$jwt.'.'.rtrim(strtr(base64_encode($signature),'+/','-_'),'=')]),CURLOPT_TIMEOUT=>15]);
$value=json_decode((string)curl_exec($curl),true);unset($curl);
$access=$value['access_token']??null;if(!is_string($access))throw new RuntimeException('service_authentication_failed');
function ruleRequest(string $path,string $method='GET',?array $body=null):array{
 global $access;
 $curl=curl_init('https://firebaserules.googleapis.com/v1/'.$path);
 curl_setopt_array($curl,[CURLOPT_RETURNTRANSFER=>true,CURLOPT_CUSTOMREQUEST=>$method,CURLOPT_HTTPHEADER=>['Authorization: Bearer '.$access,'Content-Type: application/json'],CURLOPT_TIMEOUT=>20]);
 if($body!==null)curl_setopt($curl,CURLOPT_POSTFIELDS,json_encode($body));
 $raw=curl_exec($curl);$status=curl_getinfo($curl,CURLINFO_HTTP_CODE);unset($curl);
 if($status<200||$status>=300)throw new RuntimeException('rules_api_http_'.$status);
 return json_decode((string)$raw,true,512,JSON_THROW_ON_ERROR);
}
$name='projects/echo-cfe37/releases/cloud.firestore';
$release=ruleRequest($name);$ruleset=ruleRequest($release['rulesetName']);
$file=$ruleset['source']['files'][0]??null;if(!is_array($file))throw new RuntimeException('source_missing');
$hash=hash('sha256',$file['content']);
if(($argv[2]??'')!=='--deploy'){
 file_put_contents($directory.'/live-firestore.rules',$file['content']);chmod($directory.'/live-firestore.rules',0600);
 file_put_contents($directory.'/live-release.json',json_encode($release));chmod($directory.'/live-release.json',0600);
 echo 'live_source_sha256='.$hash."\n";exit;
}
if(!hash_equals($hash,$argv[3]??''))throw new RuntimeException('live_rules_changed');
$candidate=(string)file_get_contents($directory.'/firestore.rules');
$created=ruleRequest('projects/echo-cfe37/rulesets','POST',['source'=>['files'=>[['name'=>$file['name'],'content'=>$candidate]]]]);
if(ruleRequest($name)['rulesetName']!==$release['rulesetName'])throw new RuntimeException('release_changed');
ruleRequest($name,'PATCH',['release'=>['name'=>$name,'rulesetName'=>$created['name']],'updateMask'=>'rulesetName']);
if(ruleRequest($name)['rulesetName']!==$created['name'])throw new RuntimeException('deployment_verification_failed');
echo 'deployed_source_sha256='.hash('sha256',$candidate)."\n";
