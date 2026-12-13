import { messagePreview } from './threadCache';
import type { Envelope } from './MessageBody';

type ReplySource = { content?: Envelope; text?: string; retracted?: boolean };
export function replyPreview(source?: ReplySource, saved?: string): string {
  // 引用した文はそのまま。ただし元のメッセージがあれば、古い仮の表示は直す。
  if (saved && saved !== 'メッセージ' && saved !== '🔒 メッセージ') return saved;
  const preview = source ? messagePreview(source) : '';
  return preview.slice(0, 120) || saved || 'メッセージ';
}
