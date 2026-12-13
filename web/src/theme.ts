export type ThemePreference = 'system' | 'light' | 'dark';
const storageKey = 'rinowa-theme';
const valid = (value: string | null): ThemePreference => value === 'system' || value === 'dark' ? value : 'light';
let preference: ThemePreference = 'light';
try { preference = valid(localStorage.getItem(storageKey)); } catch { /* Browser storage may be unavailable. */ }
const system = matchMedia('(prefers-color-scheme: dark)');
export function getTheme() { return preference; }
function applyTheme() {
  const resolved = preference === 'system' ? (system.matches ? 'dark' : 'light') : preference;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#17221c' : '#f3f7f4');
}
export function setTheme(value: ThemePreference) {
  preference = value;
  try { localStorage.setItem(storageKey, value); } catch { /* Selection still works for this visit. */ }
  applyTheme(); window.dispatchEvent(new Event('rinowa-theme-change'));
}
system.addEventListener('change', applyTheme);
window.addEventListener('storage', event => {
  if (event.key === storageKey || event.key === null) {
    preference = valid(event.newValue); applyTheme(); window.dispatchEvent(new Event('rinowa-theme-change'));
  }
});
applyTheme();
