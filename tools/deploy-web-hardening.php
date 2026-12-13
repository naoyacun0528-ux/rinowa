<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli' || !str_starts_with(__DIR__, '/home/nextlab/echo-checks/')) exit(1);
$expected = json_decode('{"MediaQuota.php":"3c1ea344dc1b9398534272d9374a48b648f504347a9d603acf492d72eccb7fca","api_guard.php":"1bb7afc90f19465d7d474bef12653329137be8e3aed121b738b0ade42a87f85e","media_guard.php":"419644b2162d50b3751f0b2a1f72ff2907a197557f3fbe58ccee0c5919d38685","push_auth.php":"318a215be1192244036f037fdc12b3a601cdd41ac50da3fab18aee7459e136d4","media_common.php":"ac7dff0d54cd10214744774d8f21c733d80f4c31dfdf1f95565406918fc4a8fa","media_bind.php":"3dd805bb840e05f659ea319d9dc64a2ccd06cef6df461b66c67c9c3f6ece078c","media.php":"a703e70edb382c6141e70aa8300a5e9d6094d64b97fad56258bb069c119c7671","media_get.php":"0fd46ae418ef24661948714a70e9ff714eccddb770044c323955416970a9cdda","media_delete.php":"eb085f16e6bf8539952930d65a3c54ca4baa8c08a64be54b20ef2f36fe8308ed","ice.php":"fecd523317e760f0a53cf42303b590ef68fbe41d12d96dce1474fb1ea7ef2cfb","push.php":"9bf7fd3893b9cc0cd14c350327e148f13b08eaeca64bb6604bcc5c31481ab52c","drive-session.php":"84aab1e2a63952b1dadc0afe8abb66d475b00a841b2d00c0e88ddcc659014473","account-mail.php":"7df4feb7218a6e49f28c635a9c5e92eaec902b4350f05d854c9d8b32d9cb6c37"}', true, 512, JSON_THROW_ON_ERROR);
$public = '/home/nextlab/nextlab.blog/public_html/echo.nextlab.blog';
$before = __DIR__.'/before';
if (!is_dir($before)) mkdir($before, 0700);
foreach ($expected as $name=>$hash) {
    if (!hash_equals($hash, hash_file('sha256', __DIR__.'/'.$name))) throw new RuntimeException('Staged file changed');
    exec(escapeshellarg(PHP_BINARY).' -l '.escapeshellarg(__DIR__.'/'.$name).' 2>&1', $lint, $code);
    if ($code !== 0) throw new RuntimeException('PHP lint failed');
}
foreach ($expected as $name=>$hash) {
    if (is_file($public.'/'.$name) && !is_file($before.'/'.$name)) {
        if (!copy($public.'/'.$name, $before.'/'.$name)) throw new RuntimeException('Backup failed');
        chmod($before.'/'.$name,0600);
    }
}
foreach ($expected as $name=>$hash) {
    $writing=$public.'/'.$name.'.release-20261007';
    if (!copy(__DIR__.'/'.$name,$writing)) throw new RuntimeException('Stage failed');
    chmod($writing,0644);
    if (!rename($writing,$public.'/'.$name)) throw new RuntimeException('Publish failed');
}
echo 'Published ', count($expected), ' verified PHP files; originals saved outside public root.', "\n";
