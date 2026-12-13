import type { ArchiveEntry } from "./localArchive";

// 不正な1件を飛ばして「復元成功」にしない。書庫の識別子と時刻を全件検査する。
export function validArchiveIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 1500 &&
    !/[\x00-\x1f\x7f/]/.test(value)
  );
}
export function validArchiveEntries(
  entries: unknown,
): entries is ArchiveEntry[] {
  if (!Array.isArray(entries) || entries.length > 200000) return false;
  const seen = new Set<string>();
  for (const entry of entries) {
    if (
      !entry ||
      !validArchiveIdentifier(entry.c) ||
      !validArchiveIdentifier(entry.m) ||
      !validArchiveIdentifier(entry.s) ||
      typeof entry.e !== "string" ||
      !Number.isSafeInteger(entry.t) ||
      entry.t < 0
    )
      return false;
    const id = JSON.stringify([entry.c, entry.m]);
    if (seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}
