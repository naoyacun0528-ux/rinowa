// 試験のページの中で読み込む。仮のログインを、アプリと同じ手順で「確認済みの端末」のログインにする。
// Rules は、端末の印の無いログインには何もさせない。

/** [signIn] が済んだら、最初の端末として確認済みにし、印の入った証明に替える。 */
export async function asVerifiedDevice(auth, signIn) {
  await signIn;
  const { WebCrypto } = await import('/app/src/crypto.ts');
  const engine = await WebCrypto.open(auth.currentUser.uid);
  await engine.ensureTrusted();
  await engine.close();
  if (engine.trustState !== 'trusted') throw Error(`端末を確認できない: ${engine.trustState}`);
  return { user: auth.currentUser };
}

/** アプリの画面が動いているページで使う。確認はアプリ自身がするので、印が付くのを待つ。 */
export async function whenAppVerifies(auth, signIn) {
  await signIn;
  for (let i = 0; i < 200; i++) {
    if ((await auth.currentUser.getIdTokenResult()).claims.device) return { user: auth.currentUser };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('アプリが端末を確認しなかった');
}
