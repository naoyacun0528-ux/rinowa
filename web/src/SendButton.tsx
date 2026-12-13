import { useEffect, useLayoutEffect, useRef } from 'react';
import { chatMotion, motionValue } from './chatMotion';

export function SendButton({ disabled }: { disabled: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const values = useRef<ReturnType<typeof createValues> | null>(null);
  function createValues() {
    const draw = () => { if (button.current && values.current) {
      const { ready, press, pulse } = values.current;
      button.current.style.transform = `scale(${ready.value * press.value * pulse.value})`;
      button.current.style.setProperty('--send-ink', String(Math.max(0, Math.min(1, (ready.value - .82) / .18))));
    } };
    return { ready: motionValue(disabled ? .82 : 1, draw), press: motionValue(1, draw), pulse: motionValue(1, draw), draw };
  }
  if (!values.current) values.current = createValues();
  useLayoutEffect(() => { values.current!.draw(); values.current!.ready.spring(disabled ? .82 : 1); if (disabled) values.current!.press.spring(1, chatMotion.pop); }, [disabled]);
  useEffect(() => () => { for (const value of [values.current!.ready, values.current!.press, values.current!.pulse]) value.stop(); }, []);
  const release = () => values.current!.press.spring(1, chatMotion.pop);
  return <button ref={button} type="submit" className="rinowa-send" disabled={disabled} aria-label="送信"
    onPointerDown={event => { if (!disabled && event.button === 0) {
      // ブラウザがフォーカスを動かす前に、入力欄と変換中の状態をそのまま保つ。
      // iOS でも操作の中で行う。あとからフォーカスを戻すことはしない。
      const composer = event.currentTarget.form?.querySelector('textarea');
      if (composer && document.activeElement === composer) event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      values.current!.press.spring(1.09, chatMotion.pop);
    } }}
    onPointerUp={release} onPointerCancel={release} onLostPointerCapture={event => { if (!event.currentTarget.hasPointerCapture(event.pointerId)) release(); }} onBlur={release}
    onClick={() => { if (!disabled) values.current!.pulse.tween(1.20, 70, () => values.current!.pulse.spring(1, chatMotion.pop)); }}>
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 17.6V4.4 M4.84 10.34L11 4.18L17.16 10.34"/></svg>
  </button>;
}
