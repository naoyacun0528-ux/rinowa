// 検索の照合。全角と半角、大文字と小文字、カタカナとひらがなを区別しない（Android の SearchText と同じ）。

function fold(source: string) {
  let text = "";
  const origin: number[] = [];
  let index = 0;
  for (const char of source) {
    for (const unit of char.normalize("NFKC").toLowerCase()) {
      const code = unit.codePointAt(0)!;
      const folded = code >= 0x30a1 && code <= 0x30f6 ? String.fromCharCode(code - 0x60) : unit;
      for (let i = 0; i < folded.length; i++) origin.push(index);
      text += folded;
    }
    index += char.length;
  }
  origin.push(source.length);
  return { text, origin };
}

/** source の中で query に当たる範囲。位置は元の文字列のもの（終わりは含まない）。 */
export function ranges(source: string, query: string): [number, number][] {
  const needle = fold(query.trim()).text;
  if (!needle) return [];
  const { text, origin } = fold(source);
  const found: [number, number][] = [];
  let from = text.indexOf(needle);
  while (from >= 0) {
    let after = from + needle.length;
    // 1文字が何文字にも開く字の途中で終わったら、その字の終わりまで含める。
    while (after < text.length && origin[after] === origin[after - 1]) after++;
    found.push([origin[from], origin[after]]);
    from = text.indexOf(needle, after);
  }
  return found;
}

/** 一覧に出す抜粋。最初に当たった所の少し前から始める。 */
export function snippet(source: string, query: string, lead = 14): string {
  const flat = source.replace(/\n/g, " ");
  const first = ranges(flat, query)[0];
  return first && first[0] > lead ? "…" + flat.slice(first[0] - lead) : flat;
}
