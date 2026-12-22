import type { User } from "firebase/auth";
import {
  arrayRemove,
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocsFromServer,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import type { WebCrypto } from "./crypto";
import { DeviceVerificationError } from "./deviceVerification";
import { db } from "./firebase";

/**
 * 端末の情報をサーバーで消せる状態か。何かを消し始める前に呼ぶ。
 *
 * 前回の退会が途中で止まっていると、この端末の記録ごと消えている。聞き直せば、残りの端末が無いので
 * サーバーがこの端末を登録し直す。それでも断られるなら、先に端末の確認をやり直してもらう。
 */
export async function ensureErasable(engine: WebCrypto) {
  const refused = (error: unknown) => {
    if (!(error instanceof DeviceVerificationError) || error.status !== 403) throw error;
  };
  if (await engine.listDevices().then(() => true, refused)) return;
  await engine.recheckTrust();
  if (await engine.listDevices().then(() => true, refused)) return;
  throw new Error(
    "この端末の確認が必要です。「ログイン中の端末」で確認し直してから、もう一度お試しください。アカウントは削除されていません。",
  );
}

/**
 * サーバーにある、このアカウントのデータを消す。最後にアカウント本体を消すのは呼び出し側。
 *
 * 途中で止まっても、もう一度押せば続きから終わる。すでに無いものは、無いままで成功とみなす。
 * 端末の記録は最後のほうで消す。先に消すと、残りを消す資格が無くなる。
 */
export async function eraseAccountData(user: User, engine: WebCrypto | null, inviteCode?: string) {
  // 一覧は分けて読み込んでいる。まだ表示していない会話からも抜ける必要がある。
  const chats = await getDocsFromServer(
    query(collection(db, "conversations"), where("memberIds", "array-contains", user.uid)),
  );
  for (const chat of chats.docs)
    await updateDoc(chat.ref, { memberIds: arrayRemove(user.uid), updatedAt: serverTimestamp() });

  const code = inviteCode || (await getDocFromServer(doc(db, "users", user.uid))).data()?.inviteCode;
  if (code) {
    // 無い文書を消そうとすると Rules に断られ、やり直しがここで止まる。
    const invite = await getDocFromServer(doc(db, "inviteCodes", code));
    if (invite.data()?.uid === user.uid) await deleteDoc(invite.ref);
  }
  for (const source of [
    query(collection(db, "stickers"), where("ownerId", "==", user.uid)),
    ...["settings", "stickerLibrary", "toDevice"].map((path) => collection(db, "users", user.uid, path)),
  ]) {
    const rows = await getDocsFromServer(source);
    for (let start = 0; start < rows.docs.length; start += 400) {
      const batch = writeBatch(db);
      rows.docs.slice(start, start + 400).forEach((row) => batch.delete(row.ref));
      await batch.commit();
    }
  }
  await deleteDoc(doc(db, "users", user.uid, "public", "photo"));
  // 端末鍵・信頼記録・通知登録はサーバー経由で一括削除する（未確認端末からの直接削除は Rules で禁止）。
  if (engine) await engine.eraseAccountDevices();
  await deleteDoc(doc(db, "users", user.uid));
}
