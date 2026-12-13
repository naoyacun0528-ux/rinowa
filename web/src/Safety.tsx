import { friendlyMessage } from "./errorText";
import { useEffect, useState } from 'react';
import { WebCrypto } from './crypto';

type Fingerprint = { id: string; key: string; trusted: boolean };
export function Safety({ engine, peer, onBack, onError }: { engine: WebCrypto | null; peer?: string; onBack: () => void; onError: (error: string) => void }) {
  const [devices, setDevices] = useState<Fingerprint[]>([]), [changed, setChanged] = useState(false), [busy, setBusy] = useState(false);
  const mine = engine?.fingerprint();
  useEffect(() => {
    let alive = true;
    if (engine && peer) void engine.devicesOf(peer).then(list => {
      if (!alive) return;
      const storage = `rinowa-known-devices:${mine?.id}:${peer}`;
      const keys = JSON.stringify(list.map(item => `${item.id}:${item.key}`).sort());
      const old = localStorage.getItem(storage); setChanged(!!old && old !== keys); localStorage.setItem(storage, keys); setDevices(list);
    }).catch(e => onError(friendlyMessage(e)));
    return () => { alive = false; };
  }, [engine, peer]);
  const readable = (value: string) => value.match(/.{1,4}/g)?.join(' ') || '';
  return <section className="detail-page"><button className="back" onClick={onBack}>← 戻る</button><h1>安全性の確認</h1><p>対面や電話など、別の経路で端末の番号を読み合わせてください。「確かめた」印は、このブラウザだけに保存されます。</p>{changed && <div className="error">相手の端末または鍵が変わりました。もう一度読み合わせてください。</div>}<h3>この端末</h3><div className="fingerprint-card"><small>{mine?.id}</small><code>{readable(mine?.key || '')}</code></div>{peer && <><h3>相手の端末</h3>{!devices.length && <p>相手の鍵を準備しています。</p>}{devices.map(device => <div className="fingerprint-card" key={device.id}><small>{device.id}</small><code>{readable(device.key)}</code><button disabled={busy} onClick={async () => { if (!engine) return; setBusy(true); try { await engine.trust(peer, device.id, !device.trusted); setDevices(await engine.devicesOf(peer)); } catch (e) { onError(friendlyMessage(e)); } finally { setBusy(false); } }}>{device.trusted ? '確かめた印を取り消す' : '読み合わせて確かめた'}</button></div>)}</>}</section>;
}
