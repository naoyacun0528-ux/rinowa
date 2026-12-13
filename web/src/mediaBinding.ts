import { auth } from './firebase';
import { appCheckHeaders } from './attestation';
import { assertActiveOwner } from './accountStorage';
import type { Envelope } from './MessageBody';
export type MediaReference = { id: string; class: 'perm' | 'orig' };
export function ownedMediaReferences(rows: { senderId: string; retracted?: boolean; content?: Envelope }[], owner: string): MediaReference[] {
  const references = new Map<string, MediaReference>();
  function add(id: string | undefined, klass: 'perm' | 'orig') { if (id && /^[0-9a-f]{64}$/.test(id)) references.set(`${id}:${klass}`, { id, class: klass }); }
  for (const row of rows) if (row.senderId === owner && !row.retracted && row.content) {
    const c = row.content;
    if (['image', 'video'].includes(c.t) && c.k) add(c.id, 'perm');
    if (c.t === 'image' && c.ok) add(c.oid, 'orig');
  }
  return [...references.values()];
}
const completed = new Set<string>(), pending = new Map<string, { owner: string; conversation: string; reference: MediaReference }>();
let running = false, retryAfter = 0;
const key = (owner: string, conversation: string, ref: MediaReference) => `${owner}:${conversation}:${ref.id}:${ref.class}`;
export function bindOwnedMedia(owner: string, conversation: string, rows: Parameters<typeof ownedMediaReferences>[0]) {
  for (const reference of ownedMediaReferences(rows, owner)) {
    const id = key(owner, conversation, reference);
    if (!completed.has(id) && pending.size < 4096) pending.set(id, { owner, conversation, reference });
  }
  if (!running && Date.now() >= retryAfter && pending.size) void drain();
}
async function drain() {
  running = true;
  try {
    while (pending.size) {
      const first = pending.values().next().value!;
      if (auth.currentUser?.uid !== first.owner) { pending.clear(); break; }
      assertActiveOwner(first.owner);
      const batch = [...pending.values()].filter(row => row.owner === first.owner && row.conversation === first.conversation).slice(0, 50);
      const token = await auth.currentUser.getIdToken();
      assertActiveOwner(first.owner);
      if (auth.currentUser?.uid !== first.owner) break;
      const response = await fetch('/media_bind.php', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...await appCheckHeaders() }, body: JSON.stringify({ conversation: first.conversation, objects: batch.map(row => row.reference) }) });
      if (!response.ok) throw new Error('Media binding unavailable');
      const reply = await response.json();
      if (!Array.isArray(reply.results) || reply.results.length !== batch.length) throw new Error('Invalid binding response');
      for (const row of batch) {
        const result = reply.results.find((r: MediaReference) => r.id === row.reference.id && r.class === row.reference.class);
        if (!result || !['bound', 'already_bound', 'missing', 'not_owner', 'conflict'].includes(result.status)) throw new Error('Invalid binding response');
        const id = key(row.owner, row.conversation, row.reference);
        pending.delete(id); completed.add(id);
        if (completed.size > 4096) completed.delete(completed.values().next().value!);
      }
    }
  } catch { retryAfter = Date.now() + 30_000; /* Retry on a later history render; never block display or log content. */ }
  finally { running = false; }
}
window.addEventListener('rinowa-account-retired', () => { pending.clear(); completed.clear(); });
