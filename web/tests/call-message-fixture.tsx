import React from 'react';
import { createRoot } from 'react-dom/client';
import { ChatMessage } from '../src/ChatMessage';
import '../src/style.css';

const rows = [
  { id:'text', senderId:'', content:{ t:'text', b:'Fixture' } },
  { id:'call', senderId:'', content:{ t:'call', v:false, o:'missed', sec:0 } },
  { id:'text-after', senderId:'', content:{ t:'text', b:'After call' } },
  { id:'incoming', senderId:'', content:{ t:'call', v:false, o:'completed', sec:65 } },
];
function Fixture() {
  return <div className="main-panel mobile-show"><div className="messages">{rows.map((message, i) => <ChatMessage key={message.id}
    message={message} outgoing={i !== 3} time="12:34" read={i === 0} grouped={i === 1 || i === 2} showMeta={true} senderName="Peer"
    reactionOpen={false} animateArrival={false} onReply={() => {}} onRetract={() => {}} onToggleReaction={() => {}} onReact={() => {}} onRetry={() => {}}/>)}</div></div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
