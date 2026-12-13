/** ストア名・版は呼び出し元の既存スキーマを使う。接続は利用後に呼び出し元が閉じる。 */
export function openDatabase(
  name: string,
  version: number,
  stores: readonly string[],
  migrate?: (
    database: IDBDatabase,
    transaction: IDBTransaction,
    oldVersion: number,
  ) => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const request = indexedDB.open(name, version);
    request.onupgradeneeded = (event) => {
      for (const store of stores) {
        if (!request.result.objectStoreNames.contains(store))
          request.result.createObjectStore(store);
      }
      migrate?.(request.result, request.transaction!, event.oldVersion);
    };
    request.onerror = () => {
      settled = true;
      reject(request.error);
    };
    request.onblocked = () => {
      settled = true;
      reject(new Error("別の画面を閉じてから、もう一度お試しください"));
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      // blocked後に接続が開いても、呼び出し元には渡せないので残さない。
      if (settled) database.close();
      else {
        settled = true;
        resolve(database);
      }
    };
  });
}

/** 個々の要求のsuccessではなく、トランザクション全体のcommit後に成功を返す。 */
export function databaseTransaction<T = void>(
  database: IDBDatabase,
  stores: string | string[],
  mode: IDBTransactionMode,
  start: (transaction: IDBTransaction, result: (value: T) => void) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(stores, mode);
    let result: T;
    let failure: unknown;
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () =>
      reject(
        failure ||
          transaction.error ||
          new DOMException("保存を取り消しました", "AbortError"),
      );
    transaction.onerror = () => {
      failure ||= transaction.error;
      // 途中の失敗をpreventDefaultした呼び出し元がいても、部分的な保存にしない。
      try {
        transaction.abort();
      } catch {
        /* 既に終了したトランザクションには操作できない。 */
      }
    };
    try {
      start(transaction, (value) => {
        result = value;
      });
    } catch (error) {
      failure = error;
      try {
        transaction.abort();
      } catch {
        /* 同期的に失敗し、既に閉じている場合。 */
      }
      reject(error);
    }
  });
}

export function readRecord<T>(
  database: IDBDatabase,
  store: string,
  key: IDBValidKey,
): Promise<T | undefined> {
  return databaseTransaction<T | undefined>(
    database,
    store,
    "readonly",
    (transaction, result) => {
      const request = transaction.objectStore(store).get(key);
      request.onsuccess = () => result(request.result as T | undefined);
    },
  );
}

/** 読み取り→暗号化→保存の間に同じ所有者の更新を割り込ませない。失敗後も次の処理は実行する。 */
export function serialQueue() {
  const pending = new Map<string, Promise<unknown>>();
  return function serial<T>(
    key: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = pending.get(key);
    const next = (
      previous ? previous.catch(() => undefined) : Promise.resolve()
    ).then(async (): Promise<T> => {
      // 同じブラウザ内の別タブにも同じ境界を適用する。
      return typeof navigator !== "undefined" && navigator.locks
        ? await navigator.locks.request(`rinowa-storage:${key}`, operation)
        : operation();
    });
    pending.set(key, next);
    void next
      .finally(() => {
        if (pending.get(key) === next) pending.delete(key);
      })
      .catch(() => {
        /* 元のnextで呼び出し元へ失敗を返す。 */
      });
    return next;
  };
}
