export const formatTime = (timestamp: number) => timestamp ? new Intl.DateTimeFormat('ja-JP', { hour: 'numeric', minute: '2-digit', hour12: false }).format(timestamp) : '';
export const dayKey = (timestamp: number) => new Date(timestamp).toDateString();
function yesterday() { const date = new Date(); date.setDate(date.getDate() - 1); return date.toDateString(); }
export function formatDay(timestamp: number) {
  if (!timestamp) return '';
  return dayKey(timestamp) === dayKey(Date.now()) ? '今日' : dayKey(timestamp) === yesterday() ? '昨日' : new Intl.DateTimeFormat('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' }).format(timestamp);
}
export function formatListTime(timestamp: number) {
  if (!timestamp) return '';
  const delta = Date.now() - timestamp;
  return delta < 60000 ? '今' : delta < 3600000 ? `${Math.floor(delta / 60000)}分` : dayKey(timestamp) === dayKey(Date.now()) ? formatTime(timestamp) : dayKey(timestamp) === yesterday() ? '昨日' : new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric' }).format(timestamp);
}
export function formatDuration(seconds: number) {
  const total = Math.max(0, Math.floor(seconds)), hours = Math.floor(total / 3600), minutes = Math.floor(total / 60) % 60, secs = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}` : `${minutes}:${secs}`;
}
