import {
  openDatabase,
  readRecord,
  databaseTransaction,
  serialQueue,
} from "./indexedDb";
import { assertActiveOwner } from "./accountStorage";
import type { Envelope } from "./MessageBody";

export type OutgoingMessage = {
  id: string;
  owner: string;
  conversation: string;
  members: string[];
  content: Envelope;
  sentAt: number;
  ciphertext?: string;
  replyToId?: string;
  replyToName?: string;
  delivery: "sending" | "failed";
  acknowledgedAt?: number;
  notificationPending?: boolean;
  /** 相手に知らせない（通話の記録）。 */
  silent?: boolean;
  /** やり直しても通らない失敗。自動では送り直さない。 */
  refused?: boolean;
};

function open() {
  return openDatabase("rinowa-outbox", 1, ["messages"]);
}
type Sealed = {
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  bytes: ArrayBuffer;
};
async function get(
  database: IDBDatabase,
  owner: string,
): Promise<Sealed | undefined> {
  return readRecord<Sealed>(database, "messages", owner);
}
async function read(
  database: IDBDatabase,
  owner: string,
): Promise<OutgoingMessage[]> {
  const record = await get(database, owner);
  if (!record) return [];
  const bytes = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: record.iv,
      additionalData: new TextEncoder().encode(owner),
    },
    record.key,
    record.bytes,
  );
  return JSON.parse(new TextDecoder().decode(bytes));
}
export async function loadOutbox(owner: string) {
  const database = await open();
  try {
    return await read(database, owner);
  } finally {
    database.close();
  }
}
const serialize = serialQueue();
// 変更を一つずつ行い、同時に送っても互いの記録を上書きしないようにする。
export function updateOutbox(
  owner: string,
  change: (messages: OutgoingMessage[]) => OutgoingMessage[],
) {
  return serialize(`outbox:${owner}`, async () => {
    const database = await open();
    try {
      const messages = change(await read(database, owner));
      const key =
        (await get(database, owner))?.key ||
        (await crypto.subtle.generateKey(
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"],
        ));
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const bytes = await crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv,
          additionalData: new TextEncoder().encode(owner),
        },
        key,
        new TextEncoder().encode(JSON.stringify(messages)),
      );
      await databaseTransaction(
        database,
        "messages",
        "readwrite",
        (transaction) => {
          assertActiveOwner(owner);
          transaction.objectStore("messages").put({ key, iv, bytes }, owner);
        },
      );
    } finally {
      database.close();
    }
  });
}
