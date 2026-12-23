import { documentId, limit, onSnapshot, orderBy, query, startAfter, type DocumentData, type Query, type QueryDocumentSnapshot } from 'firebase/firestore';
export type PageState = { loading: boolean; more: boolean; error: boolean };
type Row = QueryDocumentSnapshot<DocumentData>;
type Slot = { rows: Row[]; ready: boolean; failed: boolean; stop: () => void; generation: number };
export function observeCursorPages(base: Query<DocumentData>, timestamp: string, receive: (rows: Row[]) => void, state: (value: PageState) => void, failure: (error: Error, attempt: number) => void, size = 200) {
  const slots: Slot[] = [];
  let alive = true, generation = 0, attempts = 0, again: ReturnType<typeof setTimeout> | undefined;
  const time = (row: Row) => row.data({ serverTimestamps: 'estimate' })[timestamp]?.toMillis?.() || 0;
  const boundary = (row?: Row) => row ? `${row.id}:${time(row)}` : '';
  function publish() {
    if (!alive) return;
    state({ loading: slots.some(slot => !slot.ready && !slot.failed), error: slots.some(slot => slot.failed), more: slots.at(-1)?.rows.length === size });
    // ページの境目が動いて差し替えている間も、表示中の履歴は残す。
    if (slots.some(slot => !slot.ready)) return;
    const unique = new Map(slots.flatMap(slot => slot.rows).map(row => [row.id, row]));
    receive([...unique.values()].sort((a, b) => time(b) - time(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)));
  }
  function attach(index: number) {
    const previous = slots[index]; previous?.stop();
    const token = ++generation;
    const slot: Slot = { rows: previous?.rows || [], ready: false, failed: previous?.failed ?? false, stop: () => {}, generation: token };
    slots[index] = slot;
    const cursor = index ? slots[index - 1].rows.at(-1) : undefined;
    const constraints = [orderBy(timestamp, 'desc'), orderBy(documentId(), 'desc')];
    const source = cursor ? query(base, ...constraints, startAfter(cursor), limit(size)) : query(base, ...constraints, limit(size));
    slot.stop = onSnapshot(source, { includeMetadataChanges: true }, result => {
      if (!alive || slots[index]?.generation !== token) return;
      const before = boundary(slot.rows.at(-1));
      slot.rows = result.docs; slot.ready = true;
      // つながったと数えるのは、サーバーが答えたときだけ。つなぎ直すとまず保存分が返り、それで失敗を消すと、
      // 断られ続けている間、再読み込みのボタンが点滅する。
      if (!result.metadata.fromCache) { slot.failed = false; attempts = 0; }
      if (index + 1 < slots.length && before !== boundary(slot.rows.at(-1))) {
        if (slot.rows.length < size) { slots.splice(index + 1).forEach(tail => tail.stop()); }
        else {
          // 後ろの位置は、どれも手前の差し替えに依存する。
          for (const tail of slots.slice(index + 1)) { tail.stop(); tail.generation = ++generation; tail.ready = false; tail.failed = false; }
          attach(index + 1);
        }
      } else if (index + 1 < slots.length && !slots[index + 1].ready && !slots[index + 1].failed) attach(index + 1);
      publish();
    }, error => { if (alive && slots[index]?.generation === token) { slot.failed = true; failure(error, ++attempts); publish(); clearTimeout(again); again = setTimeout(retry, Math.min(60000, 1000 * 2 ** attempts)); } });
    publish();
  }
  // 切れた購読は自分では戻らない。押されるのを待たずにつなぎ直す。
  function retry() { clearTimeout(again); const index = slots.findIndex(slot => slot.failed); if (alive && index >= 0) attach(index); }
  attach(0);
  return {
    more() { const last = slots.at(-1); if (alive && last?.ready && !slots.some(slot => slot.failed || !slot.ready) && last.rows.length === size) attach(slots.length); },
    retry,
    close() { alive = false; clearTimeout(again); slots.forEach(slot => slot.stop()); },
  };
}
