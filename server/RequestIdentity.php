<?php
declare(strict_types=1);

/** 信頼する接続元を明示した場合だけ、Cloudflareの利用者IPヘッダーを使う。 */
function requestIpInNetwork(string $ip, string $cidr): bool {
    $parts = explode('/', $cidr, 2);
    $address = @inet_pton($ip);
    $network = @inet_pton($parts[0]);
    if ($address === false || $network === false || strlen($address) !== strlen($network)) return false;
    $maximum = strlen($network) * 8;
    $bits = $parts[1] ?? (string)$maximum;
    if (!ctype_digit($bits) || (int)$bits > $maximum) return false;
    $bits = (int)$bits;
    $full = intdiv($bits, 8);
    if (substr($address, 0, $full) !== substr($network, 0, $full)) return false;
    $rest = $bits % 8;
    return $rest === 0 || ((ord($address[$full]) ^ ord($network[$full])) & (0xff << (8 - $rest))) === 0;
}

function requestClientIp(array $server, array $trustedProxyCidrs = []): string {
    $remote = $server['REMOTE_ADDR'] ?? '';
    if (!is_string($remote) || filter_var($remote, FILTER_VALIDATE_IP) === false) throw new RuntimeException('invalid_remote_address');
    foreach ($trustedProxyCidrs as $cidr) {
        if (!is_string($cidr)) throw new RuntimeException('invalid_proxy_policy');
        if (!requestIpInNetwork($remote, $cidr)) continue;
        $forwarded = $server['HTTP_CF_CONNECTING_IP'] ?? '';
        // 予期しない形式では接続元IPへ戻す。X-Forwarded-Forは自己申告として無視する。
        if (is_string($forwarded) && filter_var($forwarded, FILTER_VALIDATE_IP) !== false) return inet_ntop(inet_pton($forwarded));
    }
    return inet_ntop(inet_pton($remote));
}
