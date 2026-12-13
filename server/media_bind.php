<?php
declare(strict_types=1);
require_once __DIR__ . '/media_common.php';
header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
requirePost('method_not_allowed');
$uid = mediaRequireUid();
if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 8192) fail(413, 'body_too_large');
$input = fopen('php://input', 'rb');
$raw = $input === false ? false : stream_get_contents($input, 8193);
if (is_resource($input)) fclose($input);
if ($raw === false || strlen($raw) > 8192) fail(413, 'body_too_large');
$body = json_decode($raw, true);
$conversation = $body['conversation'] ?? null;
$objects = $body['objects'] ?? null;
if (!is_string($conversation) || !preg_match('/^[A-Za-z0-9_-]{1,128}$/D', $conversation) || !is_array($objects) || !array_is_list($objects) || count($objects) < 1 || count($objects) > 50) fail(400, 'bad_binding');
// 何かを変える前に、要求全体を確かめる。中身は参照だけで、鍵や本文は含まない。
foreach ($objects as $object) if (!is_array($object) || !is_string($object['id'] ?? null) || !mediaValidId($object['id']) || !in_array($object['class'] ?? null, ['perm','orig'], true)) fail(400, 'bad_object');
if (!mediaConversationMember($conversation, $uid)) fail(403, 'not_a_member');
$results = [];
foreach ($objects as $object) {
    $lock = mediaObjectLock($object['id'], $object['class']);
    try { $status = mediaBindOwned($object['id'], $object['class'], $uid, $conversation); }
    finally { flock($lock, LOCK_UN); fclose($lock); }
    $results[] = ['id'=>$object['id'], 'class'=>$object['class'], 'status'=>$status];
}
echo json_encode(['results'=>$results], JSON_THROW_ON_ERROR);
