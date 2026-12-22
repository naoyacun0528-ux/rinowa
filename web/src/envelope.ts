// 封の中身（本文・写真の鍵・スタンプなど）を読む。
//
// 中身を書くのは相手の端末で、サーバーは形を検査できない（暗号文なので）。型を確かめずに画面へ渡すと、
// 細工した1通で画面全体が落ち、控えに残って開くたびに落ち続ける。

export type Envelope = { r?: { id: string; name: string; excerpt: string }; t: string; b?: string; id?: string; k?: string; th?: string; w?: number; h?: number; n?: number; sn?: number; ms?: number; s?: string; v?: boolean; o?: string; sec?: number; oid?: string; ok?: string; om?: string; on?: number };

const kinds = ["text", "image", "video", "sticker", "call"];
const texts = ["b", "k", "th", "o", "ok", "om"] as const;
const numbers = ["w", "h", "n", "sn", "ms", "sec", "on"] as const;
const mediaId = /^[a-f0-9]{64}$/;
const stickerId = /^[A-Za-z0-9_-]{1,128}$/;
const unreadable: Envelope = { t: "text", b: "表示できないメッセージです" };

/** 形の合う項目だけを残す。種類に欠かせない項目が無ければ、表示できないものとして扱う。 */
export function cleanEnvelope(value: unknown): Envelope {
  if (!value || typeof value !== "object") return unreadable;
  const raw = value as Record<string, unknown>;
  if (typeof raw.t !== "string" || !kinds.includes(raw.t)) return unreadable;
  const clean: Envelope = { t: raw.t };
  for (const name of texts) if (typeof raw[name] === "string") clean[name] = raw[name] as string;
  for (const name of numbers)
    if (typeof raw[name] === "number" && Number.isFinite(raw[name]) && (raw[name] as number) >= 0)
      clean[name] = raw[name] as number;
  for (const name of ["id", "oid"] as const)
    if (typeof raw[name] === "string" && mediaId.test(raw[name] as string)) clean[name] = raw[name] as string;
  if (typeof raw.s === "string" && stickerId.test(raw.s)) clean.s = raw.s;
  if (typeof raw.v === "boolean") clean.v = raw.v;
  const reply = raw.r as Record<string, unknown> | null | undefined;
  if (reply && typeof reply === "object" && typeof reply.id === "string" && reply.id.length <= 128)
    clean.r = {
      id: reply.id,
      name: typeof reply.name === "string" ? reply.name.slice(0, 80) : "",
      excerpt: typeof reply.excerpt === "string" ? reply.excerpt.slice(0, 200) : "",
    };
  if (clean.t === "text" && clean.b === undefined) return { ...unreadable, ...(clean.r && { r: clean.r }) };
  if (clean.t === "sticker" && !clean.s) return unreadable;
  return clean;
}

export function parseEnvelope(value: string): Envelope {
  try {
    const parsed = JSON.parse(value);
    if (parsed && kinds.includes(parsed.t)) return cleanEnvelope(parsed);
  } catch {
    /* 封ができる前の本文は、ただの文字列。 */
  }
  return { t: "text", b: value };
}
