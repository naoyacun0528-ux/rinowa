/// <reference lib="webworker" />
/** この worker には、鍵・認証トークン・メディアID・長く使える券・平文のキャッシュを置かない。 */
export async function relayVideoRange(event: FetchEvent, scope: ServiceWorkerGlobalScope, ticket: string): Promise<Response> {
  const channel = new MessageChannel();
  let finish!: () => void, resolveHeaders!: (value: { status: number; headers?: Record<string, string> }) => void;
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined, pulled: (() => void) | undefined;
  let closed = false, timer: ReturnType<typeof setTimeout>;
  const done = new Promise<void>(resolve => { finish = resolve; }); event.waitUntil(done);
  const client = event.clientId && await scope.clients.get(event.clientId).catch(() => undefined);
  if (!client || new URL(client.url).origin !== scope.location.origin || !new URL(client.url).pathname.startsWith('/rinowa/app/')) { channel.port1.close(); channel.port2.close(); finish(); return new Response(null, { status: 403 }); }
  const headers = new Promise<{ status: number; headers?: Record<string, string> }>(resolve => { resolveHeaders = resolve; });
  function close(failed = false) {
    if (closed) return; closed = true; clearTimeout(timer);
    channel.port1.postMessage({ type: 'cancel' }); channel.port1.close();
    resolveHeaders({ status: 503 }); pulled?.();
    if (failed) stream?.error(Error('Video stream interrupted'));
    finish();
  }
  const timeout = () => { clearTimeout(timer); timer = setTimeout(() => close(true), 20000); };
  channel.port1.onmessage = message => {
    if (closed) return;
    if (message.data?.type === 'headers') resolveHeaders(message.data);
    else if (message.data?.type === 'chunk' && message.data.bytes instanceof ArrayBuffer) { clearTimeout(timer); stream?.enqueue(new Uint8Array(message.data.bytes)); pulled?.(); pulled = undefined; }
    else if (message.data?.type === 'end') { stream?.close(); close(); }
    else if (message.data?.type === 'error') close(true);
  };
  timeout();
  client.postMessage({ type: 'rinowa-video-range', ticket, range: event.request.headers.get('Range') || '', method: event.request.method }, [channel.port2]);
  const info = await headers;
  if (info.status >= 400 || event.request.method === 'HEAD') { close(); return new Response(null, info); }
  const body = new ReadableStream<Uint8Array>({
    start(controller) { stream = controller; },
    pull() { if (closed) return; timeout(); return new Promise<void>(resolve => { pulled = resolve; channel.port1.postMessage({ type: 'pull' }); }); },
    cancel() { close(); },
  }, { highWaterMark: 0 });
  return new Response(body, info);
}
