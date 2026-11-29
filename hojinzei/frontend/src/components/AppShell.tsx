"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api, clearSession, getToken, getUser, type SessionUser } from "@/lib/api";
import type { Meta } from "@/lib/types";
import { cx, Spinner } from "./ui";
import { Autocomplete, Breadcrumbs, Hamburger, Modal, type Suggest } from "./fx";

type Ctx = { user: SessionUser; meta: Meta };
const AppCtx = createContext<Ctx | null>(null);

export function useApp(): Ctx {
  const c = useContext(AppCtx);
  if (!c) throw new Error("AppShell の外で使われています");
  return c;
}

const ROLE_LABEL: Record<string, string> = { admin: "管理者", reviewer: "レビュー担当者", staff: "担当者" };

export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!getToken()) {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
      return;
    }
    const user = getUser();
    api<Meta>("/meta")
      .then((meta) => user && setCtx({ user, meta }))
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
    // 初回だけ確認する
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function logout() {
    try {
      await api("/auth/logout", { method: "POST" });
    } catch {
      /* すでに無効でも構わない */
    }
    clearSession();
    router.replace("/login");
  }

  const nav = [
    { href: "/home", label: "ホーム", code: "HOME", desc: "アプリの一覧と月の流れ", active: pathname.startsWith("/home") },
    { href: "/", label: "顧問先一覧", code: "CLNT", desc: "法人税申告のドラフト", active: pathname === "/" || pathname.startsWith("/companies") || pathname.startsWith("/years") },
    ...(ctx?.user.role !== "staff" ? [{ href: "/office", label: "事務所ボード", code: "BORD", desc: "全顧問先の状況", active: pathname.startsWith("/office") }] : []),
    { href: "/claude", label: "Claude で記帳", code: "OPUS", desc: "Opus 5.5 が freee を読み、承認した案だけ登録", active: pathname.startsWith("/claude") },
    { href: "/autopilot", label: "全自動（決算・年調）", code: "AUTO", desc: "決算・年末調整の下ごしらえ", active: pathname.startsWith("/autopilot") },
    { href: "/rules", label: "税率・法令", code: "RULE", desc: "税率表と法令の確認", active: pathname.startsWith("/rules") },
    ...(ctx?.user.role === "admin" ? [{ href: "/admin/users", label: "利用者", code: "USER", desc: "利用者と権限", active: pathname.startsWith("/admin") }] : []),
  ];
  const crumbs = breadcrumbs(pathname, nav);

  const [menu, setMenu] = useState(false);
  const [search, setSearch] = useState(false);
  const [apps, setApps] = useState<Suggest[]>([]);
  useEffect(() => setMenu(false), [pathname]);
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearch(true); }
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, []);
  useEffect(() => {
    if (!search || apps.length || !ctx) return;
    api<{ apps: { id: string; title: string; step: string; summary: string; kind: string; page?: string; url?: string; allowed: boolean }[] }>("/apps")
      .then((d) => setApps(d.apps.filter((a) => a.allowed).map((a) => ({
        id: `app-${a.id}`, label: a.title, sub: `${a.step}・${a.summary}`, group: "APP", keywords: a.id,
        href: a.kind === "page" ? a.page : `/home?app=${a.id}`,
      }))))
      .catch(() => undefined);
  }, [search, apps.length, ctx]);
  const suggestions: Suggest[] = [
    ...nav.map((n) => ({ id: `nav-${n.code}`, label: n.label, sub: n.desc, group: n.code, href: n.href })),
    ...apps,
  ];

  return (
    <div className="min-h-screen">
      <header className="fx-glass sticky top-0 z-30 border-x-0 border-t-0">
        <div className="mx-auto flex max-w-[1600px] items-center gap-3 px-4 py-2.5">
          <Hamburger open={menu} onClick={() => setMenu((m) => !m)} />
          <Link href="/home" className="group flex items-center gap-2.5">
            <span className="fx-pulse relative flex h-8 w-8 items-center justify-center rounded-xl text-sm font-bold text-[#04111f]"
              style={{ background: "linear-gradient(135deg, var(--neon-cyan), var(--neon-violet))" }}>法</span>
            <span className="leading-tight">
              <span className="fx-eyebrow block text-[9px]">ACCOUNTING OS</span>
              <span className="fx-title block whitespace-nowrap text-sm font-semibold">会計アプリ（統合）</span>
            </span>
          </Link>
          <nav className="ml-2 hidden gap-0.5 xl:flex">
            {nav.map((n) => (
              <Link key={n.href} href={n.href}
                className={cx("relative whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13px] transition", n.active ? "text-cyan-700" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900")}>
                {n.label}
                {n.active ? <span className="absolute inset-x-3 -bottom-[11px] h-0.5 rounded-full bg-[var(--neon-cyan)] shadow-[0_0_10px_var(--neon-cyan)]" /> : null}
              </Link>
            ))}
          </nav>
          <button onClick={() => setSearch(true)} data-testid="global-search"
            className="ml-auto flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-500 transition hover:border-cyan-200 hover:text-slate-800">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
            <span className="hidden 2xl:inline">画面・アプリを探す</span>
            <kbd className="fx-mono rounded border border-slate-300 px-1 text-[10px]">Ctrl K</kbd>
          </button>
          <div className="flex items-center gap-3 text-sm">
            {ctx && (
              <span className="hidden items-center gap-2 whitespace-nowrap text-slate-700 md:flex">
                <span className="h-2 w-2 rounded-full bg-[var(--neon-lime)] shadow-[0_0_8px_var(--neon-lime)]" />
                {ctx.user.display_name}
                <span className="hidden text-xs text-slate-500 2xl:inline">（{ROLE_LABEL[ctx.user.role]}）</span>
              </span>
            )}
            <button onClick={logout} className="whitespace-nowrap rounded-lg px-2 py-1 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900">
              ログアウト
            </button>
          </div>
        </div>
      </header>

      {/* ハンバーガーメニュー：左から滑り出す */}
      <div className={cx("fixed inset-0 z-40 transition", menu ? "pointer-events-auto" : "pointer-events-none")} aria-hidden={!menu}>
        <div className={cx("absolute inset-0 bg-[#0a1228]/50 backdrop-blur-sm transition-opacity duration-300", menu ? "opacity-100" : "opacity-0")} onClick={() => setMenu(false)} />
        <aside className={cx("fx-glass absolute left-0 top-0 flex h-full w-80 max-w-[85vw] flex-col p-4 transition-transform duration-500 ease-[cubic-bezier(.2,.8,.2,1)]", menu ? "translate-x-0" : "-translate-x-full")}
          data-testid="drawer" aria-label="メニュー">
          <div className="mb-4 flex items-center justify-between">
            <span className="fx-eyebrow">NAVIGATION</span>
            <Hamburger open={menu} onClick={() => setMenu(false)} />
          </div>
          <nav className="space-y-1">
            {nav.map((n, k) => (
              <Link key={n.href} href={n.href} data-testid={`drawer-${n.code}`}
                className={cx("group flex items-center gap-3 rounded-xl border px-3 py-2.5 transition", menu && "fx-rise",
                  n.active ? "border-cyan-200 bg-cyan-50" : "border-transparent hover:border-slate-200 hover:bg-slate-50")}
                style={{ ["--i" as string]: k }}>
                <span className={cx("fx-mono w-11 text-[10px]", n.active ? "text-cyan-700" : "text-slate-400")}>{n.code}</span>
                <span className="flex-1">
                  <span className="block text-sm font-medium text-slate-900">{n.label}</span>
                  <span className="block text-xs text-slate-500">{n.desc}</span>
                </span>
                <span className="text-slate-400 transition group-hover:translate-x-1 group-hover:text-cyan-700">→</span>
              </Link>
            ))}
          </nav>
          <p className="mt-auto text-[11px] leading-relaxed text-slate-500">
            申告の提出と会計ソフトへの登録は、人が確かめてから行います。外部への通信は freee の公式 API だけです。
          </p>
        </aside>
      </div>

      <Modal open={search} onClose={() => setSearch(false)} title="画面・アプリを探す" eyebrow="QUICK SEARCH">
        <Autocomplete items={suggestions} placeholder="例：きちょう、年調、ボード…" autoFocus testid="search"
          onPick={(s) => { setSearch(false); if (s.href) router.push(s.href); }} />
        <p className="mt-3 text-xs text-slate-500">↑↓ で選び Enter で開きます。ひらがな・カタカナどちらでも探せます。</p>
      </Modal>

      <main key={pathname} className="fx-page mx-auto max-w-[1600px] px-4 py-5">
        {crumbs.length > 1 ? <Breadcrumbs items={crumbs} /> : null}
        {err && <div className="rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{err}</div>}
        {ctx ? <AppCtx.Provider value={ctx}>{children}</AppCtx.Provider> : !err && <Spinner />}
      </main>
      <footer className="mx-auto max-w-[1600px] px-4 pb-6 text-xs text-slate-500">
        このシステムは申告書のドラフト作成を支援するものです。最終的な申告内容は税理士等が確認・承認してください。電子申告・納税の送信は行いません。
      </footer>
    </div>
  );
}

const SUB: [RegExp, string][] = [
  [/^\/companies\/[^/]+/, "顧問先"],
  [/^\/years\/[^/]+/, "事業年度"],
  [/^\/admin\/users/, "利用者"],
];

function breadcrumbs(pathname: string, nav: { href: string; label: string; active: boolean }[]) {
  const items: { href?: string; label: string }[] = [{ href: "/home", label: "ホーム" }];
  if (pathname.startsWith("/home")) return items;
  const top = nav.find((n) => n.active && n.href !== "/home");
  if (top) items.push({ href: top.href, label: top.label });
  for (const [re, label] of SUB) if (re.test(pathname) && top?.label !== label) items.push({ href: pathname.match(re)![0], label });
  const rest = pathname.split("/").filter(Boolean);
  const tail = rest[rest.length - 1];
  const TAIL: Record<string, string> = { review: "レビュー", "trial-balance": "試算表", opening: "期首", adjustments: "加算・減算", "tax-inputs": "税額の入力", documents: "資料", return: "申告書" };
  if (tail && TAIL[tail]) items.push({ label: TAIL[tail] });
  return items;
}
