<?php
declare(strict_types=1);

// CLI only. Never fetch message documents or print credentials.
if (PHP_SAPI !== 'cli') exit(1);
$directory = realpath($argv[1] ?? '');
if ($directory === false || !str_starts_with($directory . '/', '/home/rinowa/rinowa-checks/')) throw new RuntimeException('private_directory_required');
$apply = ($argv[2] ?? '') === '--apply';
$key = json_decode((string)file_get_contents('/home/rinowa/rinowa-secrets/service-account.json'), true, 512, JSON_THROW_ON_ERROR);
$project = $key['project_id'];
if (!preg_match('/^[a-z][a-z0-9-]+$/D', $project)) throw new RuntimeException('invalid_project');
$encode = static fn(array $value): string => rtrim(strtr(base64_encode(json_encode($value, JSON_THROW_ON_ERROR)), '+/', '-_'), '=');
$jwt = $encode(['alg' => 'RS256', 'typ' => 'JWT']) . '.' . $encode(['iss' => $key['client_email'], 'scope' => 'https://www.googleapis.com/auth/datastore', 'aud' => 'https://oauth2.googleapis.com/token', 'iat' => time(), 'exp' => time() + 3600]);
if (!openssl_sign($jwt, $signature, $key['private_key'], OPENSSL_ALGO_SHA256)) throw new RuntimeException('signing_failed');
$curl = curl_init('https://oauth2.googleapis.com/token');
curl_setopt_array($curl, [CURLOPT_RETURNTRANSFER => true, CURLOPT_POST => true, CURLOPT_POSTFIELDS => http_build_query(['grant_type' => 'urn:ietf:params:oauth:grant-type:jwt-bearer', 'assertion' => $jwt . '.' . rtrim(strtr(base64_encode($signature), '+/', '-_'), '=')]), CURLOPT_TIMEOUT => 20]);
$value = json_decode((string)curl_exec($curl), true); unset($curl, $key, $jwt, $signature);
$access = $value['access_token'] ?? null; unset($value);
if (!is_string($access)) throw new RuntimeException('service_authentication_failed');

function indexRequest(string $path, string $method = 'GET', ?array $body = null): array {
    global $access;
    $curl = curl_init('https://firestore.googleapis.com/v1/' . $path);
    curl_setopt_array($curl, [CURLOPT_RETURNTRANSFER => true, CURLOPT_CUSTOMREQUEST => $method, CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $access, 'Content-Type: application/json'], CURLOPT_TIMEOUT => 30]);
    if ($body !== null) curl_setopt($curl, CURLOPT_POSTFIELDS, json_encode($body, JSON_THROW_ON_ERROR));
    $raw = curl_exec($curl); $status = curl_getinfo($curl, CURLINFO_RESPONSE_CODE); unset($curl);
    if ($status < 200 || $status >= 300) {
        $error = json_decode((string)$raw, true);
        throw new RuntimeException('index_api_http_' . $status . ': ' . substr($error['error']['message'] ?? 'request_failed', 0, 300));
    }
    $result = json_decode((string)$raw, true, 512, JSON_THROW_ON_ERROR);
    if (isset($result['error'])) throw new RuntimeException('index_operation_failed');
    return $result;
}
function indexShape(array $index): array {
    return ['queryScope' => $index['queryScope'], 'fields' => array_values(array_filter($index['fields'], static fn(array $field): bool => $field['fieldPath'] !== '__name__'))];
}
$configuration = json_decode((string)file_get_contents($directory . '/firestore.indexes.json'), true, 512, JSON_THROW_ON_ERROR);
$base = 'projects/' . $project . '/databases/(default)/collectionGroups/';
$live = []; $fields = [];
foreach ($configuration['indexes'] as $desired) {
    $group = $desired['collectionGroup'];
    if (!preg_match('/^[A-Za-z][A-Za-z0-9_]*$/D', $group)) throw new RuntimeException('invalid_collection');
    if (!isset($live[$group])) {
        $live[$group] = []; $page = '';
        do {
            $reply = indexRequest($base . rawurlencode($group) . '/indexes' . ($page ? '?pageToken=' . rawurlencode($page) : ''));
            array_push($live[$group], ...($reply['indexes'] ?? []));
            $page = $reply['nextPageToken'] ?? '';
        } while ($page !== '');
    }
}
foreach ($configuration['fieldOverrides'] ?? [] as $field) {
    foreach (['collectionGroup', 'fieldPath'] as $part) if (!preg_match('/^[A-Za-z][A-Za-z0-9_]*$/D', $field[$part])) throw new RuntimeException('invalid_field');
    if (($field['indexes'] ?? null) !== []) throw new RuntimeException('only_explicit_field_exemptions_supported');
    $name = $base . $field['collectionGroup'] . '/fields/' . $field['fieldPath'];
    $fields[$name] = indexRequest($name);
}
$snapshot = json_encode(['indexes' => $live, 'fields' => $fields], JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR);
$backup = $directory . '/indexes-before.json';
if (!is_file($backup)) { if (file_put_contents($backup, $snapshot) === false) throw new RuntimeException('backup_failed'); chmod($backup, 0600); }
file_put_contents($directory . '/indexes-state.json', $snapshot); chmod($directory . '/indexes-state.json', 0600);
foreach ($configuration['indexes'] as $desired) {
    $group = $desired['collectionGroup']; $shape = indexShape($desired); $found = null;
    foreach ($live[$group] as $current) if (indexShape($current) === $shape) { $found = $current; break; }
    if ($found !== null) {
        echo $group . ': ' . ($found['state'] ?? 'UNKNOWN') . ' ' . json_encode($shape['fields']) . "\n";
        if (($found['state'] ?? '') === 'NEEDS_REPAIR') throw new RuntimeException('index_needs_repair');
    } else {
        echo $group . ': ' . ($apply ? 'CREATE ' : 'MISSING ') . json_encode($shape['fields']) . "\n";
        if ($apply) indexRequest($base . $group . '/indexes', 'POST', $shape);
    }
}
foreach ($fields as $name => $current) {
    $disabled = ($current['indexConfig']['indexes'] ?? []) === [] && !($current['indexConfig']['usesAncestorConfig'] ?? false);
    echo substr($name, strlen($base)) . ': ' . ($disabled ? 'EXEMPT' : ($apply ? 'EXEMPT_REQUESTED' : 'EXEMPT_NEEDED')) . "\n";
    if (!$disabled && $apply) indexRequest($name . '?updateMask=indexConfig', 'PATCH', ['name' => $name, 'indexConfig' => ['indexes' => []]]);
}
