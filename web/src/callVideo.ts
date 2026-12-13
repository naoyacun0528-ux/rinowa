/** 音声通話でも映像の枠を用意しておく。ここではカメラの許可を求めない。 */
export function addCallVideoLane(pc: RTCPeerConnection, media: MediaStream): RTCRtpTransceiver {
  media.getAudioTracks().forEach(track => pc.addTrack(track, media));
  return pc.addTransceiver(media.getVideoTracks()[0] || 'video', { direction: 'sendrecv', streams: [media] });
}

/** 画面共有はカメラと入れ替える。マイクと接続はそのまま。 */
export class ScreenShareLane {
  private capture: MediaStream | null = null;
  private closed = false;
  private pending = false;
  private generation = 0;
  private cameraEnabled = true;
  constructor(private lane: RTCRtpTransceiver, private camera: MediaStream,
    private changed: (sharing: boolean, preview: MediaStream) => void) {}
  get sharing() { return !!this.capture; }
  get available() { return !this.closed && ['sendrecv', 'sendonly'].includes(this.lane.currentDirection || ''); }
  /** クリックの処理から直接呼ぶこと。ブラウザは操作の直後でないと許さない。 */
  async start(capture: () => Promise<MediaStream>) {
    if (this.pending || this.capture || !this.available) return;
    this.pending = true;
    const attempt = ++this.generation;
    let selected: MediaStream | null = null;
    try {
      selected = await capture();
      if (this.closed || this.generation !== attempt) return;
      const track = selected.getVideoTracks()[0];
      if (!track || track.readyState === 'ended') throw Error('画面を取得できませんでした');
      track.contentHint = 'detail';
      await this.lane.sender.replaceTrack(track);
      if (this.closed || this.generation !== attempt) return;
      this.cameraEnabled = this.camera.getVideoTracks()[0]?.enabled ?? false;
      this.camera.getVideoTracks().forEach(camera => { camera.enabled = false; });
      this.capture = selected; selected = null;
      track.onended = () => { void this.stop(); };
      this.changed(true, this.capture);
    } finally {
      selected?.getTracks().forEach(track => track.stop());
      if (this.generation === attempt) this.pending = false;
    }
  }
  async stop() {
    const selected = this.capture;
    if (!selected) return;
    this.capture = null; this.pending = true;
    const attempt = ++this.generation;
    selected.getTracks().forEach(track => { track.onended = null; track.stop(); });
    if (this.closed) return;
    const camera = this.camera.getVideoTracks()[0];
    try { await this.lane.sender.replaceTrack(camera || null); }
    finally {
      if (!this.closed && this.generation === attempt) {
        this.pending = false;
        if (camera) camera.enabled = this.cameraEnabled;
        this.changed(false, this.camera);
      }
    }
  }
  dispose() {
    this.closed = true; this.pending = false; ++this.generation;
    this.capture?.getTracks().forEach(track => { track.onended = null; track.stop(); });
    this.capture = null;
  }
}
