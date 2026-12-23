<?php
declare(strict_types=1);

require_once __DIR__ . '/TrustedDevices.php';

/**
 * 管理者ページからの、アカウントの停止・解除・削除。
 *
 * 停止は2つで1組。Authentication の無効化（ログインとトークンの更新を止める）と、
 * Firestore の suspended/{uid}（発行済みのトークンを Rules で止める）。データには触れないので、解除すれば元に戻る。
 *
 * 削除は停止中のアカウントにしかできない。終わったあとも suspended/{uid} は墓標として残す。
 * 消したアカウントのトークンもしばらく有効で、墓標が無いと開いたままの端末がデータを書き戻せる。
 *
 * メッセージの文書は読まないし、消さない。相手の手元の履歴は、本人が退会したときと同じく残る。
 *
 * 通信は2つとも外から渡す。試験では本物の Firebase なしで動かせる。
 *   $firestore(string $method, string $url, ?array $json): array{int, array}
 *   $auth(string $method, string $action, array $input): array{int, array}
 */
final class AdminAccounts
{
    /**
     * @param callable(string, string, ?array): array{0:int, 1:array} $firestore
     * @param callable(string, string, array): array{0:int, 1:array} $auth
     * @param callable(string): void $forgetLocal このサーバーに置いた、その人の記録を消す
     */
    public function __construct(
        private $firestore,
        private $auth,
        private string $base,
        private $forgetLocal,
    ) {}

    /** @return list<array{uid:string, email:string, name:string, createdAt:int, lastSeenAt:int, disabled:bool}> */
    public function list(): array
    {
        $rows = [];
        $page = '';
        for ($i = 0; $i < 40; $i++) {
            $input = ['maxResults' => 500] + ($page !== '' ? ['nextPageToken' => $page] : []);
            [$status, $reply] = ($this->auth)('GET', 'batchGet', $input);
            if ($status !== 200) throw new RuntimeException('accounts_unavailable');
            foreach ($reply['users'] ?? [] as $user) $rows[] = self::describe($user);
            $page = (string) ($reply['nextPageToken'] ?? '');
            if ($page === '' || empty($reply['users'])) break;
        }
        usort($rows, static fn(array $a, array $b): int => $b['createdAt'] <=> $a['createdAt']);
        return $rows;
    }

    public static function describe(array $user): array
    {
        $refreshed = isset($user['lastRefreshAt']) ? (int) strtotime((string) $user['lastRefreshAt']) : 0;
        $signedIn = intdiv((int) ($user['lastLoginAt'] ?? 0), 1000);
        $email = (string) ($user['email'] ?? '');
        foreach ($user['providerUserInfo'] ?? [] as $provider) {
            if ($email === '') $email = (string) ($provider['email'] ?? '');
        }
        return [
            'uid' => (string) ($user['localId'] ?? ''),
            'email' => $email,
            'name' => (string) ($user['displayName'] ?? ''),
            'createdAt' => intdiv((int) ($user['createdAt'] ?? 0), 1000),
            'lastSeenAt' => max($refreshed, $signedIn),
            'disabled' => ($user['disabled'] ?? false) === true,
        ];
    }

    public function suspend(string $uid, int $now): void
    {
        $this->find($uid) ?? throw new DomainException('no_account');
        // Rules が先。ここまで通れば、あとで失敗しても読み書きは止まっている。
        [$status] = ($this->firestore)('PATCH', $this->marker($uid), ['fields' => [
            'at' => ['timestampValue' => gmdate('Y-m-d\TH:i:s\Z', $now)],
        ]]);
        if ($status !== 200) throw new RuntimeException('suspend_failed');
        $this->setDisabled($uid, true);
    }

    public function restore(string $uid): void
    {
        $this->find($uid) ?? throw new DomainException('no_account');
        $this->setDisabled($uid, false);
        [$status] = ($this->firestore)('DELETE', $this->marker($uid), null);
        if ($status !== 200 && $status !== 404) throw new RuntimeException('restore_failed');
    }

