export function BrandMark({ className = 'brand-glyph' }: { className?: string }) {
  // 形・背景・線の太さは Android のアイコンと同じ。
  return <svg className={className} viewBox="0 0 108 108" aria-hidden="true" focusable="false" fill="none">
    <rect width="108" height="108" rx="24" fill={artwork.background}/>
    {artwork.paths.map(path => <path key={path.d} d={path.d} stroke={path.stroke} strokeWidth={path.width} strokeOpacity={path.opacity} strokeLinecap="round" strokeLinejoin="round"/>)}
  </svg>;
}
import artwork from './brand-paths.json';
