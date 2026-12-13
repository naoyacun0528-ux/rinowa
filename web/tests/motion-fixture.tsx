import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatMessage } from '../src/ChatMessage';
import { SendButton } from '../src/SendButton';
import '../src/style.css';

function MotionFixture() {
  const [draft, setDraft] = useState(''), [replies, setReplies] = useState(0);
  const [rows, setRows] = useState([{ id: 'initial', own: true, body: 'Synthetic swipe specimen', animate: false }]);
  (window as unknown as { receiveFixture: () => void }).receiveFixture = () => setRows(previous => [...previous, { id: `received-${previous.length}`, own: false, body: 'Synthetic received message', animate: true }]);
  return <div className="main-panel mobile-show" style={{ height: '100dvh', width: '100%' }}>
    <output aria-label="Replies">{replies}</output>
    <div className="message-pane"><div className="messages" style={{ height: '100%' }}>
      {rows.map(row => <ChatMessage key={row.id} message={{ id: row.id, senderId: 'synthetic', content: { t: 'text', b: row.body } }}
        outgoing={row.own} time="12:34" read={false} grouped={true} reactionOpen={false} animateArrival={row.animate}
        onReply={() => setReplies(value => value + 1)} onRetract={() => {}} onToggleReaction={() => {}} onReact={() => {}} onRetry={() => {}}/>)}
    </div></div>
    <form className="composer" onSubmit={event => { event.preventDefault(); if (!draft.trim()) return;
      setRows(previous => [...previous, { id: `sent-${previous.length}`, own: true, body: draft, animate: true }]); setDraft(''); }}>
      <textarea aria-label="Fixture draft" value={draft} onChange={event => setDraft(event.target.value)}/><SendButton disabled={!draft.trim()}/>
    </form>
  </div>;
}
createRoot(document.getElementById('root')!).render(<MotionFixture/>);
