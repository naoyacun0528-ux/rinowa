import { useEffect, useRef, type ReactNode } from 'react';

export function Modal({ title, onClose, children, className = '' }: { title: string; onClose: () => void; children: ReactNode; className?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className={`media-dialog ${className}`} aria-label={title} onCancel={event => { event.preventDefault(); close.current(); }}>
    {children}
  </dialog>;
}
