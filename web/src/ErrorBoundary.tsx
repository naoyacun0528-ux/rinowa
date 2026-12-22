import { Component, type ReactNode } from "react";

/** 中の部品が描けなくても、外側の画面を残す。無いと、1か所の失敗で画面全体が白くなる。 */
export class ErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** 画面全体が描けなかったとき。データには触らず、開き直すだけ。 */
export function BrokenScreen() {
  return (
    <div className="loading">
      <p role="alert">画面を表示できませんでした。メッセージは消えていません。</p>
      <button onClick={() => location.reload()}>開き直す</button>
    </div>
  );
}
