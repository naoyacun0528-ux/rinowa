<?php
declare(strict_types=1);

/**
 * 通知を送ってよい相手を決める。
 *
 * 招待は誰でも作れて、相手を承認済みにはできない。ここで承認の有無を見ないと、会話を作って
 * 相手の uid を入れるだけで、相手の端末に好きな表示名・題名の通知を出し続けられる
 * （本文も、鍵が渡れば通知に出る）。承認していない相手には送らない。招待は一覧に出るので、
 * 通知が無くても気づける。
 *
 * acceptedBy の項目が無い古い会話は、全員が最初から承認済み（クライアントと同じ扱い）。
 *
 * @param array $conversation Firestore の REST 形式の会話文書
 * @param list<string> $memberIds
 * @return list<string>
 */
function pushRecipients(array $conversation, array $memberIds, string $senderUid): array
{
    $accepted = isset($conversation['fields']['acceptedBy'])
        ? fieldStringArray($conversation, 'acceptedBy')
        : $memberIds;
    return array_values(array_filter(
        $memberIds,
        static fn (string $id): bool => $id !== $senderUid && in_array($id, $accepted, true),
    ));
}
