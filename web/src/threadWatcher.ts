import type { User } from "firebase/auth";
import {
  collection,
  doc,
  getDocsFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  type DocumentData,
  type QuerySnapshot,
} from "firebase/firestore";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { displayError, type Chat, type Message } from "./appModel";
import type { WebCrypto } from "./crypto";
import { db } from "./firebase";
import { loadArchive } from "./localArchive";
import { parseEnvelope, type Envelope } from "./MessageBody";
import { updateOutbox, type OutgoingMessage } from "./outbox";
import { keepListening } from "./resilience";
import { advanceReadReceipt, mergeReadPositions } from "./readReceipt";
import {
  loadReadPositions,
  loadThread,
  saveReadPositions,
  saveThread,
} from "./threadCache";

/** 会話を開いた時点の既読の位置。ここより新しいものに「ここから未読」を出す。 */
export type ReadBoundary = {
  owner: string;
  conversation: string;
  through: number;
  openedAt: number;
};

type Setter<T> = Dispatch<SetStateAction<T>>;

/**
 * 開いている会話のメッセージと既読を見張り、読める形にして画面へ渡す。
 *
 * 手元の控えをまず出し、サーバーの更新・鍵の到着・復元のたびに描き直す。読めたものは控えに残し、
 * 一番新しく読めたものまで既読を進める。戻り値で見張りを止める。
 */
