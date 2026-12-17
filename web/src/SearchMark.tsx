import { createContext, useContext, type ReactNode } from "react";
import { ranges } from "./searchText";

/** 検索から開いたトークで、どの行のどの語にマーカーを引くか。 */
export type SearchMark = { conversation: string; id: string; query: string };

/** いま描いている吹き出しに引く語。無ければ空。 */
export const MarkedQuery = createContext("");

export function Marked({ text, query }: { text: string; query: string }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of ranges(text, query)) {
    if (start > at) parts.push(text.slice(at, start));
    parts.push(<mark className="search-mark" key={start}>{text.slice(start, end)}</mark>);
    at = end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

export function MessageText({ text }: { text: string }) {
  const query = useContext(MarkedQuery);
  return <span>{query ? <Marked text={text} query={query} /> : text}</span>;
}
