import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Reply, SmilePlus, Trash2 } from 'lucide-react';
import { MessageBody, type Envelope } from './MessageBody';
import { CallNotice } from './CallNotice';
import { Avatar } from './Avatar';
import { useReplySwipe } from './useReplySwipe';

type Row = { id: string; senderId: string; retracted?: boolean; content?: Envelope; missingKey?: boolean; text?: string; replyToId?: string; replyToName?: string; reactions?: Record<string, number>; delivery?: 'sending' | 'failed' };
export function ChatMessage({ message, outgoing, time, read, senderName, groupChat = false, grouped, showMeta = true, onOpenProfile, replyExcerpt, reactionOpen, onReply, onRetract, onToggleReaction, onReact, onRetry, animateArrival }: {
  message: Row; outgoing: boolean; time: string; read: boolean; senderName?: string; groupChat?: boolean; grouped: boolean; showMeta?: boolean; onOpenProfile?: () => void; replyExcerpt?: string;
  reactionOpen: boolean; onReply: () => void; onRetract: () => void; onToggleReaction: () => void; onReact: (index: number) => void; onRetry: () => void; animateArrival: boolean;
}) {
  const arrivalPlayed = useRef(false);
  const [arriving, setArriving] = useState(false);
  const ready = !!(message.content || message.text) && !message.retracted;
  useLayoutEffect(() => {
    // 復号やサーバーの時刻は、行そのものより後に届くことがある。
    // 本文を描けるようになったときに、メッセージIDごとに一度だけ動かす。受信確認・既読では動かさない。
    if (ready && animateArrival && !arrivalPlayed.current && document.visibilityState === 'visible') {
      arrivalPlayed.current = true;
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) setArriving(true);
    }
  }, [ready, animateArrival]);
  useEffect(() => {
    if (!arriving) return;
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const stop = () => { if (preference.matches) setArriving(false); };
    preference.addEventListener('change', stop);
    return () => preference.removeEventListener('change', stop);
  }, [arriving]);
  const [toolsOpen, setToolsOpen] = useState(false);
  const swipe = useReplySwipe(!message.delivery, onReply, () => setToolsOpen(true));
  const [waitingLong, setWaitingLong] = useState(false);
  useEffect(() => { setWaitingLong(false); const timer = setTimeout(() => setWaitingLong(true), 20000); return () => clearTimeout(timer); }, [message.id]);
  if (!message.retracted && !message.content && !message.text) return <div className={`message-row pending-row ${outgoing ? 'own' : ''}`}><div className="bubble pending-message" role="status">{waitingLong ? <>準備に時間がかかっています<button onClick={() => window.dispatchEvent(new Event('rinowa-push-received'))}>再読み込み</button></> : '読み込み中…'}</div></div>;
  if (message.retracted) return <div className="retracted-notice">{outgoing ? 'メッセージの送信を取り消しました' : `${senderName || '相手'}がメッセージの送信を取り消しました`}</div>;
  const kind = message.content?.t || 'text', emojis = ['❤️', '😂', '😮', '😢', '👍', '🔥'];
  return <div data-message-id={message.id} onAnimationEnd={event => { if (event.target === event.currentTarget) setArriving(false); }} className={`message-row ${outgoing ? 'own' : ''} ${grouped ? 'grouped' : ''} ${arriving ? 'message-arrival' : ''}`}>
    {!outgoing && <span className="message-avatar-slot">{!grouped && <Avatar uid={message.senderId} name={senderName || '相手'} onOpen={onOpenProfile}/>}</span>}
    <div {...swipe.handlers} className={`message-stack reply-swipe ${kind === 'sticker' ? 'sticker-stack' : ''} ${kind === 'image' || kind === 'video' ? 'media-stack' : ''}`}>
      <span ref={swipe.affordance} className="reply-affordance" aria-hidden="true"><svg viewBox="0 0 30 30" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M22.2 21Q22.2 11.4 10.8 11.4 M15 7.2L9.6 11.4L15 15.6"/></svg></span>
      <div ref={swipe.content} className="message-content">
      {groupChat && senderName && !outgoing && !grouped && <span className="sender-name">{senderName}</span>}
      <div className={`bubble ${kind}-bubble`} tabIndex={0} onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setToolsOpen(!toolsOpen); } }} onClick={event => { if (!(event.target as HTMLElement).closest('button,video,input')) setToolsOpen(!toolsOpen); }}>
        {(message.content?.r || message.replyToId) && <blockquote>{message.content?.r?.name || message.replyToName}<br/>{replyExcerpt || message.content?.r?.excerpt || 'メッセージ'}</blockquote>}
        {message.content?.t === 'call' ? <CallNotice content={message.content} outgoing={outgoing}/> : message.content ? <MessageBody content={message.content}/> : <span>{message.text || '読み込み中…'}</span>}
      </div>
      {!message.delivery && (toolsOpen || reactionOpen) && <div className="message-actions"><button aria-label="リアクション" onClick={onToggleReaction}><SmilePlus size={16}/></button><button aria-label="返信" onClick={() => { onReply(); setToolsOpen(false); }}><Reply size={16}/></button>{outgoing && <button aria-label="送信を取り消す" onClick={onRetract}><Trash2 size={15}/></button>}</div>}
      {!message.delivery && reactionOpen && <div className="reaction-picker">{emojis.map((emoji, i) => <button key={i} onClick={() => onReact(i)}>{emoji}</button>)}</div>}
      {!!Object.keys(message.reactions || {}).length && <div className="reaction-chips">{emojis.map((emoji, i) => { const count = Object.values(message.reactions || {}).filter(value => value === i).length; return count ? <button key={i} onClick={() => onReact(i)}>{emoji} {count}</button> : null; })}</div>}
    </div></div>{(showMeta || message.delivery) && <small ref={swipe.meta} className={message.delivery ? 'delivery-state' : 'message-time'}>{message.delivery === 'failed' ? <button className="retry-send" onClick={onRetry}>未送信 · 再送</button> : message.delivery === 'sending' ? <span role="status">送信中</span> : <>{read && <span>既読<br/></span>}{time}</>}</small>}
  </div>;
}
