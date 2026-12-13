<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once __DIR__ . '/../push_auth.php';
require_once __DIR__ . '/../PushRecipients.php';
function expect(bool $condition, string $label): void { if (!$condition) throw new RuntimeException($label); }
$list = static fn (array $ids): array => ['arrayValue' => ['values' => array_map(static fn (string $id): array => ['stringValue' => $id], $ids)]];

// 招待した側だけが承認済み。招待された側には通知を送らない。
$pending = ['fields' => ['acceptedBy' => $list(['mallory'])]];
expect(pushRecipients($pending, ['mallory', 'victim'], 'mallory') === [], 'unaccepted_invitation_is_silent');

// 両方が承認したら送る。自分には送らない。
$accepted = ['fields' => ['acceptedBy' => $list(['alice', 'bob'])]];
expect(pushRecipients($accepted, ['alice', 'bob'], 'alice') === ['bob'], 'accepted_member_is_notified');

// グループ: 承認した人だけ。
$group = ['fields' => ['acceptedBy' => $list(['a', 'b'])]];
expect(pushRecipients($group, ['a', 'b', 'c'], 'a') === ['b'], 'group_notifies_only_accepted');

// acceptedBy の項目が無い古い会話は、全員が承認済み。
expect(pushRecipients(['fields' => []], ['alice', 'bob'], 'alice') === ['bob'], 'legacy_conversation_counts_as_accepted');

// 項目はあるが空: 誰も承認していない。
expect(pushRecipients(['fields' => ['acceptedBy' => ['arrayValue' => []]]], ['alice', 'bob'], 'alice') === [], 'empty_accepted_list_is_silent');
echo "PASS push: only accepted members are notified\n";
