import { Phone, Video } from 'lucide-react';
import type { Envelope } from './MessageBody';
import { formatDuration } from './format';

export function CallNotice({ content, outgoing }: { content: Envelope; outgoing: boolean }) {
  const completed = content.o === 'completed';
  const duration = formatDuration(content.sec || 0);
  const label = completed ? `通話時間 ${duration}` : content.o === 'failed' ? 'つながりませんでした' : outgoing ? content.o === 'declined' ? '相手が応答しませんでした' : '応答なし' : content.o === 'declined' ? '通話を拒否しました' : '不在着信';
  const Glyph = content.v ? Video : Phone;
  return <div className={`call-notice ${!completed && !outgoing ? 'missed' : ''}`}><Glyph size={16} aria-label={content.v ? 'ビデオ通話' : '音声通話'}/><span>{label}</span></div>;
}