export function watchThread({
  current,
  user,
  cryptoEngine,
  messageLimit,
  page,
  entryReadBaseline,
  decrypted,
  activeOwner,
  setMessageView,
  setReadView,
  setEntryRead,
  setOutbox,
  setError,
}: {
  current: Chat;
  user: User;
  cryptoEngine: WebCrypto | null;
  messageLimit: number;
  page: string;
  entryReadBaseline: MutableRefObject<ReadBoundary | null>;
  decrypted: MutableRefObject<Map<string, { ciphertext: string; content: Envelope }>>;
  activeOwner: MutableRefObject<string | undefined>;
  setMessageView: Setter<{ conversation: string; rows: Message[] } | null>;
  setReadView: Setter<{ conversation: string; values: Record<string, number> } | null>;
  setEntryRead: Setter<Omit<ReadBoundary, "owner"> | null>;
  setOutbox: Setter<OutgoingMessage[]>;
  setError: Setter<string>;
}): () => void {
  const reference = doc(db, "conversations", current.id);
  let alive = true,
    generation = 0,
    warmed = false,
    rendering = false,
    again = false,
    readThrough = 0;
  const previousBoundary =
    entryReadBaseline.current?.owner === user.uid &&
    entryReadBaseline.current.conversation === current.id
      ? entryReadBaseline.current
      : null;
  const openedAt = previousBoundary?.openedAt || Date.now();
  let baselineReady = !!previousBoundary;
  let latest: Message[] = [],
    cachedRows: Message[] = [],
    receivedSnapshot = false;
  let archive = loadArchive(user.uid).catch(() => []);
  let receiptPositions: Record<string, number> = {};
  const receiptHydrated = loadReadPositions(user.uid, current.id)
    .then((saved) => {
      if (!alive) return;
      receiptPositions = mergeReadPositions(saved, receiptPositions);
      setReadView({ conversation: current.id, values: receiptPositions });
    })
    .catch(() => {});
  const hydrated = Promise.all([
    loadThread(user.uid, current.id),
    receiptHydrated,
  ])
    .then(([rows]) => {
      if (!alive) return;
      cachedRows = rows;
      for (const row of rows)
        if (row.ciphertext && row.content)
          decrypted.current.set(`${current.id}:${row.id}`, {
            ciphertext: row.ciphertext,
            content: row.content,
          });
      if (rows.length && !latest.length)
        setMessageView({ conversation: current.id, rows });
    })
    .catch(() => {});
  // 1回の切断は黙ってつなぎ直す。続くときだけ知らせる。
  const report = (label: string) => (e: Error, attempt: number) => {
    if (alive && attempt > 1) setError(`${label}${displayError(e)}`);
  };
  const unsubscribeReads = keepListening((connected, failed) => onSnapshot(
    collection(reference, "reads"),
    { includeMetadataChanges: true },
    (result) => {
      connected();
      if (!alive) return;
      const values = Object.fromEntries(
        result.docs.map((item) => [
          item.id,
          item.data().lastReadAt?.toMillis?.() || 0,
        ]),
      );
      receiptPositions = mergeReadPositions(receiptPositions, values);
      setReadView({ conversation: current.id, values: receiptPositions });
      const confirmed = Object.fromEntries(
        result.docs
          .filter(
            (item) =>
              !item.metadata.hasPendingWrites &&
              item.id !== user.uid &&
              current.members.includes(item.id),
          )
          .map((item) => [item.id, values[item.id]]),
      );
      void saveReadPositions(user.uid, current.id, confirmed).catch(() => {});
      // 古い既読の記録で、いま読んだ会話を未読に戻さない。
      // この基準のために、手元のメッセージの表示を待たせない。
      if (
        !baselineReady &&
        (!result.metadata.fromCache ||
          (!navigator.onLine && Object.hasOwn(values, user.uid)))
      ) {
        baselineReady = true;
        const boundary = {
          owner: user.uid,
          conversation: current.id,
          through: values[user.uid] || 0,
          openedAt,
        };
        entryReadBaseline.current = boundary;
        setEntryRead(boundary);
        void render();
      }
    },
    failed,
  ), report(""));
  const performRender = async () => {
    await hydrated;
    if (!alive || !receivedSnapshot) return;
    const token = ++generation;
    const rows = latest.map((row) => ({ ...row }));
    // SDK の途中の結果を出す前に、読める行はすべて読める状態にする。
    // そうしないと、後ろの行が処理されるまで一瞬「読み込み中」に戻る。
    for (const row of rows) {
      const cached = decrypted.current.get(`${current.id}:${row.id}`);
      if (!row.retracted && cached && cached.ciphertext === row.ciphertext)
        row.content = cached.content;
    }
    try {
      const restored = await archive;
      for (const entry of restored.filter(
        (entry) => entry.c === current.id,
      )) {
        const row = rows.find((row) => row.id === entry.m);
        if (row && !row.retracted) row.content = parseEnvelope(entry.e);
        else if (!row)
          rows.push({
            id: entry.m,
            senderId: entry.s,
            kind: "restored",
            sentAt: entry.t,
            content: parseEnvelope(entry.e),
          });
      }
      rows.sort((a, b) => a.sentAt - b.sentAt);
      if (cryptoEngine) {
        let openedCount = 0;
        for (const row of [...rows].reverse())
          if (row.kind === "enc" && row.ciphertext && !row.retracted) {
            const key = `${current.id}:${row.id}`;
            if (row.content) continue;
            if (!alive || token !== generation) return;
            const result = await cryptoEngine.decryptStatus(
              current.id,
              row.senderId,
              row.ciphertext,
            );
            if (
              !alive ||
              activeOwner.current !== user.uid ||
              token !== generation
            )
              return;
            if (result.plaintext !== null) {
              row.content = parseEnvelope(result.plaintext);
              decrypted.current.set(key, {
                ciphertext: row.ciphertext,
                content: row.content,
              });
            }
            row.missingKey = !row.content && result.problem === "missing-key";
            row.unreadable = !row.content && result.problem === "invalid-message";
            if (
              result.plaintext !== null &&
              (++openedCount === 1 || openedCount % 20 === 0) &&
              alive &&
              token === generation
            )
              setMessageView({
                conversation: current.id,
                rows: rows.map((row) => ({ ...row })),
              });
          }
        if (rows.some((row) => row.missingKey && !row.content)) {
          cryptoEngine.requestMissingKeys();
          // 古い履歴の鍵を取りに行く前に、読める新しいメッセージを先に出す。
          if (alive && token === generation)
            setMessageView({
              conversation: current.id,
              rows: rows.map((row) => ({ ...row })),
            });
          void cryptoEngine.receive().catch(() => {});
        }
      }
      if (alive && token === generation) {
        setMessageView({ conversation: current.id, rows });
        void saveThread(
          user.uid,
          current.id,
          rows.filter((row) => !row.localWrite),
        ).catch(() => {});
        if (cryptoEngine && !warmed) {
          warmed = true;
          void cryptoEngine
            .prepareRoom(current.id, current.members)
            .catch(() => {});
        }
        const confirmed = rows
          .filter((row) => !row.localWrite && row.sentAt > 0)
          .map((row) => row.id);
        setOutbox((previous) =>
          previous.filter(
            (row) =>
              row.notificationPending ||
              row.conversation !== current.id ||
              !confirmed.includes(row.id),
          ),
        );
        if (confirmed.length)
          void updateOutbox(user.uid, (previous) =>
            previous.filter(
              (row) =>
                row.notificationPending ||
                row.conversation !== current.id ||
                !confirmed.includes(row.id),
            ),
          ).catch(() => setError("送信済みの状態を保存できませんでした"));
        const readable = rows
          .filter(
            (row) =>
              !row.retracted &&
              !row.localWrite &&
              (row.content || row.kind === "text"),
          )
          .at(-1);
        if (
          baselineReady &&
          document.visibilityState === "visible" &&
          page === "chats" &&
          readable?.sentAt &&
          readable.sentAt > readThrough
        ) {
          readThrough = readable.sentAt;
          const receipt = doc(reference, "reads", user.uid);
          const through = readable.sentAt;
          void advanceReadReceipt(receipt, through).catch(() => {
            if (readThrough === through) readThrough = 0;
          });
        }
      }
    } catch (e) {
      if (alive) setError(displayError(e));
    }
  };
  const render = async () => {
    if (rendering) {
      again = true;
      return;
    }
    rendering = true;
    try {
      do {
        again = false;
        await performRender();
      } while (alive && again);
    } finally {
      rendering = false;
    }
  };
  const messageQuery = query(
    collection(reference, "messages"),
    orderBy("sentAt", "desc"),
    limit(messageLimit),
  );
  let revision = 0,
    waking = false;
  const acceptRows = (result: QuerySnapshot<DocumentData>) => {
    // 手元が空でも、サーバーの履歴が空とは限らない。
    if (result.empty && result.metadata.fromCache) return;
    receivedSnapshot = true;
    revision++;
    const incoming = result.docs
      .filter((snapshot) => snapshot.data().kind === "enc")
      .map((snapshot) => {
        const d = snapshot.data();
        return {
          id: snapshot.id,
          senderId: d.senderId || "",
          kind: d.kind || "",
          ciphertext: d.ciphertext,
          text: d.text,
          sentAt: d.sentAt?.toMillis?.() || 0,
          localWrite: snapshot.metadata.hasPendingWrites,
          reactions: d.reactions || {},
          retracted: "retractedAt" in d,
          retractedSeenBy: d.retractedSeenBy,
          replyToId: d.replyToId,
          replyToName: d.replyToName,
        } as Message;
      })
      .reverse();
    // 手元の途中の結果で、完全なキャッシュを置き換えない。
    latest = result.metadata.fromCache
      ? [
          ...new Map(
            [...cachedRows, ...latest, ...incoming].map((row) => [
              row.id,
              row,
            ]),
          ).values(),
        ].sort((a, b) => a.sentAt - b.sentAt)
      : incoming;
    void render();
  };
  // 保存分から届いた結果が、サーバーの確かな結果に変わった知らせも受ける。受けないと、
  // まだ1通もない会話を開き直したとき、「空で確定した」と分からず、読み込み中のままになる。
  const unsubscribe = keepListening(
    (connected, failed) =>
      onSnapshot(
        messageQuery,
        { includeMetadataChanges: true },
        (result) => {
          connected();
          acceptRows(result);
        },
        failed,
      ),
    report("メッセージ: "),
  );
  const restored = (event: Event) => {
    if (event.type === "rinowa-archive-restored")
      archive = loadArchive(user.uid).catch(() => []);
    void render();
  };
  const wake = () => {
    if (document.visibilityState !== "visible" || waking) return;
    waking = true;
    const before = revision;
    void Promise.allSettled([
      getDocsFromServer(messageQuery).then((rows) => {
        if (alive && before === revision) acceptRows(rows);
      }),
      cryptoEngine?.receive().then(() => {
        if (alive) void render();
      }),
    ]).finally(() => {
      waking = false;
    });
  };
  // 読めない行がある間、鍵が届いたかを見に行く。新着は購読で来るので、会話は読み直さない。
  // ずっと読めない行もあるので、間隔は3秒から1分まで広げる。
  let retryAt = 0,
    retryWait = 3000;
  const retry = window.setInterval(() => {
    if (document.visibilityState !== "visible" || !cryptoEngine) return;
    const locked = latest.some(
      (row) =>
        row.kind === "enc" &&
        !row.retracted &&
        !decrypted.current.has(`${current.id}:${row.id}`),
    );
    if (!locked) {
      retryAt = 0;
      retryWait = 3000;
      return;
    }
    if (Date.now() < retryAt) return;
    retryAt = Date.now() + retryWait;
    retryWait = Math.min(retryWait * 2, 60000);
    void cryptoEngine
      .receive()
      .then(() => {
        if (alive) void render();
      })
      .catch(() => {});
  }, 3000);
  for (const event of [
    "rinowa-archive-restored",
    "rinowa-history-synced",
    "rinowa-room-keys",
  ])
    window.addEventListener(event, restored);
  for (const event of ["pageshow", "online", "rinowa-push-received"])
    window.addEventListener(event, wake);
  document.addEventListener("visibilitychange", wake);
  return () => {
    alive = false;
    generation++;
    clearInterval(retry);
    unsubscribe();
    unsubscribeReads();
    for (const event of [
      "rinowa-archive-restored",
      "rinowa-history-synced",
      "rinowa-room-keys",
    ])
      window.removeEventListener(event, restored);
    for (const event of ["pageshow", "online", "rinowa-push-received"])
      window.removeEventListener(event, wake);
    document.removeEventListener("visibilitychange", wake);
  };
}
