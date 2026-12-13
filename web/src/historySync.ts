// ここは受け渡しの枠だけ。暗号化と鍵の書き出し・取り込みは
// matrix-sdk-crypto が行う。鍵やメッセージの中身はアカウント設定に書かない。
export const HISTORY_EVENT = 'blog.nextlab.rinowa.history.v1';
export const HISTORY_KIND = 'history-sync-v1';
export const HISTORY_CHUNK = 35000;
export const HISTORY_LIMIT = 256;
export class HistoryParts {
  private transfers = new Map<string, { total: number; password: string; parts: Map<number, string> }>();
  clear() { this.transfers.clear(); }
  accept(value: Record<string, unknown>, request: string): { file: string; password: string } | null {
    if (value.request !== request || typeof value.transfer !== 'string' || !value.transfer.length || value.transfer.length > 100 ||
      !Number.isInteger(value.index) || !Number.isInteger(value.total) || Number(value.total) < 1 ||
      Number(value.total) > HISTORY_LIMIT || Number(value.index) < 0 || Number(value.index) >= Number(value.total) ||
      typeof value.part !== 'string' || value.part.length > HISTORY_CHUNK ||
      typeof value.password !== 'string' || value.password.length !== 64) return null;
    let transfer = this.transfers.get(value.transfer);
    if (!transfer) {
      if (this.transfers.size >= 3) this.transfers.delete(this.transfers.keys().next().value!);
      transfer = { total: Number(value.total), password: value.password, parts: new Map() };
      this.transfers.set(value.transfer, transfer);
    }
    if (transfer.total !== value.total || transfer.password !== value.password) return null;
    if (transfer.parts.has(Number(value.index)) && transfer.parts.get(Number(value.index)) !== value.part) { this.transfers.delete(value.transfer); return null; }
    transfer.parts.set(Number(value.index), value.part);
    if (transfer.parts.size !== transfer.total) return null;
    this.transfers.delete(value.transfer);
    return { file: Array.from({ length: transfer.total }, (_, i) => transfer.parts.get(i)!).join(''), password: transfer.password };
  }
}
