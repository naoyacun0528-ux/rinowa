// 通信が切れたり止まったりしても、そこで終わらせないための小さな部品。

/** 返事が来ない通信を打ち切ったときの失敗。あとでやり直してよい。 */
export class StalledError extends Error {
  constructor() {
    super("通信が時間内に終わりませんでした。電波の良い場所で、もう一度お試しください。");
    this.name = "StalledError";
  }
}

/**
 * 返事を待つ上限を付ける。
 *
 * Firestore の書き込みは、圏外では失敗せず、つながるまで返事をしない。そのまま待つと、
 * 後ろに並んだ暗号の処理が全部止まる。
 */
export async function within<T>(ms: number, task: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  task.catch(() => {});
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new StalledError()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** これだけ続いた購読は、つながっていたとみなす。 */
const STEADY_MS = 30000;

/**
 * 切れた購読をつなぎ直す。
 *
 * Firestore は、エラーを一度返した購読を二度と動かさない。放っておくと、画面は開いているのに
 * 新着も鍵も届かなくなる。[start] は購読を始めて、止める関数を返す。
 *
 * 失敗の回数を戻すのは、しばらく続いたあとだけ。つなぎ直すと、サーバーに断られる前にまず保存分が返る。
 * それを「つながった」と数えると、待ち時間が延びず、断られ続けていることを知らせることもできない。
 */
export function keepListening(
  start: (failed: (error: Error) => void) => () => void,
  onError: (error: Error, attempt: number) => void = () => {},
): () => void {
  let stop = () => {},
    timer: ReturnType<typeof setTimeout> | undefined,
    attempt = 0,
    opened = 0,
    closed = false;
  const open = () => {
    if (closed) return;
    opened = Date.now();
    stop = start((error) => {
      if (closed) return;
      if (Date.now() - opened > STEADY_MS) attempt = 0;
      attempt++;
      onError(error, attempt);
      timer = setTimeout(open, Math.min(60000, 1000 * 2 ** attempt));
    });
  };
  open();
  return () => {
    closed = true;
    clearTimeout(timer);
    stop();
  };
}
