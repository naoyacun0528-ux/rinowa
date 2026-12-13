import { ALL_FORMATS, BlobSource, BufferTarget, canEncodeAudio, Conversion, Input, Mp4OutputFormat, Output, Quality } from 'mediabunny';
import { videoMetadata } from './media';

// 端末内で作り直す。平文の映像や位置情報はサーバーに届かない。
export async function prepareVideo(file: File, onProgress: (percent: number) => void, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') {
    throw new Error('このブラウザでは動画を変換できません。SafariまたはChromeを更新してください');
  }
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  let conversion: Conversion | undefined;
  const abort = () => { void conversion?.cancel(); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('動画が見つかりません');
    const scale = Math.min(1, 720 / Math.min(track.displayWidth, track.displayHeight));
    const even = (value: number) => Math.max(2, Math.round(value * scale / 2) * 2);
    const width = even(track.displayWidth), height = even(track.displayHeight);
    if (!await canEncodeAudio('aac')) {
      const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
      registerAacEncoder();
    }
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    conversion = await Conversion.init({
      input, output, tracks: 'primary', tags: {}, showWarnings: false,
      video: { codec: 'avc', width, height, fit: 'contain', frameRate: 30, quality: new Quality({ bitrate: 2_500_000 }), forceTranscode: true, allowTransformationMetadata: false, keyFrameInterval: 2 },
      audio: { codec: 'aac', quality: new Quality({ bitrate: 128_000 }), forceTranscode: true },
    });
    // 音声を読めないときに、黙って無音の動画を送らない。
    if (!conversion.isValid || conversion.discardedTracks.some(item => item.reason !== 'discarded_by_user')) {
      throw new Error('この動画の映像または音声を変換できません。別の動画を選んでください');
    }
    signal?.throwIfAborted();
    conversion.onProgress = progress => onProgress(Math.round(progress * 100));
    onProgress(0);
    await conversion.execute();
    signal?.throwIfAborted();
    if (!target.buffer || target.buffer.byteLength > 100 * 1024 * 1024) throw new Error('変換後の動画が100MBを超えています。短い動画を選んでください');
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    const metadata = await videoMetadata(blob);
    onProgress(100);
    return { bytes: new Uint8Array(target.buffer), ...metadata };
  } finally {
    signal?.removeEventListener('abort', abort);
    if (conversion?.state === 'executing') await conversion.cancel();
    input.dispose();
  }
}
