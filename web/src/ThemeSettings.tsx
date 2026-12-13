import { useEffect, useState } from 'react';
import { getTheme, setTheme, type ThemePreference } from './theme';

export function ThemeSettings() {
  const [selected, setSelected] = useState(getTheme);
  useEffect(() => {
    const update = () => setSelected(getTheme());
    window.addEventListener('rinowa-theme-change', update);
    return () => window.removeEventListener('rinowa-theme-change', update);
  }, []);
  return <fieldset className="theme-settings"><legend>表示モード</legend>
    <p>システムを選ぶと、端末のライト・ダーク設定に合わせて切り替わります。</p>
    {([['light', '標準（明るい配色）'], ['dark', 'ダーク'], ['system', 'システム']] as [ThemePreference, string][]).map(([value, label]) =>
      <label className="row-button" key={value}><span>{label}</span><input type="radio" name="theme" value={value} checked={selected === value} onChange={() => setTheme(value)}/></label>)}
  </fieldset>;
}
