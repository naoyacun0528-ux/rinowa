/** 先の世代の ICE 候補は、相手の SDP が届くまで取っておく。同じ候補を二度復号しない。 */
export class CallCandidates {
  private seen = new Set<string>();
  private waiting = new Map<string, RTCIceCandidateInit>();
  has(id: string) { return this.seen.has(id); }
  add(id: string, candidate: RTCIceCandidateInit) {
    this.seen.add(id); this.waiting.set(id, candidate);
    if (this.waiting.size > 256) this.waiting.delete(this.waiting.keys().next().value!);
  }
  async apply(pc: RTCPeerConnection) {
    const sdp = pc.remoteDescription?.sdp; if (!sdp) return;
    const generations = new Set([...sdp.matchAll(/(?:^|\r?\n)a=ice-ufrag:([^\r\n]+)/g)].map(match => match[1]));
    for (const [id, candidate] of this.waiting) {
      const generation = /(?:^|\s)ufrag\s+(\S+)/.exec(candidate.candidate || '')?.[1];
      if (generation && !generations.has(generation)) continue;
      await pc.addIceCandidate(candidate); this.waiting.delete(id);
    }
  }
}
