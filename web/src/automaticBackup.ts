import { openDatabase, readRecord, databaseTransaction } from "./indexedDb";
import { assertActiveOwner } from "./accountStorage";
import { holdUpdate } from "./appCache";
import {
  collection,
  getCountFromServer,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  startAfter,
  Timestamp,
  where,
} from "firebase/firestore";
import { auth, db } from "./firebase";
import type { WebCrypto } from "./crypto";
import { openBackup, sealBackup } from "./backup";
import { loadArchive, saveArchive, type ArchiveEntry } from "./localArchive";
import { uploadDrive, downloadDrive, driveSession } from "./drive";
import { completeBackupSetup } from "./backupDestination";
import { readBackupSnapshot, saveBackupSnapshot } from "./backupSnapshot";
import { validArchiveEntries as validEntries } from "./backupValidation";

async function historyCheckpoint(conversation: string) {
  const rows = collection(db, "conversations", conversation, "messages");
  const [total, retracted, newest] = await Promise.all([
    getCountFromServer(rows),
    getCountFromServer(
      query(rows, where("retractedAt", ">", Timestamp.fromMillis(0))),
    ),
    getDocsFromServer(query(rows, orderBy("sentAt", "desc"), limit(1))),
  ]);
  const last = newest.docs[0],
    at = last?.data().sentAt;
  return JSON.stringify([
    total.data().count,
    retracted.data().count,
    last?.id || "",
    at?.seconds || 0,
    at?.nanoseconds || 0,
  ]);
}

export type LocalSettings = {
  password: string;
  enabled: boolean;
  lastSaved: number;
  verifiedAt?: number;
  deviceKey?: string;
  /** 利用者が自動バックアップを止めた。止めている間は、手動で保存しても自動に戻さない。 */
  stopped?: boolean;
};

