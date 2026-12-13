<?php
declare(strict_types=1);

/** 送信内容の400エラーで、有効な端末登録まで削除しない。 */
function fcmRegistrationExpired(int $status, string $response): bool {
    if ($status !== 404) return false;
    $decoded = json_decode($response, true);
    $details = is_array($decoded) ? ($decoded['error']['details'] ?? []) : [];
    if (!is_array($details)) return false;
    foreach ($details as $detail) {
        if (is_array($detail) && ($detail['@type'] ?? '') === 'type.googleapis.com/google.firebase.fcm.v1.FcmError' &&
            ($detail['errorCode'] ?? '') === 'UNREGISTERED') return true;
    }
    return false;
}