    /**
     * 完全に消す。$confirm は、画面で打ち込まれたメールアドレス（無いアカウントでは uid）。
     * 途中で失敗しても、もう一度呼べば続きから終わる。ログイン情報は最後に消す。
     */
    public function delete(string $uid, string $confirm, int $now): void
    {
        $account = $this->find($uid) ?? throw new DomainException('no_account');
        if (!$account['disabled']) throw new DomainException('not_suspended');
        [$status] = ($this->firestore)('GET', $this->marker($uid), null);
        if ($status === 404) throw new DomainException('not_suspended');
        if ($status !== 200) throw new RuntimeException('delete_failed');
        $expected = $account['email'] !== '' ? $account['email'] : $uid;
        if (!hash_equals(mb_strtolower($expected), mb_strtolower(trim($confirm)))) throw new DomainException('confirm_mismatch');

        $this->leaveConversations($uid);
        $this->deleteOwned('inviteCodes', 'uid', $uid);
        $this->deleteOwned('stickers', 'ownerId', $uid);
        (new TrustedDevices($this->firestore, $this->base))->eraseAllDevices($uid);
        $root = $this->base . '/users/' . rawurlencode($uid);
        foreach (['settings', 'stickerLibrary', 'toDevice', 'public'] as $collection) $this->emptyCollection($root . '/' . $collection);
        [$status] = ($this->firestore)('DELETE', $root, null);
        if ($status !== 200 && $status !== 404) throw new RuntimeException('delete_failed');
        ($this->forgetLocal)($uid);

        [$status] = ($this->firestore)('PATCH', $this->marker($uid), ['fields' => [
            'at' => ['timestampValue' => gmdate('Y-m-d\TH:i:s\Z', $now)],
            'deleted' => ['booleanValue' => true],
        ]]);
        if ($status !== 200) throw new RuntimeException('delete_failed');
        [$status] = ($this->auth)('POST', 'delete', ['localId' => $uid]);
        if ($status !== 200) throw new RuntimeException('delete_failed');
    }

    private function leaveConversations(string $uid): void
    {
        $rows = $this->query([
            'from' => [['collectionId' => 'conversations']],
            'select' => ['fields' => [['fieldPath' => 'acceptedBy']]],
            'where' => ['fieldFilter' => [
                'field' => ['fieldPath' => 'memberIds'], 'op' => 'ARRAY_CONTAINS', 'value' => ['stringValue' => $uid],
            ]],
        ]);
        $remove = ['values' => [['stringValue' => $uid]]];
        $writes = [];
        foreach ($rows as $document) {
            $transforms = [
                ['fieldPath' => 'memberIds', 'removeAllFromArray' => $remove],
                ['fieldPath' => 'updatedAt', 'setToServerValue' => 'REQUEST_TIME'],
            ];
            // acceptedBy が無い古い会話に空の配列を作ると「誰も承認していない」になってしまう。
            if (isset($document['fields']['acceptedBy'])) $transforms[] = ['fieldPath' => 'acceptedBy', 'removeAllFromArray' => $remove];
            $writes[] = ['transform' => ['document' => $document['name'], 'fieldTransforms' => $transforms]];
        }
        foreach (array_chunk($writes, 200) as $chunk) $this->commit($chunk);
    }

    /** 一番上のコレクションのうち、持ち主がこの人のもの。 */
    private function deleteOwned(string $collection, string $owner, string $uid): void
    {
        $rows = $this->query([
            'from' => [['collectionId' => $collection]],
            'select' => ['fields' => [['fieldPath' => '__name__']]],
            'where' => ['fieldFilter' => [
                'field' => ['fieldPath' => $owner], 'op' => 'EQUAL', 'value' => ['stringValue' => $uid],
            ]],
        ]);
        $writes = array_map(static fn(array $document): array => ['delete' => $document['name']], $rows);
        foreach (array_chunk($writes, 200) as $chunk) $this->commit($chunk);
    }

    private function emptyCollection(string $url): void
    {
        for ($page = 0; $page < 100; $page++) {
            [$status, $reply] = ($this->firestore)('GET', $url . '?pageSize=300&mask.fieldPaths=__name__', null);
            if ($status === 404) return;
            if ($status !== 200) throw new RuntimeException('delete_failed');
            $writes = array_map(static fn(array $row): array => ['delete' => $row['name']], $reply['documents'] ?? []);
            if ($writes === []) return;
            $this->commit($writes);
        }
        throw new RuntimeException('delete_incomplete');
    }

    /** @return list<array> 見つかった文書 */
    private function query(array $structured): array
    {
        [$status, $reply] = ($this->firestore)('POST', $this->base . ':runQuery', ['structuredQuery' => $structured]);
        if ($status !== 200) throw new RuntimeException('delete_failed');
        $documents = [];
        foreach ($reply as $row) if (isset($row['document']['name'])) $documents[] = $row['document'];
        return $documents;
    }

    private function commit(array $writes): void
    {
        [$status] = ($this->firestore)('POST', $this->base . ':commit', ['writes' => $writes]);
        if ($status !== 200) throw new RuntimeException('delete_failed');
    }

    private function find(string $uid): ?array
    {
        [$status, $reply] = ($this->auth)('POST', 'lookup', ['localId' => [$uid]]);
        if ($status !== 200) throw new RuntimeException('accounts_unavailable');
        $user = $reply['users'][0] ?? null;
        return is_array($user) && ($user['localId'] ?? '') === $uid ? self::describe($user) : null;
    }

    private function setDisabled(string $uid, bool $disabled): void
    {
        [$status] = ($this->auth)('POST', 'update', ['localId' => $uid, 'disableUser' => $disabled]);
        if ($status !== 200) throw new RuntimeException('account_update_failed');
    }

    private function marker(string $uid): string
    {
        return $this->base . '/suspended/' . rawurlencode($uid);
    }
}
