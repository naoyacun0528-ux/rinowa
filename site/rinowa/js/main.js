// 依存ライブラリなし。
// 動きはすべて「いまのスクロール位置」から毎回計算する。時間で再生する仕掛けは使わない。
// だから、指に合わせて進み、戻せば逆に戻る。
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const ease = (t) => 1 - Math.pow(1 - t, 3);
  const lerp = (a, b, t) => a + (b - a) * t;

  const nav = $("#gnav");
  const heroEl = $(".hero");
  const rv = $$("[data-rv]").map((el) => ({ el, d: +(el.dataset.rvD || 0), shift: 0 }));
  const slides = $$("[data-slide]");

  // ---- 見てみる（画面に留まる端末）
  const story = $("[data-story]");
  const steps = story ? $$(".step", story) : [];
  const shots = story ? $$("[data-shot]", story) : [];
  const dots = story ? $$(".story-dots li", story) : [];
  const storyPhone = story ? $(".story-device .phone", story) : null;

  function storyFrame(vh) {
    const r = story.getBoundingClientRect();
    const p = clamp(-r.top / (r.height - vh));
    const n = steps.length;
    // 場面の頭と終わりで少し止まり、あいだはスクロールに合わせて入れ替わる
    let u = clamp((p - 0.06) / 0.88) * (n - 1);
    if (reduce) u = Math.round(u);
    else {
      const f = Math.min(Math.floor(u), n - 1), t = clamp((u - f - 0.2) / 0.6);
      u = f + (f >= n - 1 ? 0 : t * t * (3 - 2 * t));
    }

    steps.forEach((s, i) => {
      const d = u - i, t = clamp(1 - (Math.abs(d) - 0.12) / 0.3);
      s.style.opacity = t.toFixed(3);
      s.style.transform = `translate3d(0,${(-d * 70).toFixed(1)}px,0)`;
      s.style.pointerEvents = t > 0.5 ? "auto" : "none";
    });
    // 画面は指でスワイプするように、縦に流れて入れ替わる（重ならないので濁らない）
    shots.forEach((im, i) => {
      const d = u - i;
      im.style.opacity = Math.abs(d) < 1 ? "1" : "0";
      im.style.transform = `translate3d(0,${(-d * 100).toFixed(2)}%,0)`;
    });
    dots.forEach((d, i) => d.classList.toggle("on", i === Math.round(u)));

    // 近づいてくるあいだ、端末が少しずつ大きく
    if (storyPhone) {
      const e = ease(clamp(1 - r.top / vh));
      storyPhone.style.transform = `scale(${(0.86 + 0.14 * e).toFixed(3)})`;
    }
  }

  function frame() {
    const vh = innerHeight, y = scrollY;

    // 上端の細い進捗線
    const max = document.documentElement.scrollHeight - vh;
    nav.style.setProperty("--sp", max > 0 ? (y / max).toFixed(4) : 0);

    // ヒーロー: 下へ進むほど端末が上がり、左右へ開く。戻せばそのまま戻る
    if (heroEl) heroEl.style.setProperty("--h", clamp(y / (heroEl.offsetHeight * 0.8)).toFixed(4));

    // 現れ方: 画面に入る量そのもの。出ていけば戻る
    if (!reduce) {
      for (const it of rv) {
        const top = it.el.getBoundingClientRect().top - it.shift;
        const e = ease(clamp((vh * 0.94 - top - it.d * 40) / (vh * 0.24)));
        it.shift = (1 - e) * 46;
        it.el.style.opacity = e < 1 ? e.toFixed(3) : "";
        it.el.style.transform = e < 1 ? `translate3d(0,${it.shift.toFixed(1)}px,0)` : "";
      }
      for (const im of slides) {
        const r = im.getBoundingClientRect();
        const k = ease(clamp((vh * 0.95 - r.top) / (vh * 0.6)));
        im.style.transform = `translate3d(${((1 - k) * 90).toFixed(1)}px,0,0)`;
      }
    }

    if (story && steps.length) storyFrame(vh);
  }

  let ticking = false;
  const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(() => { ticking = false; frame(); }); } };
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("resize", onScroll);
  addEventListener("pageshow", onScroll);
  addEventListener("load", onScroll);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(onScroll);
  frame();

  // ------------------------------------------------------------ 動画（見えている間だけ再生。スクロールには連動させない）
  const vids = $$("video[data-live]");
  const still = (v) => { v.pause(); v.removeAttribute("autoplay"); v.poster = "img/live-rich.webp"; };
  if (reduce) vids.forEach(still);
  else if ("IntersectionObserver" in window && vids.length) {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const v = e.target;
        if (e.isIntersecting) { const p = v.play(); if (p && p.catch) p.catch(() => still(v)); }
        else v.pause();
      }
    }, { threshold: 0.01 });
    vids.forEach((v) => io.observe(v));
  }

  // ------------------------------------------------------------ 鍵をかける様子（イメージ）
  const input = $("#sealInput"), out = $("#sealOut"), open = $("#sealOpen"), openText = $("#sealOpenText");
  if (input && out && open) {
    const enc = new TextEncoder(), dec = new TextDecoder();
    const MARKS = "◆◇●○■□▲△▼▽◈◉◎✦✧❖";
    const toMarks = (u8) => [...u8].map((b) => MARKS[b & 15] + MARKS[b >> 4]).join("");
    const subtle = globalThis.crypto && crypto.subtle;
    let key = null, last = null, opened = false, seq = 0;

    async function seal() {
      const n = ++seq, text = input.value;
      if (!text) { out.textContent = "…"; last = null; return; }
      if (subtle) {
        key = key || await subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(text)));
        if (n !== seq) return;
        last = { iv, ct };
        out.textContent = toMarks(ct.slice(0, 22));
      } else {
        last = null;
        out.textContent = toMarks(crypto.getRandomValues(new Uint8Array(22)));
      }
      if (opened) closeSeal();
    }
    function closeSeal() { opened = false; open.classList.remove("opened"); openText.textContent = "タップして開く"; }
    async function openSeal() {
      if (opened) { closeSeal(); return; }
      opened = true; open.classList.add("opened");
      let text = input.value;
      if (subtle && last && key) {
        try { text = dec.decode(await subtle.decrypt({ name: "AES-GCM", iv: last.iv }, key, last.ct)); } catch { /* そのまま */ }
      }
      openText.textContent = "";
      const chars = [...text];
      let i = 0;
      const step = () => { if (!opened) return; openText.textContent = chars.slice(0, ++i).join(""); if (i < chars.length) setTimeout(step, reduce ? 0 : 45); };
      step();
    }
    input.addEventListener("input", seal);
    open.addEventListener("click", openSeal);
    seal();
  }

  // ------------------------------------------------------------ 手ざわり（触って振動する端末でだけ見せる）
  const hap = $("#hap");
  if (hap && typeof navigator.vibrate === "function" && matchMedia("(pointer: coarse)").matches) {
    hap.hidden = false;
    const patterns = { send: [14], recv: [8, 36, 10], undo: [6, 28, 6, 28, 18] };
    hap.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-hap]");
      if (b) navigator.vibrate(patterns[b.dataset.hap]);
    });
  }
})();
