/** 旧版が新形式を整理しない命名。旧書庫は利用者が確認するまで残す。 */
export const backupName = (at: number) => `rinowa-v1-${at}.backup`;
export const isBackupName = (name: string) => /^rinowa-(v1-)?\d+\.backup$/.test(name);
export function staleBackups<T extends { id: string; name: string; modifiedTime: string }>(items: T[]): T[] {
  const current = items.filter(item => /^rinowa-v1-\d+\.backup$/.test(item.name))
    .sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime));
  const retained = new Set(current.slice(0, 3).map(item => item.id));
  const days = new Set<number>();
  for (const item of current) {
    const time = Date.parse(item.modifiedTime);
    // 日付が読めないものは削除の根拠にしない。
    if (!Number.isFinite(time)) { retained.add(item.id); continue; }
    const day = Math.floor(time / 86400000);
    if (days.size < 7 && !days.has(day)) { days.add(day); retained.add(item.id); }
  }
  return current.filter(item => !retained.has(item.id));
}
