<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once __DIR__ . '/../FcmRegistration.php';
function expect(bool $condition): void { if (!$condition) throw new RuntimeException('FCM registration policy'); }
$unregistered = json_encode(['error' => ['details' => [['@type' => 'type.googleapis.com/google.firebase.fcm.v1.FcmError', 'errorCode' => 'UNREGISTERED']]]]);
expect(fcmRegistrationExpired(404, $unregistered));
expect(!fcmRegistrationExpired(400, $unregistered));
foreach (['{}', 'bad', '{"error":{"details":null}}', '{"error":{"details":"UNREGISTERED"}}', '{"error":{"details":[null,1]}}'] as $response) {
    expect(!fcmRegistrationExpired(404, $response));
}
echo "PASS FCM: only a confirmed unregistered token is removed\n";