export function hasRecoveryBackup(
  settings: LocalSettings | null,
  engine: WebCrypto | null,
) {
  return !!(
    engine &&
    settings?.enabled &&
    settings.lastSaved > 0 &&
    settings.verifiedAt &&
    settings.deviceKey === engine.fingerprint().key
  );
}
function database() {
  return openDatabase("rinowa-backup-settings", 1, ["settings"]);
}
export async function backupSettings(
  uid: string,
): Promise<LocalSettings | null> {
  const db = await database();
  try {
    const record = await readRecord<{
      key: CryptoKey;
      iv: Uint8Array<ArrayBuffer>;
      sealed: ArrayBuffer;
    }>(db, "settings", uid);
    if (!record) return null;
    return JSON.parse(
      new TextDecoder().decode(
        await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: record.iv,
            additionalData: new TextEncoder().encode(uid),
          },
          record.key,
          record.sealed,
        ),
      ),
    );
  } finally {
    db.close();
  }
}
export async function saveBackupSettings(
  uid: string,
  value: LocalSettings | null,
) {
  const db = await database();
  try {
    let record:
      | { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; sealed: ArrayBuffer }
      | undefined;
    if (value) {
      const key = await crypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(uid) },
        key,
        new TextEncoder().encode(JSON.stringify(value)),
      );
      record = { key, iv, sealed };
    }
    assertActiveOwner(uid);
    await databaseTransaction(db, "settings", "readwrite", (tx) => {
      if (value) tx.objectStore("settings").put(record, uid);
      else tx.objectStore("settings").delete(uid);
    });
  } finally {
    db.close();
  }
  window.dispatchEvent(new Event("rinowa-backup-settings"));
}
export async function createBackup(
  uid: string,
  chats: { id: string }[],
  engine: WebCrypto,
  password: string,
): Promise<Uint8Array<ArrayBuffer>>;
export async function createBackup(
  uid: string,
  chats: { id: string }[],
  engine: WebCrypto,
  password: string,
  onlyChanged: boolean,
): Promise<Uint8Array<ArrayBuffer> | null>;
export async function createBackup(
  uid: string,
  _chats: { id: string }[],
  engine: WebCrypto,
  password: string,
  onlyChanged = false,
) {
  // サーバーで確かめた一覧を使い、空・オフラインのキャッシュで完全なバックアップを上書きしない。
  const liveChats = await getDocsFromServer(
    query(
      collection(db, "conversations"),
      where("memberIds", "array-contains", uid),
    ),
  );
  const restored = await loadArchive(uid),
    recovered = new Map(
      restored.map((entry) => [`${entry.c}:${entry.m}`, entry]),
    );
  let previous: {
    owner: string;
    messages: ArchiveEntry[];
    checkpoints: Record<string, string>;
    roomKeys: string;
    skipped?: Record<string, number>;
    keyCount?: number;
  } | null = null;
  // 鍵が増えていなければ、前回読めなかったものは今回も読めない。5分ごとに全履歴を読み直さない。
  const keyCount = await engine.roomKeyCount();
  try {
    const sealed = await readBackupSnapshot(uid);
    if (sealed) {
      const value = JSON.parse(await openBackup(sealed, password));
      if (
        value.v === 1 &&
        value.owner === uid &&
        validEntries(value.messages) &&
        value.checkpoints &&
        typeof value.roomKeys === "string" &&
        value.roomKeys.length
      )
        previous = value;
    }
  } catch {
    /* パスワードを変えた、または手元の控えが無い・壊れているときは、サーバーから全部を書き出す。 */
  }
  const messages: ArchiveEntry[] = [];
  const checkpoints: Record<string, string> = {};
  // この端末で読めずに入れなかった件数（会話ごと）。
  const skipped: Record<string, number> = {};
  for (const chat of liveChats.docs) {
    if (auth.currentUser?.uid !== uid)
      throw new Error("ログインし直してください");
    const before = await historyCheckpoint(chat.id);
    // 前回読めなかった件がある会話は、鍵が届いているかもしれないので読み直す。
    if (
      previous?.checkpoints[chat.id] === before &&
      (!previous.skipped?.[chat.id] || previous.keyCount === keyCount)
    ) {
      if (previous.skipped?.[chat.id]) skipped[chat.id] = previous.skipped[chat.id];
      messages.push(
        ...previous.messages.filter((entry) => entry.c === chat.id),
      );
      checkpoints[chat.id] = before;
      continue;
    }
    // 変わった会話は丸ごと作り直す。件数を見て、削除や古いメッセージの取り消しも見つける
    // （最新メッセージの表示が変わっていなくても）。
    const base = query(
      collection(db, "conversations", chat.id, "messages"),
      orderBy("sentAt", "asc"),
    );
    let request = query(base, limit(500)),
      scanned = 0;
    for (;;) {
      const rows = await getDocsFromServer(request);
      scanned += rows.size;
      if (scanned > 200000)
        throw new Error("会話が大きすぎるため保存できません");
      for (const item of rows.docs) {
        const value = item.data();
        if (value.retractedAt) continue;
        const plain =
          (value.kind === "enc"
            ? await engine.decrypt(chat.id, value.senderId, value.ciphertext)
            : null) ||
          recovered.get(`${chat.id}:${item.id}`)?.e;
        if (!plain) {
          skipped[chat.id] = (skipped[chat.id] || 0) + 1;
          continue;
        }
        messages.push({
          c: chat.id,
          m: item.id,
          s: value.senderId,
          t: value.sentAt?.toMillis?.() || 0,
          e: plain,
        });
      }
      if (rows.size < 500) break;
      request = query(base, startAfter(rows.docs.at(-1)!), limit(500));
    }
    if (
      (await historyCheckpoint(chat.id)) !== before ||
      scanned !== JSON.parse(before)[0]
    )
      throw new Error("履歴が更新されたため、次の保存で再試行します");
    checkpoints[chat.id] = before;
  }
  // 全部読めないのは、古いメッセージではなく鍵の準備の失敗。空の書庫を成功にしない。
  if (!messages.length && Object.keys(skipped).length)
    throw new Error(
      "過去のメッセージをまだ読み込めていません。履歴が読める端末でもRinowaを開くか、保存済みのバックアップから復元してから、もう一度保存してください。",
    );
  if (!validEntries(messages))
    throw new Error("バックアップの内容を確認できません");
  // 変更のない全量バックアップで良い世代を押し流さない。手動保存は必ず作成する。
  if (
    onlyChanged &&
    previous &&
    previous.messages.length === messages.length &&
    Object.keys(previous.checkpoints).length ===
      Object.keys(checkpoints).length &&
    Object.entries(checkpoints).every(
      ([id, value]) => previous.checkpoints[id] === value,
    )
  )
    return null;
  const roomKeys = await engine.exportBackupKeys(password);
  const bytes = await sealBackup(
    JSON.stringify({
      v: 1,
      owner: uid,
      at: Date.now(),
      messages,
      roomKeys,
      checkpoints,
      skipped,
      keyCount,
    }),
    password,
  );
  assertActiveOwner(uid);
  if (auth.currentUser?.uid !== uid)
    throw new Error("ログインし直してください");
  await saveBackupSnapshot(uid, bytes);
  return bytes;
}
export async function restoreBackup(
  uid: string,
  engine: WebCrypto,
  bytes: Uint8Array<ArrayBuffer>,
  password: string,
) {
  assertActiveOwner(uid);
  const archive = JSON.parse(await openBackup(bytes, password));
  if (
    archive.v !== 1 ||
    archive.owner !== uid ||
    !Array.isArray(archive.messages)
  )
    throw new Error("このアカウントのバックアップではありません");
  if (
    !Number.isSafeInteger(archive.at) ||
    archive.at < 0 ||
    !validEntries(archive.messages)
  )
    throw new Error("バックアップの内容が壊れています");
  if (archive.roomKeys !== undefined) {
    if (
      typeof archive.roomKeys !== "string" ||
      archive.roomKeys.length > 16000000
    )
      throw new Error("バックアップの内容が壊れています");
    await engine.importBackupKeys(archive.roomKeys, password);
  }
  assertActiveOwner(uid);
  await saveArchive(uid, archive.messages);
  return archive.messages.length as number;
}
let run: Promise<void> | null = null;
export function automaticBackup(
  uid: string,
  chats: { id: string }[],
  engine: WebCrypto,
  token: string,
  force = false,
) {
  if (run) return run;
  const next = (async () => {
    const release = holdUpdate();
    try {
      const settings = await backupSettings(uid);
      if (
        !settings?.enabled ||
        !token ||
        (!force && Date.now() - settings.lastSaved < 5 * 60000)
      )
        return;
      const verificationRequired = !hasRecoveryBackup(settings, engine);
      const bytes = await createBackup(
        uid,
        chats,
        engine,
        settings.password,
        !force && !verificationRequired,
      );
      if (auth.currentUser?.uid !== uid)
        throw new Error("ログインし直してください");
      if (bytes) await uploadDrive(token, bytes, verificationRequired);
      if (auth.currentUser?.uid !== uid)
        throw new Error("ログインし直してください");
      // 保存している間に、止めたり、パスワードを変えたりしたかもしれない。始める前の設定で上書きしない。
      const latest = await backupSettings(uid);
      if (!latest?.enabled || latest.password !== settings.password) return;
      await saveBackupSettings(uid, {
        ...latest,
        lastSaved: Date.now(),
        ...(verificationRequired
          ? { verifiedAt: Date.now(), deviceKey: engine.fingerprint().key }
          : {}),
      });
      const destination = driveSession(uid);
      if (verificationRequired && destination && auth.currentUser?.uid === uid)
        await completeBackupSetup(uid, destination.accountId);
    } finally {
      release();
    }
  })();
  run = next.finally(() => {
    run = null;
  });
  return run;
}
export async function restoreDriveBackup(
  uid: string,
  engine: WebCrypto,
  token: string,
  id: string,
  password: string,
) {
  return restoreBackup(uid, engine, await downloadDrive(token, id), password);
}
