/** 値は Android の RinowaMotion・RinowaSwipe と同じ。CSS の px は dp と同じ大きさ。 */
export const chatMotion = {
  commit: { stiffness: 900, damping: .72 },
  pop: { stiffness: 700, damping: .68 },
  arrivalMs: 160, arrivalDistance: 5, standardEasing: [.2, 0, 0, 1] as const,
  swipeSlop: 10, replyThreshold: 72, replyMax: 104, releaseRatio: .78,
};
export function resistReply(raw: number) {
  const { replyThreshold: threshold, replyMax: max } = chatMotion;
  if (raw <= threshold) return Math.max(0, raw);
  const room = max - threshold;
  return threshold + room * (1 - 1 / (1 + (raw - threshold) / room));
}

/** Compose と同じ質量1の減衰ばね。フレーム数ではなく経過時間で進める。 */
export function springAt(from: number, velocity: number, target: number, seconds: number, stiffness: number, damping: number) {
  const w = Math.sqrt(stiffness), decay = damping * w, wd = w * Math.sqrt(1 - damping * damping);
  const a = from - target, b = (velocity + decay * a) / wd;
  const c = Math.cos(wd * seconds), s = Math.sin(wd * seconds), e = Math.exp(-decay * seconds);
  const displacement = a * c + b * s;
  return { value: target + e * displacement, velocity: e * (-decay * displacement - a * wd * s + b * wd * c) };
}
function bezier(progress: number, [x1, y1, x2, y2]: readonly number[]) {
  const cubic = (t: number, a: number, b: number) => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t * t * b + t ** 3;
  let lo = 0, hi = 1;
  for (let i = 0; i < 18; i++) { const middle = (lo + hi) / 2; if (cubic(middle, x1, x2) < progress) lo = middle; else hi = middle; }
  return cubic((lo + hi) / 2, y1, y2);
}
export function motionValue(initial: number, changed: () => void) {
  let value = initial, velocity = 0, frame = 0;
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const stop = () => { cancelAnimationFrame(frame); frame = 0; };
  const jump = (next: number) => { stop(); value = next; velocity = 0; changed(); };
  return {
    get value() { return value; }, stop, jump,
    spring(target: number, spec = chatMotion.commit) {
      stop(); if (reduced()) { jump(target); return; }
      const from = value, speed = velocity, start = performance.now();
      const tick = (now: number) => {
        if (reduced()) { value = target; velocity = 0; changed(); frame = 0; return; }
        const point = springAt(from, speed, target, (now - start) / 1000, spec.stiffness, spec.damping);
        value = point.value; velocity = point.velocity;
        if (now - start >= 1200 || Math.abs(value - target) < .01 && Math.abs(velocity) < .625) { value = target; velocity = 0; changed(); frame = 0; }
        else { changed(); frame = requestAnimationFrame(tick); }
      };
      frame = requestAnimationFrame(tick);
    },
    tween(target: number, durationMs: number, done: () => void) {
      stop(); if (reduced()) { jump(target); done(); return; }
      const from = value, start = performance.now();
      const tick = (now: number) => {
        if (reduced()) { value = target; velocity = 0; changed(); frame = 0; done(); return; }
        const progress = Math.min(1, (now - start) / durationMs);
        value = from + (target - from) * bezier(progress, [.4, 0, .2, 1]); velocity = 0; changed();
        if (progress < 1) frame = requestAnimationFrame(tick);
        else { frame = 0; done(); }
      };
      frame = requestAnimationFrame(tick);
    },
  };
}
