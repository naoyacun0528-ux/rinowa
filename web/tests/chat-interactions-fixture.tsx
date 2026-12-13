import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatMessage } from '../src/ChatMessage';
import { SendButton } from '../src/SendButton';
import { useNavigation } from '../src/navigation';
import '../src/style.css';

function Fixture() {
  const nav = useNavigation(null);
  const [draft, setDraft] = useState('');
  const [sent, setSent] = useState(0);
  const [ready, setReady] = useState(false);
  const [eligible, setEligible] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [replies, setReplies] = useState(0);
  (window as unknown as { closeFixtureStickers: () => void }).closeFixtureStickers = () => nav.setStickers(false);
  return <div className="main-panel mobile-show">
    <button id="open-chat" onClick={() => nav.navigate({ page:'chats', conversation:'fixture', account:'account' })}>Open chat</button>
    <button id="back-chat" onClick={nav.backFromChat}>Back</button>
    <button id="stickers" onClick={() => nav.setStickers(!nav.screen.stickers)}>Stickers</button>
    <output id="navigation">{nav.screen.conversation ? nav.screen.stickers ? 'stickers' : 'chat' : 'home'}</output>
    <div className="messages">
      <ChatMessage message={{ id:'fixture', senderId:'', ...(ready ? { content:{ t:'text', b:'Synthetic message' } } : {}) }}
        outgoing={false} time="12:34" read={confirmed} grouped={false} showMeta
        reactionOpen={false} animateArrival={eligible} onReply={() => setReplies(replies + 1)} onRetract={() => {}}
        onToggleReaction={() => {}} onReact={() => {}} onRetry={() => {}}/>
      {!!sent && <ChatMessage message={{ id:'outgoing', senderId:'', content:{ t:'text', b:'Synthetic outgoing' }, ...(confirmed ? {} : { delivery:'sending' }) }}
        outgoing time="12:35" read={confirmed} grouped={false} showMeta reactionOpen={false} animateArrival
        onReply={() => {}} onRetract={() => {}} onToggleReaction={() => {}} onReact={() => {}} onRetry={() => {}}/>}
    </div>
    <form className="composer" onSubmit={event => { event.preventDefault(); setSent(sent + 1); setDraft(''); }}>
      <textarea aria-label="メッセージ" value={draft} onChange={event => setDraft(event.target.value)}/>
      <SendButton disabled={!draft.trim()}/>
    </form>
    <output id="sent">{sent}</output><output id="replies">{replies}</output>
    <button id="ready" onClick={() => setReady(true)}>Body ready</button>
    <button id="eligible" onClick={() => setEligible(true)}>New timestamp</button>
    <button id="confirmed" onClick={() => setConfirmed(true)}>Confirmed/read</button>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
