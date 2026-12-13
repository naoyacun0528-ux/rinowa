import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// フィードバックの匿名識別子が、投稿 ID ごとに異なる小文字64桁 SHA-256 を作り、
// Node / Firestore Rules / Android と一致することを確かめる。

const dir = await mkdtemp(join(tmpdir(), 'rinowa-feedback-id-'));
try {
  const outfile = join(dir, 'feedbackIdentity.mjs');
  await build({
    entryPoints: [resolve('src/feedbackIdentity.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
  });
  const { feedbackAuthorHash, feedbackVoteHash } = await import(pathToFileURL(outfile).href);

  const expectedAuthor = createHash('sha256').update('rinowa-feedback-author-v1:fb1:uid_alice').digest('hex');
  const expectedVote = createHash('sha256').update('rinowa-feedback-vote-v1:fb1:uid_bob').digest('hex');

  const actualAuthor = await feedbackAuthorHash('fb1', 'uid_alice');
  const actualAuthorOtherPost = await feedbackAuthorHash('fb2', 'uid_alice');
  const actualVote = await feedbackVoteHash('fb1', 'uid_bob');
  const actualVoteOtherPost = await feedbackVoteHash('fb2', 'uid_bob');

  assert.equal(actualAuthor, expectedAuthor, 'authorHash が標準 SHA-256 と一致する');
  assert.equal(actualVote, expectedVote, 'voteHash が標準 SHA-256 と一致する');
  assert.match(actualAuthor, /^[0-9a-f]{64}$/);
  assert.match(actualVote, /^[0-9a-f]{64}$/);
  assert.notEqual(actualAuthor, actualAuthorOtherPost, '別投稿では同一人物でも別の識別子になる');
  assert.notEqual(actualVote, actualVoteOtherPost, '別投稿の投票でも同一人物と紐づかない');
  assert.notEqual(actualAuthor, await feedbackVoteHash('fb1', 'uid_alice'), '投稿者と投票者の識別子も分離される');
  console.log('PASS feedbackIdentity の匿名ハッシュ生成と非紐づけを確認');
} finally {
  await rm(dir, { recursive: true, force: true });
}
