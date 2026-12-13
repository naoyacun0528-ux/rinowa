/**
 * 一覧で見分けるための名前。ブラウザと機種のおおまかな名前で、確認には使わない。
 */
export function deviceLabel(agent = navigator.userAgent) {
  const os = /iPhone/.test(agent)
    ? "iPhone"
    : /iPad|Macintosh.*Mobile/.test(agent)
      ? "iPad"
      : /Android/.test(agent)
        ? "Android"
        : /Windows/.test(agent)
          ? "Windows"
          : /Mac OS X|Macintosh/.test(agent)
            ? "Mac"
            : /CrOS/.test(agent)
              ? "ChromeOS"
              : /Linux/.test(agent)
                ? "Linux"
                : "";
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /Firefox\/|FxiOS/.test(agent)
      ? "Firefox"
      : /Chrome\/|CriOS/.test(agent)
        ? "Chrome"
        : /Safari\//.test(agent)
          ? "Safari"
          : "ブラウザ";
  return os ? `${browser}（${os}）` : browser;
}
