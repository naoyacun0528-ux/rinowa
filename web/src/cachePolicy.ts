export const RECENT_THREAD_MESSAGES = 60;
export const THREAD_BYTE_LIMIT = 4 * 1024 * 1024;
export const THREAD_COUNT_LIMIT = 32;
export const THREAD_TOTAL_BYTES = 32 * 1024 * 1024;
export const MEDIA_ENTRY_BYTES = 32 * 1024 * 1024;
export function mediaCacheBudget(quota?: number, usage?: number) {
  const mb = 1024 * 1024;
  if (quota === undefined || usage === undefined || !Number.isFinite(quota) || !Number.isFinite(usage)) return 8 * mb;
  if (quota <= 0) return 0;
  const free = Math.max(0, quota - Math.max(0, usage));
  const reserve = Math.min(1024 * mb, quota * .1);
  return Math.floor(Math.max(0, Math.min(200 * mb, quota * .01, (free - reserve) * .05)));
}

/** 読める最新の行を使い回す。送信待ちの書き込みで、確定した履歴を置き換えない。 */
export function recentThreadRows<T extends { sentAt: number; content?: unknown; kind: string; retracted?: boolean; localWrite?: boolean }>(rows: T[]) {
  return rows.filter(row => !row.localWrite && row.sentAt > 0 && (row.content || row.kind === 'text' || row.retracted))
    .sort((a, b) => a.sentAt - b.sentAt).slice(-RECENT_THREAD_MESSAGES);
}
