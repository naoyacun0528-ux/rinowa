import { friendlyMessage } from "./errorText";
import type { User } from "firebase/auth";
import { doc, getDoc, serverTimestamp, setDoc } from "firebase/firestore";
import { db } from "./firebase";
import { dayKey } from "./format";
import type { Envelope } from "./MessageBody";

// アプリ全体で使う会話・メッセージ・プロフィールの形と、それを扱う小さな部品。

export type Chat = {
  id: string;
  type: string;
  title: string;
  members: string[];
  accepted: string[];
  lastAt: number;
  preview: string;
  lastSenderId?: string;
};
export type Message = {
  id: string;
  senderId: string;
  kind: string;
  ciphertext?: string;
  text?: string;
  sentAt: number;
  reactions?: Record<string, number>;
  retracted?: boolean;
  retractedSeenBy?: string[];
  content?: Envelope;
  missingKey?: boolean;
  unreadable?: boolean;
  replyToId?: string;
  replyToName?: string;
  delivery?: "sending" | "failed";
  localWrite?: boolean;
};
export type Profile = {
  displayName: string;
  inviteCode?: string;
  statusMessage?: string;
};

export function sameGroup(previous: Message | undefined, next: Message | undefined) {
  return (
    !!previous &&
    !!next &&
    previous.senderId === next.senderId &&
    next.sentAt - previous.sentAt < 300000 &&
    dayKey(previous.sentAt) === dayKey(next.sentAt) &&
    !previous.retracted &&
    !next.retracted &&
    previous.content?.t !== "call" &&
    next.content?.t !== "call"
  );
}

/**
 * 利用者の id として使えるもの。会話の参加者の一覧は、会話を作った人が好きに書ける。
 * 文書の名前にできない値が1つ混ざるだけで、一覧の全体が出なくなっていた。
 */
export const userIds = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter(
        (id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id),
      )
    : [];
export const people = (id: string) => doc(db, "users", id);
export const displayError = (error: unknown) => {
  if ((error as { code?: string })?.code === "permission-denied")
    return "この情報を開けませんでした。ログイン状態をご確認ください。";
  return friendlyMessage(error);
};
export const invitation = (value: string) =>
  value.toUpperCase().replace(/[^ABCDEFGHJKLMNPQRSTUVWXYZ23456789]/g, "");

export async function ensureProfile(user: User): Promise<Profile> {
  const reference = people(user.uid);
  const existing = await getDoc(reference);
  if (existing.exists()) return existing.data() as Profile;
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  let claimed = false;
  for (let tries = 0; tries < 6; tries++) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    code = Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join(
      "",
    );
    const invite = doc(db, "inviteCodes", code);
    if ((await getDoc(invite)).exists()) continue;
    await setDoc(invite, { uid: user.uid, createdAt: serverTimestamp() });
    claimed = true;
    break;
  }
  if (!claimed) throw new Error("招待コードを作れませんでした");
  const profile = {
    displayName: user.displayName || user.email?.split("@")[0] || "名前未設定",
    inviteCode: code,
  };
  await setDoc(reference, {
    ...profile,
    photoUrl: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return profile;
}
