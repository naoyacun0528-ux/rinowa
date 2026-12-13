export type IceLease = { iceServers: RTCIceServer[]; expiresAt: number; refreshAt: number };
export function iceLease(value: { iceServers: RTCIceServer[]; expiresIn?: number; expiresAt?: number }, began = Date.now()): IceLease {
  const seconds = value.expiresIn ?? ((value.expiresAt || 0) - Math.floor(Date.now() / 1000));
  if (!Array.isArray(value.iceServers) || !Number.isFinite(seconds) || seconds <= 0 || seconds > 172800) throw Error('中継サーバーの期限を確認できません');
  const duration = seconds * 1000;
  return { iceServers: value.iceServers, expiresAt: began + duration, refreshAt: began + duration - Math.min(120000, duration / 3) };
}
/** 申し出を出すのは発信側だけ。受信側の設定は、申し出がぶつからない形で更新する。 */
export function renewIceDuringCall(pc: RTCPeerConnection, initial: IceLease, load: () => Promise<IceLease>, caller: boolean, prepareRestart: () => Promise<() => Promise<void>>) {
  let lease = initial, stopped = false, busy = false, pendingRestart = false;
  let pendingSend: (() => Promise<void>) | undefined;
  let timer: ReturnType<typeof setTimeout>;
  const alive = () => !stopped && pc.signalingState !== 'closed';
  const schedule = (delay: number) => { clearTimeout(timer); if (alive()) timer = setTimeout(() => void tick(), Math.max(1000, delay)); };
  async function tick() {
    if (!alive() || busy) return;
    if (!pendingRestart && Date.now() < lease.refreshAt) { schedule(lease.refreshAt - Date.now()); return; }
    busy = true;
    try {
      if (!pendingRestart) {
        const next = await load();
        if (!alive()) return;
        if (!next.iceServers.some(server => (Array.isArray(server.urls) ? server.urls : [server.urls]).some(url => /^turns?:/.test(url)))) throw Error('Relay temporarily unavailable');
        pc.setConfiguration({ ...pc.getConfiguration(), iceServers: next.iceServers });
        lease = next; pendingRestart = caller;
      }
      if (pendingRestart && !pendingSend && pc.signalingState === 'stable') pendingSend = await prepareRestart();
      // 合図の書き込みが失敗したら、have-local-offer の状態でも同じ申し出をやり直す。
      if (pendingSend && alive()) { await pendingSend(); pendingSend = undefined; pendingRestart = false; }
      schedule(pendingRestart ? 5000 : lease.refreshAt - Date.now());
    } catch { schedule(15000); } // 更新が一時的にできなくても、つながっている接続はそのまま使う。
    finally { busy = false; }
  }
  const resume = () => { if (document.visibilityState === 'visible') void tick(); };
  document.addEventListener('visibilitychange', resume); window.addEventListener('online', resume); window.addEventListener('pageshow', resume);
  schedule(lease.refreshAt - Date.now());
  return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', resume); window.removeEventListener('online', resume); window.removeEventListener('pageshow', resume); };
}
