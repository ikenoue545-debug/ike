"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, download } from "@/lib/api";
import { Badge, Button, ErrorBox, Spinner, cx, ripple } from "@/components/ui";
import { Accordion, Autocomplete, Dropdown, Modal, PullToRefresh, RadioGroup, normalizeJa, withReading, type Suggest } from "@/components/fx";

type App = {
  id: string; title: string; step: string; kind: "html" | "download" | "page"; summary: string; how: string[]; doc: string;
  allowed: boolean; available: boolean; network?: string; url?: string; version?: string; file?: string; sha256?: string; page?: string; missing?: string[];
};
type Handoff = { from: string; to: string; what: string; how: string; check: string };
type Apps = { apps: App[]; apps_url: string; notes: string[]; handoffs: Handoff[]; pending: string[] };
type Kind = "all" | App["kind"];
type Sort = "flow" | "name" | "ready";

const KIND_LABEL: Record<App["kind"], string> = { html: "別のタブ", download: "ダウンロード", page: "この画面の中" };
const STEP_COLOR = ["var(--neon-cyan)", "#38bdf8", "var(--neon-violet)", "var(--neon-pink)", "#fb923c", "var(--neon-lime)"];

export default function HomePage() {
  const [data, setData] = useState<Apps | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>("all");
  const [sort, setSort] = useState<Sort>("flow");
  const [step, setStep] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [detail, setDetail] = useState<App | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await api<Apps>("/apps");
      setData(d);
      setErr(null);
      return d;
    } catch (e) {
      setErr(String((e as Error).message || e));
    }
  }, []);

  useEffect(() => {
    load().then((d) => {
      // 全体の検索から「?app=…」で来たら、そのアプリの詳しい説明を開く
      const id = new URLSearchParams(window.location.search).get("app");
      const a = d?.apps.find((x) => x.id === id);
      if (a) setDetail(a);
    });
  }, [load]);

  async function get(a: App) {
    setBusy(a.id);
    setErr(null);
    try {
      await download(`/apps/download/${a.id}`, `${a.id}.zip`);
    } catch (e) {
      setErr(String((e as Error).message || e));
    } finally {
      setBusy(null);
    }
  }

  const apps = useMemo(() => data?.apps ?? [], [data]);
  const steps = useMemo(() => [...new Set(apps.map((a) => a.step))], [apps]);
  const ready = apps.filter((a) => a.allowed && a.available).length;
  const shown = useMemo(() => {
    const n = normalizeJa(q);
    const xs = apps.filter((a) =>
      (kind === "all" || a.kind === kind) &&
      (!step || a.step === step) &&
      (!n || normalizeJa(withReading(`${a.title} ${a.summary} ${a.step} ${a.id}`)).includes(n)));
    if (sort === "name") return [...xs].sort((a, b) => a.title.localeCompare(b.title, "ja"));
    if (sort === "ready") return [...xs].sort((a, b) => Number(b.allowed && b.available) - Number(a.allowed && a.available));
    return xs;
  }, [apps, kind, step, q, sort]);
  const suggest: Suggest[] = apps.map((a) => ({ id: a.id, label: a.title, sub: `${a.step}・${a.summary}`, group: KIND_LABEL[a.kind], keywords: a.id }));

  const count = (k: Kind) => (k === "all" ? apps.length : apps.filter((a) => a.kind === k).length);
  return (
    <PullToRefresh onRefresh={load}>
      <div className="space-y-4">
        {/* 見出しと数字（1行） */}
        <section className="flex flex-wrap items-end justify-between gap-3" data-ptr-handle>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">ホーム</h1>
            <p className="text-sm text-slate-600">記帳から年末調整まで、事務所の会計アプリを月の流れの順に並べています。</p>
          </div>
          {data ? (
            <dl className="flex gap-5 text-sm" data-testid="stats">
              <Num label="アプリ" value={apps.length} testid="stat-apps" />
              <Num label="すぐ使える" value={ready} />
              <Num label="未決定" value={data.pending.length} tone="text-amber-700" />
            </dl>
          ) : null}
        </section>

        {data?.pending?.length ? (
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900" data-testid="home-pending">
            <b>事務所で決めること（未決定）：</b>{data.pending.join("、")}。決まるまでは架空データと開発用テスト事業所だけで使ってください。
          </div>
        ) : null}

        <ErrorBox message={err} />
        {!data && !err ? <Spinner label="読み込んでいます…" /> : null}

        {data ? (
          <>
            {/* 絞り込み（1か所にまとめる） */}
            <section className="fx-glass relative z-20 space-y-3 rounded-xl p-3">
              <div className="grid gap-3 lg:grid-cols-[1fr_auto_auto] lg:items-end">
                <Autocomplete items={suggest} placeholder="アプリを探す（例：きちょう、年調、freee）" value={q} onChange={setQ} testid="app-search"
                  onPick={(s) => { const a = apps.find((x) => x.id === s.id); if (a) setDetail(a); }} />
                <RadioGroup name="kind" label="開き方" value={kind} onChange={setKind}
                  options={[{ value: "all", label: "すべて", count: count("all") }, ...(["html", "download", "page"] as const).map((k) => ({ value: k, label: KIND_LABEL[k], count: count(k) }))]} />
                <Dropdown label="並べ方" value={sort} onChange={setSort} testid="sort"
                  options={[{ value: "flow", label: "月の流れの順" }, { value: "name", label: "名前の順" }, { value: "ready", label: "使えるものを先に" }]} />
              </div>
              <div className="flex flex-wrap items-center gap-1.5" data-testid="flow">
                <span className="mr-1 text-xs text-slate-500">月の流れ：</span>
                <button onClick={() => setStep(null)} data-testid="flow-clear"
                  className={cx("rounded-full border px-3 py-1 text-xs", !step ? "border-cyan-200 bg-cyan-100 text-cyan-800" : "border-slate-300 text-slate-600 hover:border-cyan-200")}>すべて</button>
                {steps.map((s) => (
                  <button key={s} onClick={() => setStep((x) => (x === s ? null : s))} aria-pressed={step === s}
                    className={cx("rounded-full border px-3 py-1 text-xs", step === s ? "border-cyan-200 bg-cyan-100 text-cyan-800" : "border-slate-300 text-slate-600 hover:border-cyan-200")}>
                    {s}<span className="ml-1 text-slate-500">{apps.filter((a) => a.step === s).length}</span>
                  </button>
                ))}
              </div>
            </section>

            {/* アプリ（必要なことだけ。詳しくはモーダル） */}
            <ol className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" data-testid="home-steps">
              {shown.map((a, k) => (
                <li key={a.id} className="fx-rise" style={{ ["--i" as string]: k }}>
                  <AppCard a={a} busy={busy} get={get} onDetail={() => setDetail(a)} color={STEP_COLOR[steps.indexOf(a.step) % STEP_COLOR.length]} />
                </li>
              ))}
              {!shown.length ? <li className="col-span-full rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">条件に合うアプリはありません。</li> : null}
            </ol>

            {/* 受け渡しと注意（閉じておく） */}
            <section className="fx-glass rounded-xl p-3" data-testid="home-handoffs">
              <Accordion testid="more" items={[
                { id: "h0", title: `アプリの間の受け渡し（${data.handoffs.length}本・ファイルで。外部のサーバーは通しません）`, body: (
                  <ul className="space-y-1.5 text-xs">
                    {data.handoffs.map((h, i) => <li key={i}><b>{h.from} → {h.to}</b>：{h.what}（{h.how}。人の確認：{h.check}）</li>)}
                  </ul>
                ) },
                { id: "n0", title: "使うときの注意", body: <ul className="list-disc space-y-1 pl-4 text-xs">{data.notes.map((n, i) => <li key={i}>{n}</li>)}</ul> },
              ]} />
            </section>
          </>
        ) : null}

        <Modal open={!!detail} onClose={() => setDetail(null)} title={detail?.title} eyebrow={detail ? `${detail.step} · ${KIND_LABEL[detail.kind]}` : undefined} wide
          footer={detail ? <><Button variant="ghost" onClick={() => setDetail(null)}>閉じる</Button>{action(detail, busy, get)}</> : null}>
          {detail ? (
            <div className="space-y-4" data-testid="app-detail">
              <p className="text-sm text-slate-700">{detail.summary}</p>
              <Accordion testid="detail" defaultOpen={["how"]} multiple={false}
                items={[
                  { id: "how", title: "使い方", meta: `${detail.how.length} 手順`, body: detail.how.length ? <ol className="list-decimal space-y-1 pl-5">{detail.how.map((h, i) => <li key={i}>{h}</li>)}</ol> : "この画面の中で使います。" },
                  { id: "net", title: "外部への通信", meta: detail.network ? "あり" : "なし", body: detail.network ?? "外部への通信はありません。" },
                  { id: "file", title: "ファイルと説明書", meta: detail.version ? `v${detail.version}` : undefined, body: (
                    <div className="space-y-1 text-xs">
                      {detail.file ? <p>ファイル：{detail.file}</p> : null}
                      {detail.sha256 ? <p className="font-mono break-all text-slate-500">sha256 {detail.sha256}</p> : null}
                      {detail.doc ? <p>説明書：{detail.doc}</p> : null}
                      {detail.missing?.length ? <p className="text-rose-700">ないファイル：{detail.missing.join("、")}</p> : null}
                      {!detail.file && !detail.doc ? <p>この画面の中の機能です。</p> : null}
                    </div>
                  ) },
                ]} />
            </div>
          ) : null}
        </Modal>
      </div>
    </PullToRefresh>
  );
}

