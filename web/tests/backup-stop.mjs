import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// 自動バックアップを止めたあとは、手動で保存しても自動に戻さない。
const dir = await mkdtemp(join(tmpdir(), 'rinowa-backup-stop-'));
try {
  const outfile = join(dir, 'policy.mjs');
  await build({ entryPoints: [resolve('src/backupPolicy.ts')], outfile, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' });
  const { stoppedSettings, settingsAfterManualSave } = await import(pathToFileURL(outfile).href);
  const active = { password: 'Secret1!', enabled: true, lastSaved: 10, verifiedAt: 10, deviceKey: 'old-key' };

  const stopped = stoppedSettings(active);
  assert.equal(stopped.enabled, false);
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.password, '', '止めたらパスワードの控えを残さない');
  assert.equal(stopped.verifiedAt, 10, '復元できる保存の確認記録は残す');
  console.log('PASS 止めると、パスワードを消して停止を覚える');

  const afterStop = settingsAfterManualSave(stopped, 'Secret1!', 50, 'new-key');
  assert.equal(afterStop.enabled, false, '止めている間の手動保存で自動に戻さない');
  assert.equal(afterStop.stopped, true);
  assert.equal(afterStop.password, '');
  assert.deepEqual([afterStop.lastSaved, afterStop.verifiedAt, afterStop.deviceKey], [50, 50, 'new-key'], '保存したことは記録する');
  console.log('PASS 止めている間の手動保存は、自動に戻さず保存の記録だけ更新する');

  for (const previous of [null, active]) {
    const next = settingsAfterManualSave(previous, 'Secret1!', 60, 'key');
    assert.equal(next.enabled, true, '止めていなければ、手動保存のあとは自動で保存する');
    assert.equal(next.password, 'Secret1!');
    assert.equal(next.stopped, undefined);
  }
  console.log('PASS 止めていなければ、従来どおり手動保存で自動が始まる');
} finally {
  await rm(dir, { recursive: true, force: true });
}
