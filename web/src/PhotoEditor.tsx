import { friendlyMessage } from "./errorText";
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, RotateCw, Undo2 } from 'lucide-react';
import { Modal } from './Modal';

export function PhotoEditor({ file, title = '写真を送信', square = false, allowOriginal = false, busy = false, confirmLabel = '送信', progress, onCancel, onClose, onConfirm }: {
  file: File; title?: string; square?: boolean; allowOriginal?: boolean; busy?: boolean; confirmLabel?: string;
  progress?: { label: string; percent: number } | null; onCancel?: () => void;
  onClose: () => void; onConfirm: (edited: Blob, original: boolean) => Promise<void>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null), source = useRef<ImageBitmap | null>(null);
  const [ready, setReady] = useState(false), [turns, setTurns] = useState(0), [ratio, setRatio] = useState(square ? '1' : 'original');
  const [zoom, setZoom] = useState(1), [x, setX] = useState(.5), [y, setY] = useState(.5), [original, setOriginal] = useState(false);
  const [error, setError] = useState(''), [saving, setSaving] = useState(false);
  useEffect(() => {
    let alive = true;
    void createImageBitmap(file, { imageOrientation: 'from-image' }).then(bitmap => {
      if (alive) { source.current = bitmap; setReady(true); } else bitmap.close();
    }).catch(() => { if (alive) setError('この写真を読み込めません'); });
    return () => { alive = false; source.current?.close(); source.current = null; };
  }, [file]);
  useEffect(() => {
    const bitmap = source.current, output = canvas.current;
    if (!bitmap || !output || !ready) return;
    const turned = turns % 2 !== 0, w = turned ? bitmap.height : bitmap.width, h = turned ? bitmap.width : bitmap.height;
    const aspect = ratio === 'original' ? w / h : Number(ratio);
    let cropW = Math.min(w, h * aspect) / zoom, cropH = cropW / aspect;
    const scale = Math.min(1, 2048 / Math.max(cropW, cropH));
    output.width = Math.max(1, Math.round(cropW * scale)); output.height = Math.max(1, Math.round(cropH * scale));
    const context = output.getContext('2d')!;
    context.clearRect(0, 0, output.width, output.height);
    context.scale(scale, scale);
    context.translate(-(w - cropW) * x, -(h - cropH) * y);
    context.translate(w / 2, h / 2); context.rotate(turns * Math.PI / 2);
    context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  }, [ready, turns, ratio, zoom, x, y]);
  const disabled = busy || saving;
  const reset = () => { setTurns(0); setRatio(square ? '1' : 'original'); setZoom(1); setX(.5); setY(.5); };
  async function confirm() {
    if (!canvas.current || disabled) return;
    setSaving(true); setError('');
    try {
      const blob = await new Promise<Blob>((resolve, reject) => canvas.current!.toBlob(blob => blob ? resolve(blob) : reject(new Error('写真を編集できません')), 'image/png'));
      await onConfirm(blob, original);
    } catch (e) { setError(friendlyMessage(e)); }
    finally { setSaving(false); }
  }
  return <Modal title={title} onClose={() => { if (!disabled) onClose(); }}>
    <header className="media-toolbar"><button className="icon-button" disabled={disabled} onClick={onClose} aria-label="閉じる"><ArrowLeft/></button><strong>{title}</strong><button className="primary" disabled={!ready || disabled} onClick={() => void confirm()}>{disabled ? '処理中…' : confirmLabel}</button></header>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="photo-editor-preview"><canvas ref={canvas} aria-label="編集後の写真"/></div>
    <div className="photo-editor-controls"><div className="editor-actions"><button disabled={disabled} onClick={() => setTurns((turns + 1) % 4)}><RotateCw size={18}/>回転</button><button disabled={disabled} onClick={reset}><Undo2 size={18}/>元に戻す</button>{!square && <label>切り抜き<select aria-label="切り抜き" disabled={disabled} value={ratio} onChange={e => { setRatio(e.target.value); setZoom(1); setX(.5); setY(.5); }}><option value="original">元の比率</option><option value="1">正方形</option><option value="1.3333333333">4:3</option><option value="0.75">3:4</option><option value="1.7777777778">16:9</option></select></label>}</div>
    {progress && <div className="media-progress" role="status"><span>{progress.label} {progress.percent}%</span><progress max="100" value={progress.percent}/><button type="button" onClick={onCancel}>キャンセル</button></div>}
    <label>拡大<input type="range" aria-label="拡大" min="1" max="3" step=".01" value={zoom} disabled={disabled} onChange={e => setZoom(Number(e.target.value))}/></label>
    <label>左右の位置<input type="range" aria-label="左右の位置" min="0" max="1" step=".01" value={x} disabled={disabled} onChange={e => setX(Number(e.target.value))}/></label>
    <label>上下の位置<input type="range" aria-label="上下の位置" min="0" max="1" step=".01" value={y} disabled={disabled} onChange={e => setY(Number(e.target.value))}/></label>
    {allowOriginal && <label className="original-toggle"><input type="checkbox" checked={original} disabled={disabled} onChange={e => setOriginal(e.target.checked)}/>元の写真も送る<span>元のファイルには撮影場所などの情報が含まれる場合があります。</span></label>}
    </div>
  </Modal>;
}
