<?php
/** CLI 専用。PHP 8.3 で毎時実行する。オブジェクトIDやアカウントの情報は出力しない。 */
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once __DIR__ . '/media_common.php';
mediaEnsureDirs(MEDIA_ROOT . '/locks/maintenance.lock');
$lock = fopen(MEDIA_ROOT . '/locks/maintenance.lock', 'c');
if ($lock === false) exit(1);
if (!flock($lock, LOCK_EX | LOCK_NB)) { fclose($lock); exit; }
try { $removed = mediaSweep(); echo json_encode(['removed' => $removed]) . "\n"; }
finally { flock($lock, LOCK_UN); fclose($lock); }
