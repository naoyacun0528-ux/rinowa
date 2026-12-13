import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Service Worker の通知本文復号が、送信者の食い違い・検証違反・Yosegi の差出人偽装を拒否することを確かめる。

const dir = await mkdtemp(join(tmpdir(), 'rinowa-push-preview-'));
const originalFetch = globalThis.fetch;

const stubs = {
  '@matrix-org/matrix-sdk-crypto-wasm': `
    export const TrustRequirement = { Untrusted: 0 };
    export const ShieldStateCode = {
      AuthenticityNotGuaranteed: 0,
      UnknownDevice: 1,
      UnsignedDevice: 2,
      UnverifiedIdentity: 3,
      SentInClear: 4,
      VerificationViolation: 5,
      MismatchedSender: 6,
    };
    export class UserId { constructor(v) { this.v = v; } }
    export class DeviceId { constructor(v) { this.v = v; } }
    export class RoomId { constructor(v) { this.v = v; } }
    export class DecryptionSettings { constructor(v) { this.v = v; } }
    export class OlmMachine {
      static async initialize() { return new OlmMachine(); }
      async importExportedRoomKeys() {}
      async decryptRoomEvent() {
        const current = globalThis.__pushPreviewNext;
        return {
          event: JSON.stringify({ content: { body: current.body } }),
          shieldState() {
            return {
              code: current.shieldCode,
              free() { globalThis.__pushPreviewShieldFreed = (globalThis.__pushPreviewShieldFreed || 0) + 1; },
            };
          },
        };
      }
      close() { globalThis.__pushPreviewClosed = (globalThis.__pushPreviewClosed || 0) + 1; }
    }
  `,
  'firebase/auth': `
    export const indexedDBLocalPersistence = {};
    export function initializeAuth() {
      return {
        currentUser: { uid: 'UserRecipient000000000000001', getIdToken: async () => 'synthetic-token' },
        authStateReady: async () => {},
      };
    }
  `,
  './cryptoWasm': `export async function loadCryptoWasm() {}`,
  './accountStorage': `export async function checkActiveOwner() {}`,
  './pushStorage': `
    export async function pushSettings() { return { enabled: true, showBody: true }; }
    export async function openPushKeys() { return 'synthetic-keys'; }
  `,
};

try {
  const previewOut = join(dir, 'pushPreview.mjs');
  const codecOut = join(dir, 'codec.mjs');
  await build({
    entryPoints: [resolve('src/pushPreview.ts')],
    outfile: previewOut,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
    define: { __CRYPTO_WASM_URL__: JSON.stringify('https://example.test/crypto.wasm') },
    plugins: [{
      name: 'stubs',
      setup(b) {
        b.onResolve({ filter: /^(@matrix-org\/matrix-sdk-crypto-wasm|firebase\/auth|\.\/cryptoWasm|\.\/accountStorage|\.\/pushStorage)$/ }, (args) => ({
          path: args.path,
          namespace: 'stub',
        }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
          contents: stubs[args.path],
          loader: 'js',
        }));
      },
    }],
  });
  await build({
    entryPoints: [resolve('src/cloudPayloadCodec.ts')],
    outfile: codecOut,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
  });

  const { previewText, notificationPreview } = await import(pathToFileURL(previewOut).href);
  const { sealCloudPayload } = await import(pathToFileURL(codecOut).href);

  const senderA = 'SenderAlice00000000000000001';
  const senderB = 'SenderBob0000000000000000002';
  const messageId = 'MsgId000000000000001';
  const yosegiA = sealCloudPayload({ t: 'text', b: 'こんにちは' }, messageId, senderA, 1700000000000, true);
  assert.equal(previewText(yosegiA, senderA), 'こんにちは', '差出人が一致する Yosegi 本文は表示できる');
  assert.equal(previewText(yosegiA, senderB), '新しいメッセージ', '差出人が食い違う Yosegi 本文は拒否して既定文言に戻す');
  assert.equal(previewText(JSON.stringify({ t: 'image' })), '写真');
  assert.equal(previewText(JSON.stringify({ t: 'sticker' })), 'スタンプ');

  globalThis.fetch = async () => new Response(JSON.stringify({
    fields: {
      senderId: { stringValue: senderA },
      kind: { stringValue: 'enc' },
      ciphertext: { stringValue: '{"algorithm":"m.megolm.v1.aes-sha2","ciphertext":"synthetic"}' },
    },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  const resolvePreview = notificationPreview({});

  // 正常な封（AuthenticityNotGuaranteed = 0）は本文を返す
  globalThis.__pushPreviewNext = { body: JSON.stringify({ t: 'text', b: '正当な本文' }), shieldCode: 0 };
  assert.equal(
    await resolvePreview({ conversationId: 'conv1', messageId: 'm1', senderId: senderA }),
    '正当な本文',
    '正当な暗号メッセージの本文を通知プレビューへ返す',
  );

  // MismatchedSender (6) は本文を隠して既定文言へ落とす
  globalThis.__pushPreviewNext = { body: JSON.stringify({ t: 'text', b: '偽装本文' }), shieldCode: 6 };
  assert.equal(
    await resolvePreview({ conversationId: 'conv1', messageId: 'm1', senderId: senderA }),
    '新しいメッセージ',
    'MismatchedSender の封を通知本文に出さない',
  );

  // VerificationViolation (5) も拒否する
  globalThis.__pushPreviewNext = { body: JSON.stringify({ t: 'text', b: '違反本文' }), shieldCode: 5 };
  assert.equal(
    await resolvePreview({ conversationId: 'conv1', messageId: 'm1', senderId: senderA }),
    '新しいメッセージ',
    'VerificationViolation の封を通知本文に出さない',
  );

  // Yosegi 内側の差出人偽装も拒否する
  globalThis.__pushPreviewNext = {
    body: sealCloudPayload({ t: 'text', b: '内側偽装' }, messageId, senderB, 1700000000000, true),
    shieldCode: 0,
  };
  assert.equal(
    await resolvePreview({ conversationId: 'conv1', messageId: 'm1', senderId: senderA }),
    '新しいメッセージ',
    '外側の senderId と内側の Yosegi 差出人が食い違う通知を拒否する',
  );

  assert.equal(globalThis.__pushPreviewShieldFreed, 4, 'shieldState を毎回解放する');
  assert.equal(globalThis.__pushPreviewClosed, 4, 'OlmMachine を毎回閉じる');
  console.log('PASS pushPreview の送信者検証と shieldState 拒否を確認');
} finally {
  globalThis.fetch = originalFetch;
  delete globalThis.__pushPreviewNext;
  delete globalThis.__pushPreviewShieldFreed;
  delete globalThis.__pushPreviewClosed;
  await rm(dir, { recursive: true, force: true });
}
