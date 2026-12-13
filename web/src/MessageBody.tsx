import { friendlyMessage } from "./errorText";
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, Download, Play, Share2 } from 'lucide-react';
import { doc, getDoc, getDocFromCache } from 'firebase/firestore';
import { db } from './firebase';
import { base64, digest, fetchMedia, imageMime } from './media';
import { Modal } from './Modal';
import { CallNotice } from './CallNotice';
import { normaliseCloudPayload } from './cloudPayloadCodec';
import { openVideoStream } from './videoStream';
import { originalPhotoType } from './originalPhoto';

export type Envelope = { r?: { id: string; name: string; excerpt: string }; t: string; b?: string; id?: string; k?: string; th?: string; w?: number; h?: number; n?: number; sn?: number; ms?: number; s?: string; v?: boolean; o?: string; sec?: number; oid?: string; ok?: string; om?: string; on?: number };
export function parseEnvelope(value: string): Envelope {
  try { value = normaliseCloudPayload(value); } catch { return { t: 'text', b: 'このメッセージを表示できません' }; }
  try { const parsed = JSON.parse(value); if (['text', 'image', 'video', 'sticker', 'call'].includes(parsed.t)) return parsed; } catch { /* Old text envelopes are plain strings. */ }
  return { t: 'text', b: value };
}
export function MessageBody({ content }: { content: Envelope }) {
  const [url, setUrl] = useState(''), [error, setError] = useState('');
  const [requested, setRequested] = useState(false), [open, setOpen] = useState(false), [zoom, setZoom] = useState(1), [retry, setRetry] = useState(0);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [shareStatus, setShareStatus] = useState('');
  const [forceBlob, setForceBlob] = useState(false);
  const [naturalRatio, setNaturalRatio] = useState<{ key?: string; ratio: number } | null>(null);
  const container = useRef<HTMLDivElement>(null), file = useRef<Blob | null>(null);
  useEffect(() => {
    setRequested(false); setOpen(false); setZoom(1); setControlsVisible(true); setForceBlob(false); setShareStatus(''); file.current = null;
    if (content.t !== 'image') return;
    const element = container.current;
    if (!element || typeof IntersectionObserver === 'undefined') { setRequested(true); return; }
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setRequested(true); observer.disconnect(); } }, { rootMargin: '120px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [content.t, content.id]);
  useEffect(() => {
    let alive = true, objectUrl = '', closeStream: (() => void) | undefined;
    const opening = new AbortController();
    setUrl(''); setError('');
    async function load() {
      let bytes: Uint8Array<ArrayBuffer> | undefined, mime = '';
      if (content.t === 'sticker' && content.s) {
        if (['st_iine', 'st_arigato', 'st_ok', 'st_ukeru', 'st_gomen', 'st_tasukaru', 'st_otsukare', 'st_matteru'].includes(content.s)) {
          if (alive) setUrl(`${import.meta.env.BASE_URL}stickers/${content.s}.png`);
          return;
        }
        const reference = doc(db, 'stickers', content.s);
        const cached = await getDocFromCache(reference).catch(() => null);
        const sticker = (cached?.exists() ? cached : await getDoc(reference)).data();
        if (!sticker?.bytes) throw new Error('スタンプが見つかりません');
        bytes = Uint8Array.from(sticker.bytes.toUint8Array());
        if (await digest(bytes) !== sticker.contentHash) throw new Error('スタンプの内容が一致しません');
        mime = sticker.format?.toLowerCase() === 'png' ? 'image/png' : 'image/webp';
      } else if (['image', 'video'].includes(content.t) && content.id && content.k && requested) {
        if (content.t === 'video') {
          if (!open) return;
          const streaming = forceBlob ? null : await openVideoStream(content.id, content.k, opening.signal);
          if (streaming) { closeStream = streaming.close; if (alive) setUrl(streaming.url); else streaming.close(); return; }
        }
        bytes = await fetchMedia(content.id, content.k); mime = content.t === 'image' ? imageMime(bytes) : 'video/mp4';
      }
      if (bytes && alive) { file.current = new Blob([bytes], { type: mime }); objectUrl = URL.createObjectURL(file.current); setUrl(objectUrl); }
    }
    void load().catch(e => { if (alive) setError(friendlyMessage(e)); });
    return () => { alive = false; opening.abort(); closeStream?.(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [content.t, content.id, content.k, content.s, requested, retry, forceBlob, content.t === 'video' && open]);
  const thumb = content.th ? `data:${content.th.startsWith('UklGR') ? 'image/webp' : content.th.startsWith('iVBOR') ? 'image/png' : 'image/jpeg'};base64,${content.th}` : undefined;
  const mediaKey = content.id || content.th;
  const suppliedRatio = Number(content.w) / Number(content.h);
  const ratio = Math.max(.05, Math.min(20, Number.isFinite(suppliedRatio) && suppliedRatio > 0 ? suppliedRatio : naturalRatio && naturalRatio.key === mediaKey ? naturalRatio.ratio : content.t === 'video' ? 16 / 9 : 1));
  const style = { '--media-ratio': ratio } as CSSProperties;
  const measured = (image: HTMLImageElement) => { if (image.naturalWidth && image.naturalHeight) setNaturalRatio({ key: mediaKey, ratio: image.naturalWidth / image.naturalHeight }); };
  function download(blob: Blob, name: string) {
    const objectUrl = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = objectUrl; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
  }
  async function saveOriginal() {
    try {
      const bytes = await fetchMedia(content.oid!, content.ok!, 'orig');
      const type = originalPhotoType(content.om);
      download(new Blob([bytes], { type: type.mime }), `rinowa-original.${type.extension}`);
    }
    catch (e) { setError(friendlyMessage(e, '元の写真を取得できません')); }
  }
  const filename = content.t === 'video' ? 'rinowa-video.mp4' : `rinowa-photo.${file.current?.type === 'image/webp' ? 'webp' : file.current?.type === 'image/png' ? 'png' : 'jpg'}`;
  async function share() {
    if (!file.current && content.t === 'video' && content.id && content.k) {
      file.current = new Blob([await fetchMedia(content.id, content.k)], { type: 'video/mp4' });
      // ファイルの準備が Safari の操作の有効時間を過ぎることがある。その場合は2回目のタップで共有を開く。
      if (navigator.userActivation && !navigator.userActivation.isActive) { setShareStatus('準備ができました。もう一度共有ボタンを押してください。'); return; }
    }
    setShareStatus('');
    if (!file.current) return;
    const files = [new File([file.current], filename, { type: file.current.type })];
    try { if (navigator.canShare?.({ files })) await navigator.share({ files }); else download(file.current, filename); }
    catch (e) { if (!(e instanceof DOMException && e.name === 'AbortError')) setError('共有できませんでした'); }
  }
  async function saveMedia() {
    try {
      if (!file.current && content.t === 'video' && content.id && content.k) file.current = new Blob([await fetchMedia(content.id, content.k)], { type: 'video/mp4' });
      if (file.current) download(file.current, filename);
    } catch { setError('保存できませんでした'); }
  }
  if (content.t === 'text') return <span>{content.b}</span>;
  if (content.t === 'call') return <CallNotice content={content} outgoing={false}/>;
  if (content.t === 'sticker') return <>{url ? <img className="message-media sticker" src={url} alt="スタンプ"/> : <span>{error || 'スタンプを開いています…'}</span>}</>;
  return <div ref={container} className="media-content" style={style}>
    {error && <div className="media-error" role="status">{error}<button onClick={() => { setError(''); setRequested(true); setRetry(retry + 1); }}>再試行</button></div>}
    {content.t === 'video' ? <button className="video-poster media-frame" style={style} disabled={open && requested && !url && !error} onClick={() => { if (error) setRetry(retry + 1); setError(''); setRequested(true); setControlsVisible(true); setOpen(true); }} aria-label="動画を再生">{thumb && <img src={thumb} alt="動画のサムネイル" onLoad={event => measured(event.currentTarget)}/>}<span className="video-play">{open && requested && !url && !error ? '読込中…' : <Play size={26} fill="currentColor"/>}</span><span className="video-duration">{Math.floor((content.ms || 0) / 60000)}:{String(Math.floor((content.ms || 0) / 1000) % 60).padStart(2, '0')}</span></button> : <button className="photo-open media-frame" style={style} disabled={!url} onClick={() => { setControlsVisible(true); setOpen(true); }} aria-label="写真を開く">{(url || thumb) && <img className="message-media" src={url || thumb} alt="写真" onLoad={event => measured(event.currentTarget)}/>}</button>}
    {content.oid && content.ok && <button className="media-save" onClick={() => void saveOriginal()}>元の写真を保存</button>}
    {open && <Modal title={content.t === 'video' ? '動画' : '写真'} className={`photo-viewer ${controlsVisible ? '' : 'controls-hidden'}`} onClose={() => setOpen(false)}>
      <header className="media-toolbar"><button className="icon-button" onClick={() => setOpen(false)} aria-label={`${content.t === 'video' ? '動画' : '写真'}を閉じる`}><ArrowLeft/></button><strong>{content.t === 'video' ? '動画' : '写真'}</strong></header>
      <div className="photo-viewer-image" role={content.t === 'image' ? 'button' : undefined} tabIndex={content.t === 'image' ? 0 : undefined} aria-label={content.t === 'image' ? '操作ボタンの表示を切り替える' : undefined} onClick={() => { if (content.t === 'image') setControlsVisible(!controlsVisible); }} onKeyDown={event => { if (content.t === 'image' && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setControlsVisible(!controlsVisible); } }}>
        {url ? content.t === 'video' ? <video src={url} controls autoPlay playsInline preload="metadata" onError={() => { if (url.includes("/_media/")) setForceBlob(true); else setError("動画を再生できませんでした"); }}/> : <img src={url} alt="写真" style={{ transform: `scale(${zoom})` }} onDoubleClick={() => setZoom(zoom === 1 ? 2 : 1)}/> : <div className="viewer-loading" role="status">{error || '動画を読み込んでいます…'}{error && <button onClick={() => { setError(''); setRetry(retry + 1); }}>再試行</button>}</div>}
      </div>
      <footer className="viewer-controls">{content.t === 'image' && <label className="viewer-zoom">拡大<input type="range" min="1" max="3" step=".1" value={zoom} onChange={e => setZoom(Number(e.target.value))}/></label>}<div className="viewer-actions"><button className="icon-button" disabled={!url} aria-label={`${content.t === 'video' ? '動画' : '写真'}を共有`} onClick={() => void share().catch(() => setError('共有できませんでした'))}><Share2/></button><button className="icon-button" disabled={!url} aria-label={`${content.t === 'video' ? '動画' : '写真'}を保存`} onClick={() => void saveMedia()}><Download/></button>{content.oid && content.ok && <button className="media-save" onClick={() => void saveOriginal()}>元の写真を保存</button>}</div>{url && error && <p role="status">{error}</p>}{shareStatus && <p role="status">{shareStatus}</p>}</footer>
    </Modal>}
  </div>;
}


export const thumbnail = (bytes: Uint8Array) => base64(bytes);
