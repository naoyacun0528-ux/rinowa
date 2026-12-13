import { useEffect, useRef, type PointerEvent, type MouseEvent } from 'react';
import { chatMotion, motionValue, resistReply } from './chatMotion';

type Gesture = { x: number; y: number; id: number; mouse: boolean; mode: 'pending' | 'swipe' | 'long'; past: boolean };
export function useReplySwipe(enabled: boolean, onReply: () => void, onLongPress: () => void) {
  // 外枠は動かさない。中身だけを動かすので、座標が自分の動きに引きずられない。
  const content = useRef<HTMLDivElement>(null), affordance = useRef<HTMLSpanElement>(null), meta = useRef<HTMLElement>(null);
  const gesture = useRef<Gesture | null>(null), suppressClick = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const callbacks = useRef({ enabled, onReply, onLongPress }); callbacks.current = { enabled, onReply, onLongPress };
  const values = useRef<ReturnType<typeof createValues> | null>(null);
  function createValues() {
    const draw = () => {
      if (!values.current) return;
      const { offset, pop } = values.current, x = offset.value;
      if (content.current) content.current.style.transform = `translateX(${Math.round(x)}px)`;
      if (meta.current) meta.current.style.transform = `translateX(${Math.round(x)}px)`;
      if (affordance.current) {
        const progress = Math.max(0, Math.min(1, x / chatMotion.replyThreshold));
        affordance.current.style.opacity = String(progress);
        affordance.current.style.transform = `translate(${Math.round(x - 42)}px,-50%) scale(${(.5 + progress * .5) * pop.value})`;
        affordance.current.style.setProperty('--reply-commit', String(Math.max(0, Math.min(1, (pop.value - 1) / .12))));
      }
    };
    return { offset: motionValue(0, draw), pop: motionValue(1, draw) };
  }
  if (!values.current) values.current = createValues();
  useEffect(() => () => { clearTimeout(timer.current); values.current!.offset.stop(); values.current!.pop.stop(); }, []);
  const cancel = () => {
    clearTimeout(timer.current); gesture.current = null;
    values.current!.offset.spring(0); values.current!.pop.spring(1);
  };
  return {
    content, affordance, meta,
    handlers: {
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (!callbacks.current.enabled || event.button !== 0 || !event.isPrimary ||
            (event.target as HTMLElement).closest('video,input,textarea,.message-actions,.reaction-picker,.reaction-chips')) return;
        clearTimeout(timer.current); suppressClick.current = false;
        gesture.current = { x: event.clientX, y: event.clientY, id: event.pointerId, mouse: event.pointerType === 'mouse', mode: 'pending', past: false };
        timer.current = setTimeout(() => {
          if (gesture.current?.mode === 'pending') { gesture.current.mode = 'long'; suppressClick.current = true; callbacks.current.onLongPress(); }
        }, 500);
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const point = gesture.current;
        if (!point || point.id !== event.pointerId || point.mode === 'long') return;
        const dx = event.clientX - point.x, dy = event.clientY - point.y;
        if (point.mouse) { if (Math.hypot(dx, dy) > chatMotion.swipeSlop) cancel(); return; }
        if (point.mode === 'pending') {
          if (Math.abs(dy) > chatMotion.swipeSlop && Math.abs(dy) >= Math.abs(dx) || dx < -chatMotion.swipeSlop) { cancel(); return; }
          if (dx <= chatMotion.swipeSlop) return;
          clearTimeout(timer.current); point.mode = 'swipe'; suppressClick.current = true;
          values.current!.offset.jump(0);
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        event.preventDefault();
        const offset = resistReply(Math.max(0, dx - chatMotion.swipeSlop));
        const past = offset >= chatMotion.replyThreshold * (point.past ? chatMotion.releaseRatio : 1);
        if (past !== point.past) { point.past = past; values.current!.pop.spring(past ? 1.12 : 1); }
        values.current!.offset.jump(offset);
      },
      onPointerUp(event: PointerEvent<HTMLDivElement>) {
        const point = gesture.current;
        if (!point || point.id !== event.pointerId) return;
        clearTimeout(timer.current); gesture.current = null;
        if (point.mode === 'swipe') {
          if (point.past && callbacks.current.enabled) callbacks.current.onReply();
          values.current!.offset.spring(0); values.current!.pop.spring(1);
        }
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      },
      onPointerCancel: cancel,
      onPointerLeave(event: PointerEvent<HTMLDivElement>) {
        if (event.pointerType === 'mouse' && gesture.current?.mode === 'pending') cancel();
      },
      onContextMenu(event: MouseEvent<HTMLDivElement>) {
        event.preventDefault();
        clearTimeout(timer.current);
        if (!callbacks.current.enabled) return;
        if (gesture.current) gesture.current.mode = 'long';
        suppressClick.current = true;
        callbacks.current.onLongPress();
      },
      onLostPointerCapture(event: PointerEvent<HTMLDivElement>) {
        // タッチは吹き出しで始まる。その捕捉を動かない外枠へ移すと、
        // 中身の側にも「捕捉を失った」知らせが出る。
        if (gesture.current && !event.currentTarget.hasPointerCapture(event.pointerId)) cancel();
      },
      onClickCapture(event: MouseEvent<HTMLDivElement>) {
        if (suppressClick.current) { suppressClick.current = false; event.preventDefault(); event.stopPropagation(); }
      },
    },
  };
}
