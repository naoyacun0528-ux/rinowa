import type { ButtonHTMLAttributes, ReactNode } from "react";

/**
 * 押したあとに時間のかかるボタン。処理中は、押したこのボタン自身に回る印を出す。
 *
 * 灰色にするだけだと「押せないボタン」と見分けがつかない。[busy] は、この操作が動いているときだけ true にする。
 * ほかの操作の間に押せなくするのは disabled のほう。
 */
export function BusyButton({
  busy,
  busyLabel,
  disabled,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { busy: boolean; busyLabel?: ReactNode }) {
  return (
    <button {...rest} disabled={disabled || busy} aria-busy={busy || undefined}>
      {busy && <span className="button-spinner" aria-hidden="true" />}
      {busy && busyLabel ? busyLabel : children}
    </button>
  );
}
