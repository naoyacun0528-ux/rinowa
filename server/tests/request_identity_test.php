<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once dirname(__DIR__) . '/RequestIdentity.php';
function checkIdentity(bool $value, string $reason): void { if (!$value) throw new RuntimeException($reason); }
$source = ['REMOTE_ADDR' => '192.0.2.9', 'HTTP_CF_CONNECTING_IP' => '203.0.113.7', 'HTTP_X_FORWARDED_FOR' => '198.51.100.3'];
checkIdentity(requestClientIp($source) === '192.0.2.9', 'untrusted_header_spoof');
checkIdentity(requestClientIp($source, ['198.51.100.0/24']) === '192.0.2.9', 'wrong_proxy_network');
checkIdentity(requestClientIp($source, ['192.0.2.0/24']) === '203.0.113.7', 'trusted_cf_proxy');
checkIdentity(requestClientIp(['REMOTE_ADDR' => '192.0.2.9', 'HTTP_CF_CONNECTING_IP' => '203.0.113.7, 198.51.100.3'], ['192.0.2.0/24']) === '192.0.2.9', 'multi_ip_header');
checkIdentity(requestClientIp(['REMOTE_ADDR' => '2001:0db8::1', 'HTTP_CF_CONNECTING_IP' => '2001:db8:1::1'], ['2001:db8::/32']) === '2001:db8:1::1', 'ipv6_proxy');
checkIdentity(requestIpInNetwork('2001:db8::9', '2001:db8::/127') === false, 'ipv6_partial_byte');
checkIdentity(requestIpInNetwork('192.0.2.129', '192.0.2.128/25'), 'ipv4_partial_byte');
checkIdentity(!requestIpInNetwork('192.0.2.127', '192.0.2.128/25'), 'ipv4_network_boundary');
checkIdentity(!requestIpInNetwork('192.0.2.1', '192.0.2.0/33'), 'invalid_prefix');
checkIdentity(!requestIpInNetwork('192.0.2.1', '::/0'), 'address_family');
try { requestClientIp(['REMOTE_ADDR' => 'not-an-address']); throw new LogicException('accepted_invalid_address'); }
catch (RuntimeException $error) { checkIdentity($error->getMessage() === 'invalid_remote_address', 'invalid_address_failure'); }
echo "PASS: trusted proxy boundary, spoof refusal, IPv4/IPv6 networks, header normalization\n";
