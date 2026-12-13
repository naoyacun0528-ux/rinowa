<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once dirname(__DIR__).'/HttpBatch.php';
function batchCheck(bool $ok, string $label): void { if (!$ok) throw new RuntimeException($label); }
$root = sys_get_temp_dir().'/rinowa-batch-'.bin2hex(random_bytes(8)); mkdir($root, 0700);
$processes = []; $ports = [];
try {
    file_put_contents($root.'/state.json', json_encode(['active'=>0,'maximum'=>0]));
    file_put_contents($root.'/index.php', <<<'PHP'
<?php
if (isset($_GET['ready'])) { echo 'ready'; return; }
function counter(int $delta): void {
    $file = fopen(__DIR__.'/state.json','r+'); flock($file,LOCK_EX);
    $state = json_decode(stream_get_contents($file),true);
    $state['active'] += $delta; $state['maximum'] = max($state['maximum'],$state['active']);
    rewind($file); ftruncate($file,0); fwrite($file,json_encode($state)); fflush($file); flock($file,LOCK_UN); fclose($file);
}
counter(1); usleep(120000); counter(-1);
http_response_code(isset($_GET['fail']) ? 503 : 200);
echo json_encode(['item'=>$_GET['item']??null,'method'=>$_SERVER['REQUEST_METHOD'],'body'=>json_decode(file_get_contents('php://input'),true)]);
PHP);
    for ($n = 0; $n < 3; $n++) {
        $socket = stream_socket_server('tcp://127.0.0.1:0');
        $port = (int)substr(strrchr(stream_socket_get_name($socket,false),':'),1); fclose($socket);
        $ports[] = $port;
        $processes[] = proc_open([PHP_BINARY,'-S','127.0.0.1:'.$port,'-t',$root],
            [0=>['pipe','r'],1=>['file',$root.'/stdout-'.$n,'a'],2=>['file',$root.'/stderr-'.$n,'a']],$pipes);
        fclose($pipes[0]);
        $ready = false;
        for ($attempt = 0; $attempt < 50; $attempt++) {
            $handle = curl_init('http://127.0.0.1:'.$port.'/?ready=1');
            curl_setopt_array($handle,[CURLOPT_RETURNTRANSFER=>true,CURLOPT_TIMEOUT_MS=>200]);
            $ready = curl_exec($handle) === 'ready'; unset($handle);
            if ($ready) break; usleep(20000);
        }
        batchCheck($ready,'fixture_server_ready');
    }
    $requests = [];
    for ($n = 0; $n < 6; $n++) $requests['item-'.$n] = ['url'=>'http://127.0.0.1:'.$ports[$n%3].'/?item='.$n.($n===2?'&fail=1':''), 'method'=>'POST', 'body'=>['synthetic'=>$n]];
    $results = HttpBatch::send($requests, 2);
    batchCheck(array_keys($results) === array_keys($requests), 'ordered_keys');
    foreach ($results as $key => [$status,$body]) {
        $n = (int)substr($key,5); $value = json_decode($body,true);
        batchCheck($status === ($n===2 ? 503 : 200) && $value['item'] === (string)$n && $value['body']['synthetic'] === $n, 'independent_response_mapping');
    }
    $state = json_decode(file_get_contents($root.'/state.json'),true);
    batchCheck($state['active'] === 0 && $state['maximum'] === 2, 'bounded_real_parallelism');
    batchCheck(HttpBatch::send([]) === [], 'empty_batch');
    try { HttpBatch::send([],0); throw new RuntimeException('invalid_parallel_accepted'); }
    catch (InvalidArgumentException) { /* 意図した上限違反。 */ }
    echo "PASS HTTP batch: actual two-way parallelism, maximum concurrency, ordered mapping, POST JSON, per-request failure and cleanup\n";
} finally {
    foreach ($processes as $process) if (is_resource($process)) { proc_terminate($process); proc_close($process); }
    foreach (glob($root.'/*') ?: [] as $file) unlink($file); rmdir($root);
}