function Num({ label, value, tone, testid }: { label: string; value: number; tone?: string; testid?: string }) {
  return (
    <div className="text-right" data-testid={testid}>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className={cx("fx-mono text-xl font-bold", tone ?? "text-slate-900")}>{value}</dd>
    </div>
  );
}

function AppCard({ a, busy, get, onDetail, color }: { a: App; busy: string | null; get: (a: App) => void; onDetail: () => void; color: string }) {
  return (
    <article className="fx-glass fx-edge group flex h-full flex-col rounded-2xl p-4 transition duration-300 hover:-translate-y-1 hover:shadow-[0_18px_50px_-20px_rgb(94_242_255/.5)]" data-testid={`app-${a.id}`}>
      <div className="flex items-start gap-3">
        <span className="mt-0.5 h-10 w-1 shrink-0 rounded-full" style={{ background: color, boxShadow: `0 0 12px ${color}` }} />
        <div className="min-w-0 flex-1">
          <div className="fx-eyebrow" style={{ color }}>{a.step}</div>
          <h3 className="text-base font-semibold text-slate-900">{a.title}</h3>
        </div>
        <span className={cx("h-2.5 w-2.5 shrink-0 rounded-full", a.allowed && a.available ? "fx-pulse bg-[var(--neon-lime)]" : "bg-slate-400")}
          title={a.allowed && a.available ? "使えます" : "使えません"} />
      </div>
      <p className="mt-2 line-clamp-3 flex-1 text-sm text-slate-600">{a.summary}</p>
      <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
        <Badge className="bg-slate-100 text-slate-700 ring-slate-500/20">{a.kind === "html" ? "別のタブで開く" : a.kind === "download" ? "PC・Chrome に入れる" : "この画面の中"}</Badge>
        {a.version ? <Badge className="bg-sky-100 text-sky-800 ring-sky-600/20">v{a.version}</Badge> : null}
        {a.network ? <Badge className="bg-violet-100 text-violet-800 ring-violet-600/20">外部通信あり</Badge> : null}
        {!a.available ? <Badge className="bg-red-100 text-red-800 ring-red-600/20">ファイルがありません</Badge> : null}
        {!a.allowed ? <Badge className="bg-slate-100 text-slate-500 ring-slate-500/20">管理者・レビュー担当者だけ</Badge> : null}
      </div>
      <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-200 pt-3">
        <button onClick={onDetail} className="text-xs text-cyan-700 transition hover:translate-x-0.5 hover:underline" data-testid={`detail-${a.id}`}>詳しく見る →</button>
        {action(a, busy, get)}
      </div>
    </article>
  );
}

const OPEN = "fx-btn-primary relative overflow-hidden rounded-xl px-3.5 py-1.5 text-sm font-semibold text-[#04111f] transition hover:-translate-y-px";

function action(a: App, busy: string | null, get: (a: App) => void) {
  if (!a.allowed || !a.available) return null;
  if (a.kind === "page" && a.page) return <Link href={a.page} onClick={ripple} className={OPEN} data-testid={`open-${a.id}`}>開く</Link>;
  if (a.kind === "html" && a.url)
    return <a href={a.url} target="_blank" rel="noopener noreferrer" onClick={ripple} className={OPEN} data-testid={`open-${a.id}`}>開く（別のタブ）</a>;
  return <Button onClick={() => get(a)} disabled={busy === a.id} data-testid={`get-${a.id}`}>{busy === a.id ? "作っています…" : "ZIP をダウンロード"}</Button>;
}
