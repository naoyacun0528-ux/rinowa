<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require __DIR__ . '/DeployFiles.php';
$action = $argv[1] ?? '';
$stage = realpath($argv[2] ?? '') ?: throw new RuntimeException('stage_missing');
$config = json_decode((string) file_get_contents($stage . '/deploy.json'), true, 32, JSON_THROW_ON_ERROR);
$private = realpath($config['privateRoot']);
if ($private === false || !str_starts_with($stage . '/', $private . '/') || str_starts_with($private . '/', realpath($config['publicRoot']) . '/'))
    throw new RuntimeException('private_stage_required');
$lock = fopen($private . '/deploy.lock', 'c');
if ($lock === false || !chmod($private . '/deploy.lock', 0600) || !flock($lock, LOCK_EX)) throw new RuntimeException('deployment_busy');
try {
    $deploy = new DeployFiles($config['publicRoot']);
    switch ($action) {
        case 'prepare': $deploy->prepare($stage); break;
        case 'apply': $deploy->apply($stage); break;
        case 'rollback': $deploy->rollback($stage); break;
        case 'announced': file_put_contents($stage . '/announced', gmdate('c')); chmod($stage . '/announced', 0600); break;
        case 'prune':
            $obsolete = $deploy->obsolete($private, time());
            if (($argv[3] ?? '') === '--apply') $deploy->prune($obsolete);
            echo json_encode(['apply'=>($argv[3]??'')==='--apply','files'=>array_keys($obsolete)], JSON_THROW_ON_ERROR) . "\n";
            break;
        default: throw new RuntimeException('unknown_action');
    }
    echo 'PASS deployment ' . $action . "\n";
} finally { flock($lock, LOCK_UN); fclose($lock); }
