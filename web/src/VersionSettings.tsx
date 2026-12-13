import { friendlyMessage } from "./errorText";
import { useState } from 'react';
import { applyWebUpdate, checkWebUpdate } from './appCache';
import { newerRelease, type WebRelease } from './releaseSignal';
declare const __APP_VERSION__: string;

export function VersionSettings({ onBack }: { onBack: () => void }) {
  const [release, setRelease] = useState<WebRelease | null>(null);
  const [busy, setBusy] = useState(false), [status, setStatus] = useState(''), [error, setError] = useState('');
  async function check() {
    setBusy(true); setError(''); setStatus('アップデートを確認しています…'); setRelease(null);
    try {
      const found = await checkWebUpdate();
      if (newerRelease(found.version, __APP_VERSION__)) { setRelease(found); setStatus(`Web ${found.version} にアップデートできます`); }
      else setStatus('最新のバージョンです');
    } catch { setStatus(''); setError('確認できませんでした。通信を確認して、もう一度お試しください。'); }
    finally { setBusy(false); }
  }
  async function apply() {
    if (!release) return;
    setBusy(true); setError(''); setStatus('アップデートを準備しています…');
    try { await applyWebUpdate(release); }
    catch (e) { setStatus(''); setError(friendlyMessage(e, 'アップデートできませんでした')); setBusy(false); }
  }
  return <section className="detail-page version-settings">
    <button className="back" disabled={busy} onClick={onBack}>← 戻る</button>
    <h1>バージョン</h1>
    <div className="info-card"><span>現在のバージョン</span><strong>Web {__APP_VERSION__}</strong></div>
    <button className="row-button" disabled={busy} onClick={() => void check()}>アップデートを確認</button>
    {status && <p role="status">{status}</p>}
    {error && <p role="alert">{error}</p>}
    {release && <><button className="primary wide" disabled={busy} onClick={() => void apply()}>アップデートする</button><p className="version-hint">画面を開き直して、新しいバージョンに切り替えます。</p></>}
    <p className="version-hint">新版は自動で準備され、次に開き直したときに反映されます。</p>
  </section>;
}
