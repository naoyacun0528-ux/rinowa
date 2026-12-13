<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require_once dirname(__DIR__) . '/MailRecipientQuota.php';
$directory = sys_get_temp_dir() . '/rinowa-mail-quota-' . bin2hex(random_bytes(8));
try {
    $now = 1_800_000_000;
    for ($i = 0; $i < 10; $i++) if (MailRecipientQuota::consume($directory, 'synthetic@gmail.com', $now) !== 0) throw new RuntimeException('early_limit');
    if (MailRecipientQuota::consume($directory, 'syn.thetic+test@googlemail.com', $now) !== 3600) throw new RuntimeException('alias_bypass');
    if (MailRecipientQuota::consume($directory, 'other@example.invalid', $now) !== 0) throw new RuntimeException('unrelated_address');
    for ($i = 0; $i < 10; $i++) MailRecipientQuota::consume($directory, 'synthetic@gmail.com', $now + 3601);
    if (MailRecipientQuota::consume($directory, 'synthetic@gmail.com', $now + 7202) !== 86400 - 7202) throw new RuntimeException('daily_limit');
    if (MailRecipientQuota::consume($directory, 'synthetic@gmail.com', $now + 86401) !== 0) throw new RuntimeException('expiry');
    foreach (glob($directory . '/*') as $file) if (str_contains(file_get_contents($file), '@')) throw new RuntimeException('address_leak');
    echo "PASS recipient hourly/daily limits, aliases, isolation, expiry and no email storage\n";
} finally { foreach (glob($directory . '/*') ?: [] as $file) unlink($file); if (is_dir($directory)) rmdir($directory); }
