<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli' || !str_starts_with(__DIR__, '/home/rinowa/rinowa-checks/')) exit(1);
$counts = ['files'=>0,'bound'=>0,'unbound_owner_known'=>0,'owner_unknown'=>0,'metadata_invalid'=>0];
foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator('/home/rinowa/rinowa-media/objects', FilesystemIterator::SKIP_DOTS)) as $file) {
    if (!$file->isFile() || !preg_match('/^[0-9a-f]{64}\.(perm|orig)$/D', $file->getFilename())) continue;
    $counts['files']++;
    $metadata = is_file($file->getPathname().'.json') ? json_decode((string)file_get_contents($file->getPathname().'.json'), true) : null;
    if (!is_array($metadata)) { $counts['metadata_invalid']++; continue; }
    if (is_string($metadata['conversation'] ?? null)) $counts['bound']++;
    elseif (is_string($metadata['uid'] ?? null) && $metadata['uid'] !== '') $counts['unbound_owner_known']++;
    else $counts['owner_unknown']++;
}
echo json_encode($counts, JSON_THROW_ON_ERROR), "\n";
