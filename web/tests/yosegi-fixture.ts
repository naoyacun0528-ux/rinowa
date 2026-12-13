import { initAsync, OlmMachine, UserId, DeviceId, RoomId, EncryptionSettings, EncryptionAlgorithm, HistoryVisibility, DecryptionSettings, TrustRequirement } from '@matrix-org/matrix-sdk-crypto-wasm';
import { sealCloudPayload, normaliseCloudPayload } from '../src/cloudPayloadCodec';

const password = 'synthetic-export-password';
const room = '!synthetic-cloud-wire:lowan.local';
export async function makeWebPackets(fixtures: any[]) {
  await initAsync(new URL('../node_modules/@matrix-org/matrix-sdk-crypto-wasm/pkg/matrix_sdk_crypto_wasm_bg.wasm', import.meta.url));
  const machine = await OlmMachine.initialize(new UserId(`@${fixtures[0].sender}:lowan.local`), new DeviceId('LABWEB'));
  try {
    const settings = new EncryptionSettings(); settings.algorithm = EncryptionAlgorithm.MegolmV1AesSha2; settings.historyVisibility = HistoryVisibility.Joined;
    await machine.shareRoomKey(new RoomId(room), [], settings);
    const rows = [];
    for (const fixture of fixtures) for (const format of ['json', 'yosegi']) {
      const plaintext = sealCloudPayload(fixture.content, fixture.id, fixture.sender, fixture.timestamp, format === 'yosegi');
      const cipher = await machine.encryptRoomEvent(new RoomId(room), 'm.room.message', JSON.stringify({ body: plaintext }));
      const parsed = JSON.parse(plaintext);
      if (format === 'yosegi' && parsed.d !== fixture.frame) throw new Error('frozen-reference-mismatch');
      if (JSON.stringify(JSON.parse(normaliseCloudPayload(plaintext, fixture.sender))) !== JSON.stringify(fixture.content)) throw new Error('content-mismatch');
      rows.push({ name: fixture.name, format, content: fixture.content, cipher, plainBytes: new TextEncoder().encode(plaintext).length, cipherBytes: new TextEncoder().encode(cipher).length });
    }
    const keys = OlmMachine.encryptExportedRoomKeys(await machine.exportRoomKeys(() => true), password, 100000);
    return { sender: fixtures[0].sender, room, keys, rows };
  } finally { machine.close(); }
}
export async function readNativePackets(packet: any) {
  const machine = await OlmMachine.initialize(new UserId('@fixture-reader:lowan.local'), new DeviceId('LABREADER'));
  try {
    await machine.importExportedRoomKeys(OlmMachine.decryptExportedRoomKeys(packet.keys, password), () => {});
    for (const row of packet.rows) {
      const event = { type: 'm.room.encrypted', sender: `@${packet.sender}:lowan.local`, event_id: '$fixture', origin_server_ts: Date.now(), content: JSON.parse(row.cipher) };
      const decoded = await machine.decryptRoomEvent(JSON.stringify(event), new RoomId(packet.room), new DecryptionSettings(TrustRequirement.Untrusted));
      const content = JSON.parse(normaliseCloudPayload(JSON.parse(decoded.event).content.body, packet.sender));
      if (content.t !== row.content.t || content.b !== row.content.b || content.s !== row.content.s || JSON.stringify(content.r) !== JSON.stringify(row.content.r)) throw new Error('native-web-content-mismatch');
    }
    return packet.rows.map(({name, format, plainBytes, cipherBytes}: any) => ({name, format, plainBytes, cipherBytes}));
  } finally { machine.close(); }
}
