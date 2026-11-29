"use client";

/* 近未来の UI 部品：モーダル・アコーディオン・カルーセル・ラジオボタン・プルダウン・オートコンプリート・プルトゥリフレッシュ・
   パンくずリスト・ハンバーガーメニュー・インフォグラフィック（数の増える表示・リング・棒・流れ図）。
   外部のライブラリは使わない。キーボードと読み上げに対応し、動きを減らす設定では動きを止める（globals.css）。 */

import Link from "next/link";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { cx } from "./ui";

export function usePrefersReducedMotion() {
  const [r, setR] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(prefers-reduced-motion: reduce)");
    setR(m.matches);
    const f = () => setR(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  return r;
}

/* ------------------------------------------------------------------ モーダル */
export function Modal({ open, onClose, title, eyebrow, children, footer, wide }: {
  open: boolean; onClose: () => void; title: ReactNode; eyebrow?: string; children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => {
      const r = ref.current;
      if (!r || r.contains(document.activeElement)) return;
      (r.querySelector<HTMLElement>("[data-autofocus]") ?? r.querySelector<HTMLElement>("input") ?? r.querySelector<HTMLElement>("button,a"))?.focus();
    }, 30);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
      if (e.key === "Tab" && ref.current) {
        const f = [...ref.current.querySelectorAll<HTMLElement>("a,button,input,select,textarea,[tabindex]:not([tabindex='-1'])")].filter((x) => !x.hasAttribute("disabled"));
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => { window.clearTimeout(t); document.removeEventListener("keydown", onKey); document.body.style.overflow = ""; prev?.focus?.(); };
  }, [open]);
  if (!open || typeof document === "undefined") return null;
  // 画面切り替えの動き（transform）の中に置くと重なり順が閉じ込められるため、body の直下に出す
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center" data-testid="modal">
      <div className="fx-fade absolute inset-0 bg-[rgb(10_18_40/0.55)] backdrop-blur-sm" onClick={onClose} aria-hidden="true" />
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId}
        className={cx("fx-pop fx-glass fx-glow relative max-h-[88vh] w-full overflow-auto rounded-2xl", wide ? "max-w-3xl" : "max-w-xl")}>
        <div className="sticky top-0 z-10 flex items-start gap-3 border-b border-slate-200 bg-[var(--glass-strong)] px-5 py-4 backdrop-blur">
          <div className="min-w-0 flex-1">
            {eyebrow ? <div className="fx-eyebrow mb-1">{eyebrow}</div> : null}
            <h2 id={titleId} className="text-base font-semibold text-slate-900">{title}</h2>
          </div>
          <button onClick={onClose} aria-label="閉じる" className="rounded-full p-1.5 text-slate-500 transition hover:rotate-90 hover:bg-slate-100 hover:text-slate-900" data-testid="modal-close">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div className="px-5 py-4">{children}</div>
        {footer ? <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-3">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------ アコーディオン */
export function Accordion({ items, defaultOpen, multiple = true, testid }: {
  items: { id: string; title: ReactNode; meta?: ReactNode; body: ReactNode }[]; defaultOpen?: string[]; multiple?: boolean; testid?: string;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set(defaultOpen ?? []));
  const toggle = (id: string) => setOpen((o) => {
    const n = new Set(multiple ? o : []);
    if (o.has(id)) n.delete(id); else n.add(id);
    return n;
  });
  return (
    <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200" data-testid={testid}>
      {items.map((it) => {
        const on = open.has(it.id);
        return (
          <div key={it.id} className={cx("transition-colors", on && "bg-slate-50")}>
            <button className="flex w-full items-center gap-3 px-4 py-3 text-left text-sm hover:bg-slate-50" aria-expanded={on} onClick={() => toggle(it.id)} data-testid={`acc-${it.id}`}>
              <span className={cx("flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-cyan-200 text-cyan-700 transition-transform duration-300", on && "rotate-45")}>
                <svg width="10" height="10" viewBox="0 0 10 10" stroke="currentColor" strokeWidth="1.6"><path d="M5 1v8M1 5h8" /></svg>
              </span>
              <span className="min-w-0 flex-1 font-medium text-slate-800">{it.title}</span>
              {it.meta ? <span className="shrink-0 text-xs text-slate-500">{it.meta}</span> : null}
            </button>
            <div className={cx("grid transition-[grid-template-rows] duration-300 ease-out", on ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}>
              <div className="overflow-hidden"><div className="px-4 pb-4 pl-12 text-sm text-slate-700">{it.body}</div></div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ カルーセル */
export function Carousel({ slides, interval = 6000, label, testid }: { slides: ReactNode[]; interval?: number; label: string; testid?: string }) {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const reduced = usePrefersReducedMotion();
  const start = useRef<number | null>(null);
  const n = slides.length;
  const go = useCallback((k: number) => setI(((k % n) + n) % n), [n]);
  useEffect(() => {
    if (paused || reduced || n < 2) return;
    const t = window.setInterval(() => setI((x) => (x + 1) % n), interval);
    return () => window.clearInterval(t);
  }, [paused, reduced, n, interval]);
  return (
    <section aria-roledescription="カルーセル" aria-label={label} className="relative" data-testid={testid}
      onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}
      onKeyDown={(e) => { if (e.key === "ArrowRight") go(i + 1); if (e.key === "ArrowLeft") go(i - 1); }}
      onPointerDown={(e) => { start.current = e.clientX; }}
      onPointerUp={(e) => { if (start.current !== null && Math.abs(e.clientX - start.current) > 50) go(i + (e.clientX < start.current ? 1 : -1)); start.current = null; }}>
      <div className="overflow-hidden rounded-2xl">
        <div className="flex transition-transform duration-700 ease-[cubic-bezier(.2,.8,.2,1)]" style={{ transform: `translateX(-${i * 100}%)` }}>
          {slides.map((s, k) => (
            <div key={k} className="w-full shrink-0" role="group" aria-roledescription="スライド" aria-label={`${k + 1} / ${n}`} aria-hidden={k !== i}>{s}</div>
          ))}
        </div>
      </div>
      {n > 1 ? (
        <div className="mt-3 flex items-center justify-center gap-3">
          <button onClick={() => go(i - 1)} aria-label="前へ" className="rounded-full border border-slate-300 p-1.5 text-slate-600 transition hover:border-cyan-200 hover:text-cyan-700" data-testid="carousel-prev">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"><path d="M15 6l-6 6 6 6" /></svg>
          </button>
          <div className="flex gap-1.5" role="tablist">
            {slides.map((_, k) => (
              <button key={k} role="tab" aria-selected={k === i} aria-label={`${k + 1}枚目`} onClick={() => go(k)}
                className={cx("h-1.5 rounded-full transition-all duration-500", k === i ? "w-8 bg-[var(--neon-cyan)] shadow-[0_0_12px_var(--neon-cyan)]" : "w-3 bg-slate-300 hover:bg-slate-400")} />
            ))}
          </div>
          <button onClick={() => go(i + 1)} aria-label="次へ" className="rounded-full border border-slate-300 p-1.5 text-slate-600 transition hover:border-cyan-200 hover:text-cyan-700" data-testid="carousel-next">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"><path d="M9 6l6 6-6 6" /></svg>
          </button>
        </div>
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------------ ラジオボタン（光る区切りの選択） */
export function RadioGroup<T extends string>({ name, value, onChange, options, label }: {
  name: string; value: T; onChange: (v: T) => void; options: { value: T; label: string; count?: number }[]; label: string;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="fx-eyebrow mb-1.5">{label}</legend>
      <div className="relative inline-flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1" role="radiogroup">
        {options.map((o) => {
          const on = o.value === value;
          return (
            <label key={o.value} className={cx("relative cursor-pointer select-none rounded-lg px-3 py-1.5 text-sm transition-all duration-300",
              on ? "bg-[linear-gradient(135deg,rgb(94_242_255/.22),rgb(167_139_250/.22))] text-slate-900 shadow-[0_0_0_1px_rgb(94_242_255/.45),0_0_18px_-4px_var(--neon-cyan)]" : "text-slate-600 hover:text-slate-900")}>
              <input type="radio" className="peer sr-only" name={name} value={o.value} checked={on} onChange={() => onChange(o.value)} data-testid={`radio-${name}-${o.value}`} />
              <span className="inline-flex items-center gap-1.5">
                <span className={cx("h-2 w-2 rounded-full border transition", on ? "border-transparent bg-[var(--neon-cyan)] shadow-[0_0_8px_var(--neon-cyan)]" : "border-slate-400")} />
                {o.label}
                {o.count !== undefined ? <span className="fx-mono text-[10px] text-slate-500">{o.count}</span> : null}
              </span>
              <span className="pointer-events-none absolute inset-0 rounded-lg peer-focus-visible:ring-2 peer-focus-visible:ring-cyan-200" />
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/* ------------------------------------------------------------------ プルダウンメニュー（リストボックス） */
export function Dropdown<T extends string>({ value, onChange, options, label, testid }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: string; hint?: string }[]; label: string; testid?: string;
}) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const cur = options.find((o) => o.value === value) ?? options[0];
  useEffect(() => {
    const f = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", f);
    return () => document.removeEventListener("mousedown", f);
  }, []);
  const pick = (k: number) => { onChange(options[k].value); setOpen(false); };
  return (
    <div ref={ref} className="relative min-w-[13rem]" data-testid={testid}>
      <div className="fx-eyebrow mb-1.5" id={`${id}-l`}>{label}</div>
      <button type="button" aria-haspopup="listbox" aria-expanded={open} aria-labelledby={`${id}-l`}
        onClick={() => { setOpen((o) => !o); setHi(Math.max(0, options.indexOf(cur))); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); if (!open) setOpen(true); setHi((h) => Math.min(options.length - 1, h + 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
          if (e.key === "Enter" && open) { e.preventDefault(); pick(hi); }
          if (e.key === "Escape") setOpen(false);
        }}
        className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800 transition hover:border-cyan-200">
        <span>{cur.label}</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" className={cx("transition-transform duration-300", open && "rotate-180")}><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {open ? (
        <ul role="listbox" className="fx-pop fx-glass fx-glow absolute z-40 mt-2 max-h-72 w-full overflow-auto rounded-xl p-1">
          {options.map((o, k) => (
            <li key={o.value} role="option" aria-selected={o.value === value} onMouseEnter={() => setHi(k)} onClick={() => pick(k)} data-testid={`${testid}-opt-${o.value}`}
              className={cx("cursor-pointer rounded-lg px-3 py-2 text-sm transition", k === hi ? "bg-cyan-100 text-slate-900" : "text-slate-700", o.value === value && "font-semibold")}>
              <div className="flex items-center gap-2">{o.value === value ? <span className="text-cyan-700">✓</span> : <span className="w-3" />}{o.label}</div>
              {o.hint ? <div className="pl-5 text-xs text-slate-500">{o.hint}</div> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ オートコンプリート */
export type Suggest = { id: string; label: string; sub?: string; group?: string; href?: string; onPick?: () => void; keywords?: string };

/** 漢字の読み（ひらがなで探せるように）。会計アプリでよく使う言葉だけ */
const READING: [string, string][] = [
  ["記帳", "きちょう"], ["年末調整", "ねんまつちょうせい ねんちょう"], ["年調", "ねんちょう"], ["決算", "けっさん"], ["申告", "しんこく"],
  ["自計化", "じけいか"], ["事務所", "じむしょ"], ["顧問先", "こもんさき"], ["税率", "ぜいりつ"], ["法令", "ほうれい"], ["利用者", "りようしゃ"],
  ["全自動", "ぜんじどう"], ["拡張", "かくちょう"], ["取得", "しゅとく"], ["照合", "しょうごう"], ["月次", "げつじ"], ["試算表", "しさんひょう"],
  ["仕訳", "しわけ"], ["連携", "れんけい"], ["固定資産", "こていしさん"], ["給与", "きゅうよ"],
];
export function withReading(s: string) {
  return s + " " + READING.filter(([k]) => s.includes(k)).map(([, r]) => r).join(" ");
}

export function normalizeJa(s: string) {
  return s.normalize("NFKC").toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/\s+/g, "");
}

export function Autocomplete({ items, placeholder, onPick, value, onChange, testid, autoFocus }: {
  items: Suggest[]; placeholder: string; onPick?: (s: Suggest) => void; value?: string; onChange?: (v: string) => void; testid?: string; autoFocus?: boolean;
}) {
  const [q, setQ] = useState(value ?? "");
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => { if (value !== undefined) setQ(value); }, [value]);
  useEffect(() => {
    const f = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", f);
    return () => document.removeEventListener("mousedown", f);
  }, []);
  const hits = useMemo(() => {
    const n = normalizeJa(q);
    if (!n) return items.slice(0, 8);
    return items
      .map((it) => {
        const hay = normalizeJa(withReading(`${it.label} ${it.sub ?? ""} ${it.keywords ?? ""}`));
        const at = hay.indexOf(n);
        return { it, score: at < 0 ? -1 : at === 0 ? 3 : normalizeJa(it.label).includes(n) ? 2 : 1 };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((x) => x.it);
  }, [q, items]);
  const pick = (s: Suggest) => { setOpen(false); setQ(s.label); onChange?.(s.label); onPick?.(s); s.onPick?.(); };
  const mark = (label: string) => {
    if (!q) return label;
    const i = label.normalize("NFKC").toLowerCase().indexOf(q.normalize("NFKC").toLowerCase());
    if (i < 0) return label;
    return <>{label.slice(0, i)}<mark className="rounded bg-cyan-200 px-0.5 text-slate-900">{label.slice(i, i + q.length)}</mark>{label.slice(i + q.length)}</>;
  };
  return (
    <div ref={ref} className="relative w-full" data-testid={testid}>
      <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 transition focus-within:border-cyan-200 focus-within:shadow-[0_0_0_3px_rgb(94_242_255/.15)]">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-cyan-700"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <input role="combobox" aria-expanded={open} aria-controls={`${id}-lb`} aria-autocomplete="list" autoFocus={autoFocus}
          className="w-full bg-transparent py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:outline-none focus:!shadow-none" placeholder={placeholder} value={q}
          onChange={(e) => { setQ(e.target.value); onChange?.(e.target.value); setOpen(true); setHi(0); }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setHi((h) => Math.min(hits.length - 1, h + 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
            if (e.key === "Enter" && open && hits[hi]) { e.preventDefault(); pick(hits[hi]); }
            if (e.key === "Escape") setOpen(false);
          }}
          data-testid={testid ? `${testid}-input` : undefined} />
        {q ? <button aria-label="消す" className="text-slate-500 hover:text-slate-900" onClick={() => { setQ(""); onChange?.(""); }}>×</button> : null}
      </div>
      {open && hits.length ? (
        <ul id={`${id}-lb`} role="listbox" className="fx-pop fx-glass fx-glow absolute z-40 mt-2 max-h-80 w-full overflow-auto rounded-xl p-1">
          {hits.map((s, k) => (
            <li key={s.id} role="option" aria-selected={k === hi} onMouseEnter={() => setHi(k)} onMouseDown={(e) => { e.preventDefault(); pick(s); }}
              className={cx("cursor-pointer rounded-lg px-3 py-2 transition", k === hi ? "bg-cyan-100" : "")} data-testid={testid ? `${testid}-opt-${s.id}` : undefined}>
              <div className="flex items-center gap-2 text-sm text-slate-900">
                {s.group ? <span className="fx-mono rounded border border-slate-300 px-1 text-[10px] text-slate-500">{s.group}</span> : null}
                <span>{mark(s.label)}</span>
              </div>
              {s.sub ? <div className="truncate text-xs text-slate-500">{s.sub}</div> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ プルトゥリフレッシュ */
export function PullToRefresh({ onRefresh, children }: { onRefresh: () => Promise<unknown> | void; children: ReactNode }) {
  const [pull, setPull] = useState(0);
  const [busy, setBusy] = useState(false);
  const start = useRef<number | null>(null);
  const LIMIT = 80;
  const begin = (y: number) => { if (window.scrollY <= 0 && !busy) start.current = y; };
  const move = (y: number) => { if (start.current === null) return; const d = Math.max(0, y - start.current); setPull(Math.min(120, d * 0.55)); };
  const end = async () => {
    if (start.current === null) return;
    start.current = null;
    if (pull >= LIMIT * 0.75) {
      setBusy(true); setPull(56);
      try { await onRefresh(); } finally { setBusy(false); setPull(0); }
    } else setPull(0);
  };
  // マウス：一番上でホイールを上に回し続けても引っ張れる
  const wheel = useRef(0);
  const onWheel = (e: React.WheelEvent) => {
    if (window.scrollY > 0 || busy || e.deltaY >= 0) { wheel.current = 0; return; }
    wheel.current += -e.deltaY;
    setPull(Math.min(120, wheel.current * 0.3));
    window.clearTimeout((onWheel as unknown as { t?: number }).t);
    (onWheel as unknown as { t?: number }).t = window.setTimeout(async () => {
      const p = Math.min(120, wheel.current * 0.3); wheel.current = 0;
      if (p >= LIMIT * 0.75) { setBusy(true); setPull(56); try { await onRefresh(); } finally { setBusy(false); setPull(0); } } else setPull(0);
    }, 180);
  };
  const ratio = Math.min(1, pull / LIMIT);
  return (
    <div onTouchStart={(e) => begin(e.touches[0].clientY)} onTouchMove={(e) => move(e.touches[0].clientY)} onTouchEnd={end}
      onPointerDown={(e) => { if (e.pointerType === "mouse" && e.button === 0 && (e.target as HTMLElement).closest("[data-ptr-handle]")) begin(e.clientY); }}
      onPointerMove={(e) => { if (e.pointerType === "mouse") move(e.clientY); }} onPointerUp={end} onWheel={onWheel}>
      <div className="flex items-center justify-center overflow-hidden transition-[height] duration-200" style={{ height: pull }} aria-live="polite" data-testid="ptr">
        <div className="flex items-center gap-2 text-xs text-cyan-700">
          <svg width="22" height="22" viewBox="0 0 24 24" className={cx(busy && "fx-spin")} style={{ transform: busy ? undefined : `rotate(${ratio * 360}deg)` }}>
            <circle cx="12" cy="12" r="9" fill="none" stroke="rgb(94 242 255 / .2)" strokeWidth="2.5" />
            <circle cx="12" cy="12" r="9" fill="none" stroke="var(--neon-cyan)" strokeWidth="2.5" strokeLinecap="round" strokeDasharray={`${ratio * 56} 100`} />
          </svg>
          <span className="fx-mono">{busy ? "更新しています…" : ratio >= 0.75 ? "離すと更新" : "引っ張って更新"}</span>
        </div>
      </div>
      <div style={{ transform: `translateY(${busy ? 0 : pull * 0.15}px)` }} className="transition-transform duration-200">{children}</div>
    </div>
  );
}

/* ------------------------------------------------------------------ パンくずリスト */
export function Breadcrumbs({ items }: { items: { href?: string; label: string }[] }) {
  return (
    <nav aria-label="パンくずリスト" className="mb-3" data-testid="breadcrumbs">
      <ol className="flex flex-wrap items-center gap-1 text-xs">
        {items.map((it, k) => (
          <li key={k} className="fx-rise flex items-center gap-1" style={{ ["--i" as string]: k }}>
            {k > 0 ? <span className="text-slate-400" aria-hidden="true">›</span> : null}
            {it.href && k < items.length - 1 ? (
              <Link href={it.href} className="rounded px-1.5 py-0.5 text-slate-500 transition hover:bg-slate-100 hover:text-cyan-700">{it.label}</Link>
            ) : (
              <span aria-current={k === items.length - 1 ? "page" : undefined} className="rounded border border-cyan-200 bg-cyan-50 px-1.5 py-0.5 text-cyan-700">{it.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/* ------------------------------------------------------------------ ハンバーガーメニュー（ボタン） */
export function Hamburger({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-label={open ? "メニューを閉じる" : "メニューを開く"} aria-expanded={open} data-testid="hamburger"
      className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 transition hover:border-cyan-200 hover:shadow-[0_0_16px_-4px_var(--neon-cyan)]">
      <span className="relative block h-3.5 w-4">
        <span className={cx("absolute left-0 h-0.5 w-4 rounded bg-slate-800 transition-all duration-300", open ? "top-1.5 rotate-45" : "top-0")} />
        <span className={cx("absolute left-0 top-1.5 h-0.5 rounded bg-[var(--neon-cyan)] transition-all duration-300", open ? "w-0 opacity-0" : "w-3")} />
        <span className={cx("absolute left-0 h-0.5 w-4 rounded bg-slate-800 transition-all duration-300", open ? "top-1.5 -rotate-45" : "top-3")} />
      </span>
    </button>
  );
}

/* ------------------------------------------------------------------ インフォグラフィック */
export function useCountUp(target: number, ms = 1200) {
  const [v, setV] = useState(0);
  const reduced = usePrefersReducedMotion();
  useEffect(() => {
    if (reduced) { setV(target); return; }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / ms);
      setV(Math.round(target * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms, reduced]);
  return v;
}

export function Stat({ value, label, unit, tone = "cyan", i = 0, testid }: { value: number; label: string; unit?: string; tone?: "cyan" | "violet" | "pink" | "lime"; i?: number; testid?: string }) {
  const v = useCountUp(value);
  const color = { cyan: "var(--neon-cyan)", violet: "var(--neon-violet)", pink: "var(--neon-pink)", lime: "var(--neon-lime)" }[tone];
  return (
    <div className="fx-rise fx-glass fx-edge fx-scan rounded-2xl p-4" style={{ ["--i" as string]: i }} data-testid={testid}>
      <div className="fx-eyebrow" style={{ color }}>{label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className="fx-mono text-3xl font-semibold text-slate-900" style={{ textShadow: `0 0 18px ${color}` }}>{v}</span>
        {unit ? <span className="text-xs text-slate-500">{unit}</span> : null}
      </div>
    </div>
  );
}

export function Ring({ parts, size = 132, label, center }: { parts: { value: number; color: string; label: string }[]; size?: number; label: string; center?: ReactNode }) {
  const total = parts.reduce((a, p) => a + p.value, 0) || 1;
  const r = size / 2 - 10, C = 2 * Math.PI * r;
  const [shown, setShown] = useState(false);
  useEffect(() => { const t = window.setTimeout(() => setShown(true), 60); return () => window.clearTimeout(t); }, []);
  let off = 0;
  return (
    <figure className="flex items-center gap-4" aria-label={label}>
      <div className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgb(148 170 220 / .12)" strokeWidth="12" />
          {parts.map((p, k) => {
            const len = (p.value / total) * C;
            const el = (
              <circle key={k} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={p.color} strokeWidth="12" strokeLinecap="butt"
                strokeDasharray={`${shown ? len : 0} ${C}`} strokeDashoffset={-off}
                style={{ transition: `stroke-dasharray 1.1s cubic-bezier(.2,.8,.2,1) ${k * 120}ms`, filter: `drop-shadow(0 0 6px ${p.color})` }} />
            );
            off += len;
            return el;
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{center}</div>
      </div>
      <figcaption className="space-y-1 text-xs">
        {parts.map((p, k) => (
          <div key={k} className="flex items-center gap-2 text-slate-700">
            <span className="h-2 w-2 rounded-full" style={{ background: p.color, boxShadow: `0 0 8px ${p.color}` }} />
            {p.label}<span className="fx-mono text-slate-500">{p.value}</span>
          </div>
        ))}
      </figcaption>
    </figure>
  );
}

export function Bars({ rows }: { rows: { label: string; value: number; color?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const [shown, setShown] = useState(false);
  useEffect(() => { const t = window.setTimeout(() => setShown(true), 60); return () => window.clearTimeout(t); }, []);
  return (
    <div className="space-y-2">
      {rows.map((r, k) => (
        <div key={r.label} className="grid grid-cols-[7.5rem_1fr_2rem] items-center gap-2 text-xs">
          <span className="truncate text-slate-600">{r.label}</span>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full" style={{
              width: shown ? `${(r.value / max) * 100}%` : 0, transition: `width 1s cubic-bezier(.2,.8,.2,1) ${k * 90}ms`,
              background: `linear-gradient(90deg, ${r.color ?? "var(--neon-cyan)"}, var(--neon-violet))`, boxShadow: `0 0 10px ${r.color ?? "var(--neon-cyan)"}`,
            }} />
          </div>
          <span className="fx-mono text-right text-slate-700">{r.value}</span>
        </div>
      ))}
    </div>
  );
}

/** 月の流れ：段をつなぐ線に光が流れる */
export function FlowLine({ steps, active, onPick }: { steps: { key: string; label: string; count: number }[]; active?: string; onPick?: (k: string) => void }) {
  return (
    <div className="relative" data-testid="flow">
      <svg className="pointer-events-none absolute left-0 top-6 h-2 w-full" preserveAspectRatio="none" viewBox="0 0 100 2" aria-hidden="true">
        <line x1="2" y1="1" x2="98" y2="1" stroke="rgb(94 242 255 / .18)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        <line x1="2" y1="1" x2="98" y2="1" stroke="var(--neon-cyan)" strokeWidth="2" className="fx-dash" vectorEffect="non-scaling-stroke" />
      </svg>
      <ol className="relative grid gap-2" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((s, k) => {
          const on = active === s.key;
          return (
            <li key={s.key} className="fx-rise flex flex-col items-center text-center" style={{ ["--i" as string]: k }}>
              <button onClick={() => onPick?.(s.key)} aria-pressed={on}
                className={cx("fx-mono relative flex h-12 w-12 items-center justify-center rounded-full border text-sm font-semibold transition-all duration-300",
                  on ? "border-transparent bg-[var(--neon-cyan)] text-[#04111f] shadow-[0_0_24px_var(--neon-cyan)]" : "fx-pulse border-cyan-200 bg-[var(--glass-strong)] text-cyan-700 hover:scale-110")}>
                {String(k + 1).padStart(2, "0")}
              </button>
              <span className="mt-2 text-xs font-medium text-slate-800">{s.label}</span>
              <span className="fx-mono text-[10px] text-slate-500">{s.count} apps</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** 押したところから広がる光（ボタン用） */
export function useRipple() {
  return (e: React.MouseEvent<HTMLElement>) => {
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    const s = document.createElement("span");
    const d = Math.max(r.width, r.height);
    s.className = "fx-ripple";
    s.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
    el.appendChild(s);
    window.setTimeout(() => s.remove(), 650);
  };
}
