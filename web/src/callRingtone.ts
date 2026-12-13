import { useEffect, useRef } from 'react';

/** ブラウザは操作のあとでないと音を出させない。音を出せる状態を、このページで一つ持っておく。 */
export class CallRingtone {
  private context: AudioContext | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private nodes = new Set<OscillatorNode>();
  private ringing = false;
  unlock = () => {
    this.context ||= new AudioContext();
    void this.context.resume().then(() => { if (this.ringing) this.pulse(); }).catch(() => { /* Browser autoplay policy may require another gesture. */ });
  };
  start() {
    if (this.ringing) return;
    this.ringing = true;
    this.pulse();
    this.timer = setInterval(() => this.pulse(), 2600);
  }
  private pulse() {
    const context = this.context;
    if (!this.ringing || !context || context.state !== 'running' || this.nodes.size) return;
    for (const offset of [0, 0.35]) {
      const gain = context.createGain(), oscillator = context.createOscillator();
      const at = context.currentTime + offset;
      oscillator.frequency.value = 660;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.12, at + 0.015);
      gain.gain.setValueAtTime(0.12, at + 0.22);
      gain.gain.linearRampToValueAtTime(0, at + 0.25);
      oscillator.connect(gain); gain.connect(context.destination);
      this.nodes.add(oscillator);
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); this.nodes.delete(oscillator); };
      oscillator.start(at); oscillator.stop(at + 0.26);
    }
  }
  stop() {
    this.ringing = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const oscillator of this.nodes) oscillator.stop();
    this.nodes.clear();
  }
  dispose() { this.stop(); void this.context?.close(); this.context = null; }
}

export function useCallRingtone(ringing: boolean) {
  const tone = useRef<CallRingtone | null>(null);
  useEffect(() => {
    const instance = new CallRingtone(); tone.current = instance;
    const unlock = () => instance.unlock();
    // 最初の操作で音を出せる状態にしておき、あとの着信で鳴らせるようにする。
    document.addEventListener('pointerdown', unlock, { capture: true });
    document.addEventListener('keydown', unlock, { capture: true });
    return () => {
      document.removeEventListener('pointerdown', unlock, { capture: true });
      document.removeEventListener('keydown', unlock, { capture: true });
      instance.dispose(); tone.current = null;
    };
  }, []);
  useEffect(() => { if (ringing) tone.current?.start(); else tone.current?.stop(); return () => tone.current?.stop(); }, [ringing]);
}
