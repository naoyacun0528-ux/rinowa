import type { Envelope } from './MessageBody';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const maximum = 65536;
const utf8 = new TextEncoder(), text = new TextDecoder('utf-8', { fatal: true });
const idValid = (value: string, size: number) => value.length === size && /^[A-Za-z0-9]+$/.test(value);
function invalid(): never { throw new Error('invalid-cloud-frame'); }
class Writer {
  bytes: number[] = [];
  byte(value: number) { this.bytes.push(value); }
  data(value: Uint8Array) { for (const byte of value) this.byte(byte); }
  varint(value: number) { if (!Number.isSafeInteger(value) || value < 0) invalid(); while (value >= 128) { this.byte(value % 128 + 128); value = Math.floor(value / 128); } this.byte(value); }
  string(value: string) { const bytes = utf8.encode(value); this.varint(bytes.length); this.data(bytes); }
  id(value: string, length: number, width: number) {
    if (!idValid(value, length)) invalid();
    let number = 0n; for (const char of value) number = number * 62n + BigInt(alphabet.indexOf(char));
    const packed = new Uint8Array(width); for (let i = width - 1; i >= 0; i--) { packed[i] = Number(number & 255n); number >>= 8n; }
    if (number) invalid(); this.data(packed);
  }
}
class Reader {
  at = 0;
  constructor(readonly bytes: Uint8Array) {}
  byte() { if (this.at >= this.bytes.length) invalid(); return this.bytes[this.at++]; }
  data(size: number) { if (!Number.isSafeInteger(size) || size < 0 || size > this.bytes.length - this.at) invalid(); const result = this.bytes.slice(this.at, this.at + size); this.at += size; return result; }
  varint() { let value = 0, scale = 1; for (let i = 0; i < 8; i++) { const byte = this.byte(); value += (byte & 127) * scale; if (!Number.isSafeInteger(value)) invalid(); if (!(byte & 128)) return value; scale *= 128; } return invalid(); }
  string() { return text.decode(this.data(this.varint())); }
  id(width: number, length: number) { let value = 0n; for (const byte of this.data(width)) value = (value << 8n) + BigInt(byte); let output = ''; for (let i = 0; i < length; i++) { output = alphabet[Number(value % 62n)] + output; value /= 62n; } if (value) invalid(); return output; }
  end() { if (this.at !== this.bytes.length) invalid(); }
}
const encodeBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));

/** 固定した v1 の、1通・完全IDの形。圧縮や変わる辞書は使わない。 */
export function sealCloudPayload(content: Envelope, messageId: string, senderId: string, timestamp: number, experiment = false): string {
  const json = JSON.stringify(content);
  if (!experiment || !idValid(messageId, 20) || !idValid(senderId, 28) || !Number.isSafeInteger(timestamp) || timestamp < 0 ||
      !['text', 'sticker'].includes(content.t) || (content.r && !idValid(content.r.id, 20))) return json;
  // この試験的な形で表せない項目があれば、圧縮せず元のまま返す（項目を落とさない）。
  if (Object.keys(content).some(key => !['t', 'b', 's', 'r'].includes(key))) return json;
  if (content.t === 'text' ? typeof content.b !== 'string' || content.s !== undefined : typeof content.s !== 'string' || content.b !== undefined) return json;
  if ([content.b, content.s, content.r?.name, content.r?.excerpt].some(value => value !== undefined && text.decode(utf8.encode(value)) !== value)) return json;
  const writer = new Writer(); writer.byte(1); writer.varint(1); writer.varint(timestamp);
  writer.id(messageId, 20, 15); writer.byte(255); writer.id(senderId, 28, 21); writer.varint(0); writer.byte(1);
  writer.byte(content.t === 'text' ? 10 : 18); writer.string(content.t === 'text' ? content.b! : content.s!);
  if (content.r) {
    if (content.r.name.length > 40 || content.r.excerpt.length > 120) return json;
    const reply = new Writer(); reply.id(content.r.id, 20, 15); reply.string(content.r.name); reply.string(content.r.excerpt);
    writer.byte(29); writer.varint(reply.bytes.length); writer.data(new Uint8Array(reply.bytes));
  }
  writer.byte(0);
  if (writer.bytes.length > maximum) return json;
  return JSON.stringify({ t: 'yosegi-v1', d: encodeBase64(new Uint8Array(writer.bytes)) });
}

/** 宛先・時刻・既読・送り主は、外側の文書のものを正とする。 */
export function normaliseCloudPayload(value: string, expectedSender?: string): string {
  if (!value.includes('"yosegi-v1"')) return value;
  let container; try { container = JSON.parse(value); } catch { return value; }
  if (container?.t !== 'yosegi-v1') return value;
  if (Object.keys(container).length !== 2 || typeof container.d !== 'string' || container.d.length > Math.ceil(maximum / 3) * 4) invalid();
  const bytes = Uint8Array.from(atob(container.d), char => char.charCodeAt(0));
  if (bytes.length > maximum || encodeBase64(bytes) !== container.d) invalid();
  const reader = new Reader(bytes);
  if (reader.byte() !== 1 || reader.varint() !== 1) invalid();
  const timestamp = reader.varint(), messageId = reader.id(15, 20);
  if (reader.byte() !== 255) invalid();
  const senderId = reader.id(21, 28);
  if ((expectedSender && expectedSender !== senderId) || reader.varint() !== 0 || reader.byte() !== 1) invalid();
  let content: Envelope | undefined, reply: Envelope['r'];
  while (true) {
    const tag = reader.byte(); if (tag === 0) break;
    if (tag === 10 || tag === 18) { if (content) invalid(); content = tag === 10 ? { t: 'text', b: reader.string() } : { t: 'sticker', s: reader.string() }; }
    else if (tag === 29) {
      if (reply) invalid(); const sub = new Reader(reader.data(reader.varint()));
      reply = { id: sub.id(15, 20), name: sub.string(), excerpt: sub.string() }; sub.end();
      if (reply.name.length > 40 || reply.excerpt.length > 120) invalid();
    } else invalid();
  }
  reader.end(); if (!content) invalid();
  if (reply) content.r = reply;
  // 可変長整数や UTF-8 も含め、決まった1通の形だけを受け付ける。
  if (sealCloudPayload(content, messageId, senderId, timestamp, true) !== value) {
    const canonical = JSON.parse(sealCloudPayload(content, messageId, senderId, timestamp, true));
    if (canonical.d !== container.d) invalid();
  }
  return JSON.stringify(content);
}
