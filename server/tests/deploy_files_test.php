<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require dirname(__DIR__, 2) . '/tools/DeployFiles.php';
$root = sys_get_temp_dir() . '/rinowa-deploy-' . bin2hex(random_bytes(8));
mkdir($root, 0700);
function must(bool $ok, string $label): void { if (!$ok) throw new RuntimeException($label); }
function rejects(callable $run, string $label): void { try { $run(); } catch (Throwable) { return; } throw new RuntimeException($label); }
function eraseFixture(string $path): void {
    foreach (scandir($path) ?: [] as $name) { if ($name==='.'||$name==='..') continue; $child=$path.'/'.$name; if(is_dir($child)&&!is_link($child))eraseFixture($child);else unlink($child); }
    rmdir($path);
}
try {
    mkdir($root.'/public/rinowa/app',0755,true); mkdir($root.'/stage/content/rinowa/app',0700,true);
    file_put_contents($root.'/public/rinowa/app/index.html','previous');
    file_put_contents($root.'/stage/content/rinowa/app/index.html','next');
    $file=['path'=>'rinowa/app/index.html','sha256'=>hash('sha256','next'),'size'=>4,'immutable'=>false];
    file_put_contents($root.'/public/.htaccess','old-policy');
    file_put_contents($root.'/stage/content/.htaccess','new-policy');
    $policy=['path'=>'.htaccess','sha256'=>hash('sha256','new-policy'),'size'=>10,'immutable'=>false];
    $manifest=['version'=>'1.2.3','revision'=>str_repeat('a',20),'files'=>[$file,$policy]];
    file_put_contents($root.'/stage/manifest.json',json_encode($manifest));
    $deploy=new DeployFiles($root.'/public'); $deploy->prepare($root.'/stage');
    file_put_contents($root.'/public/rinowa/app/index.html','concurrent');
    rejects(fn()=>$deploy->apply($root.'/stage'),'concurrent_edit_stops_before_writes');
    must(file_get_contents($root.'/public/rinowa/app/index.html')==='concurrent','concurrent_preserved');
    file_put_contents($root.'/public/rinowa/app/index.html','previous');
    file_put_contents($root.'/stage/content/rinowa/app/index.html','bad');
    rejects(fn()=>$deploy->apply($root.'/stage'),'bad_hash_denied');
    file_put_contents($root.'/stage/content/rinowa/app/index.html','next');
    $deploy->apply($root.'/stage');
    must(file_get_contents($root.'/public/rinowa/app/index.html')==='next','installed');
    must(file_get_contents($root.'/public/.htaccess')==='new-policy','root_policy_installed');
    must(file_get_contents($root.'/stage/backup/rinowa/app/index.html')==='previous','private_backup');
    $deploy->rollback($root.'/stage');
    must(file_get_contents($root.'/public/rinowa/app/index.html')==='previous','rollback_restores');
    must(file_get_contents($root.'/public/.htaccess')==='old-policy','root_policy_rollback');
    foreach (['../private.php','rinowa/app/../../private.php','turn_secret.php','.env','.git/config'] as $unsafe) {
        $manifest['files'][0]['path']=$unsafe; file_put_contents($root.'/stage/manifest.json',json_encode($manifest));
        rejects(fn()=>$deploy->prepare($root.'/stage'),'outside_or_secret_denied');
    }
    $now=time(); $old='rinowa/app/assets/old-12345678.js'; $shared='rinowa/app/assets/shared-12345678.js';
    for($i=0;$i<5;$i++) {
        $generation=$root.'/generations/'.str_pad(dechex($i),20,'0',STR_PAD_LEFT);mkdir($generation,0700,true);
        $items=[['path'=>$shared,'sha256'=>hash('sha256','shared'),'immutable'=>true]];
        if($i===0)$items[]=['path'=>$old,'sha256'=>hash('sha256','old'),'immutable'=>true];
        file_put_contents($generation.'/manifest.json',json_encode(['files'=>$items]));file_put_contents($generation.'/announced','ok');touch($generation.'/announced',$now-40*86400+$i);
    }
    $candidates=$deploy->obsolete($root.'/generations',$now);
    must(array_keys($candidates)===[$old],'retain_shared_assets_and_latest_three');
    echo "PASS deployment hashes, concurrent edits, backup, rollback, confinement and generation retention\n";
} finally { eraseFixture($root); }
