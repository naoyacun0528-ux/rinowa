import { useCallback, useLayoutEffect, useRef, useState } from 'react';

export function useMessageScroll(conversation: string | undefined) {
  const messageList = useRef<HTMLDivElement | null>(null);
  const followMessages = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const attachList = useCallback((node: HTMLDivElement | null) => { messageList.current = node; setElement(node); }, []);

  useLayoutEffect(() => {
    if (!element) return;
    followMessages.current = true;
    setShowLatest(false);
    let frame = 0, previousTop = element.scrollTop;
    let pointerDown = false, userScrollUntil = 0;
    const pin = () => {
      if (followMessages.current) element.scrollTop = element.scrollHeight;
      previousTop = element.scrollTop;
      setShowLatest(element.scrollHeight - element.scrollTop - element.clientHeight >= 80);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(pin); };
    const scroll = () => {
      const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
      // 配置のやり直し・画像の読み込み・自分で下に合わせる動きは、人のスクロールではない。
      if (pointerDown || performance.now() < userScrollUntil) {
        if (nearBottom) followMessages.current = true;
        else if (element.scrollTop < previousTop - 1) followMessages.current = false;
        userScrollUntil = performance.now() + 500; // 指を離したあとの慣性も含める。
      }
      previousTop = element.scrollTop;
      setShowLatest(!nearBottom);
    };
    const wheel = (event: WheelEvent) => {
      userScrollUntil = performance.now() + 500;
      if (event.deltaY < 0) followMessages.current = false;
    };
    const start = () => { pointerDown = true; };
    const end = () => { if (pointerDown) userScrollUntil = performance.now() + 500; pointerDown = false; };
    const key = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && event.target.closest('input,textarea,[contenteditable="true"]')) return;
      if (['ArrowUp', 'PageUp', 'Home', 'ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) {
        userScrollUntil = performance.now() + 500;
        if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || event.key === ' ' && event.shiftKey) followMessages.current = false;
      }
    };
    const resize = new ResizeObserver(schedule);
    const observe = () => { resize.disconnect(); resize.observe(element); for (const child of element.children) resize.observe(child); schedule(); };
    const mutation = new MutationObserver(observe);
    mutation.observe(element, { childList: true, subtree: true, characterData: true });
    element.addEventListener('scroll', scroll, { passive: true });
    element.addEventListener('wheel', wheel, { passive: true });
    element.addEventListener('pointerdown', start, { passive: true });
    window.addEventListener('pointerup', end, { passive: true });
    window.addEventListener('pointercancel', end, { passive: true });
    element.addEventListener('keydown', key);
    observe(); pin();
    return () => {
      cancelAnimationFrame(frame); resize.disconnect(); mutation.disconnect();
      element.removeEventListener('scroll', scroll); element.removeEventListener('wheel', wheel);
      element.removeEventListener('pointerdown', start); window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end); element.removeEventListener('keydown', key);
    };
  }, [element, conversation]);

  useLayoutEffect(() => { if (element && followMessages.current) element.scrollTop = element.scrollHeight; });
  const jumpToLatest = useCallback(() => {
    if (!element) return;
    followMessages.current = true;
    element.scrollTop = element.scrollHeight;
    setShowLatest(false);
  }, [element]);
  return { messageList, followMessages, attachList, showLatest, jumpToLatest };
}
