"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, download } from "@/lib/api";
import { Badge, Button, ErrorBox, Spinner, cx, ripple } from "@/components/ui";
import { Accordion, Autocomplete, Bars, Carousel, Dropdown, FlowLine, Modal, PullToRefresh, RadioGroup, Ring, Stat, normalizeJa, withReading, type Suggest } from "@/components/fx";

type App = {
  id: string; title: string; step: string; kind: "html" | "download" | "page"; summary: string; how: string[]; doc: string;
  allowed: boolean; available: boolean; network?: string; url?: string; version?: string; file?: string; sha256?: string; page?: string; missing?: string[];
};
type Handoff = { from: string; to: string; what: string; how: string; check: string };
type Apps = { apps: App[]; apps_url: string; notes: string[]; handoffs: Handoff[]; pending: string[] };
type Kind = "all" | App["kind"];
type Sort = "flow" | "name" | "ready";

const KIND_LABEL: Record<App["kind"], string> = { html: "別のタブ", download: "ダウンロード", page: "この画面の中" };
const KIND_COLOR: Record<App["kind"], string> = { html: "var(--neon-cyan)", download: "var(--neon-violet)", page: "var(--neon-pink)" };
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
  const [stamp, setStamp] = useState<string>("");

  const load = useCallback(async () => {
    try {
      const d = await api<Apps>("/apps");
      setData(d);
      setErr(null);
      setStamp(new Date().toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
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

  const slides = [
    <Slide key="s1" eyebrow="ONE ENTRANCE" title="記帳から年末調整まで、ひとつの入口" tone="var(--neon-cyan)"
      body="記帳 → 記帳のレビュー → 月次のレビュー → 決算・申告 → 年末調整。事務所の会計アプリを、月の流れの順に並べました。" />,
    <Slide key="s2" eyebrow="FILE HANDOFF" title="アプリの間は、ファイルで受け渡し" tone="var(--neon-violet)"
      body={`受け渡しは ${data?.handoffs.length ?? 0} 本。外部のサーバーは通しません。外部への通信は、各アプリに書いた freee の公式 API などだけです。`} />,
    <Slide key="s3" eyebrow="HUMAN IN THE LOOP" title="最後は、人が確かめてから" tone="var(--neon-pink)"
      body="申告の提出と、会計ソフトへの登録は、必ず人が確かめてから行います。アプリは下ごしらえと点検までを受け持ちます。" />,
    <Slide key="s4" eyebrow="PENDING" title={`事務所で決めること：${data?.pending.length ?? 0} 件`} tone="var(--neon-lime)"
      body="決まるまでは、架空データと開発用テスト事業所だけで使ってください（本番の顧問先データでは使わない）。" />,
  ];

  return (
    <PullToRefresh onRefresh={load}>
      <div className="space-y-6">
        {/* ヒーロー */}
        <section className="grid gap-5 lg:grid-cols-[1.1fr_1fr]">
          <div className="fx-rise flex flex-col justify-center" data-ptr-handle>
            <div className="fx-eyebrow">ACCOUNTING OS · MONTHLY FLOW</div>
            <h1 className="mt-2 text-3xl font-bold leading-tight text-slate-900 md:text-4xl">
              ホーム<span className="fx-title">（会計アプリ）</span>
            </h1>
            <p className="mt-3 max-w-xl text-sm leading-relaxed text-slate-600">
              事務所の会計アプリを、月の流れの順に並べています。番号を押すとその段だけを表示します。下に引っ張る（マウスは上でホイールを上へ）と最新の状態に更新します。
            </p>
            <div className="fx-mono mt-3 flex items-center gap-2 text-[11px] text-slate-500">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--neon-lime)] shadow-[0_0_8px_var(--neon-lime)]" />
              SYNCED {stamp || "--:--:--"}
            </div>
          </div>
          <div className="fx-rise" style={{ ["--i" as string]: 2 }}>
            <Carousel slides={slides} label="会計アプリの特徴" testid="carousel" />
          </div>
        </section>

        {data?.pending?.length ? (
          <div className="fx-rise fx-scan flex flex-wrap items-center gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="home-pending" style={{ ["--i" as string]: 3 }}>
            <span className="fx-eyebrow !text-amber-700">未決定</span>
            <b>事務所で決めること：</b>
            {data.pending.map((p) => <span key={p} className="rounded-full border border-amber-300 px-2 py-0.5 text-xs">{p}</span>)}
            <span className="text-xs">決まるまでは架空データと開発用テスト事業所だけで使ってください。</span>
          </div>
        ) : null}

        <ErrorBox message={err} />
        {!data && !err ? <Spinner label="読み込んでいます…" /> : null}

        {data ? (
          <>
            {/* インフォグラフィック */}
            <section className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="stats">
              <Stat value={apps.length} label="APPS" unit="アプリ" tone="cyan" i={0} testid="stat-apps" />
              <Stat value={ready} label="READY" unit="すぐ使える" tone="lime" i={1} testid="stat-ready" />
              <Stat value={data.handoffs.length} label="HANDOFFS" unit="受け渡し" tone="violet" i={2} />
              <Stat value={data.pending.length} label="PENDING" unit="未決定" tone="pink" i={3} />
            </section>

            <section className="fx-rise fx-glass rounded-2xl p-5" style={{ ["--i" as string]: 4 }}>
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <div className="fx-eyebrow">MONTHLY FLOW</div>
                  <h2 className="text-sm font-semibold text-slate-900">月の流れ</h2>
                </div>
                {step ? <button className="text-xs text-cyan-700 hover:underline" onClick={() => setStep(null)} data-testid="flow-clear">すべての段を表示</button> : null}
              </div>
              <FlowLine steps={steps.map((s) => ({ key: s, label: s, count: apps.filter((a) => a.step === s).length }))} active={step ?? undefined}
                onPick={(k) => setStep((x) => (x === k ? null : k))} />
              <div className="mt-6 grid gap-6 border-t border-slate-200 pt-5 md:grid-cols-2">
                <Ring label="アプリの開き方" size={140}
                  parts={(["html", "download", "page"] as const).map((k) => ({ value: apps.filter((a) => a.kind === k).length, color: KIND_COLOR[k], label: KIND_LABEL[k] }))}
                  center={<><span className="fx-mono text-2xl font-semibold text-slate-900">{apps.length}</span><span className="fx-eyebrow text-[8px]">APPS</span></>} />
                <Bars rows={steps.map((s, k) => ({ label: s, value: apps.filter((a) => a.step === s).length, color: STEP_COLOR[k % STEP_COLOR.length] }))} />
              </div>
            </section>

            {/* 絞り込み */}
            <section className="fx-rise fx-glass relative z-20 grid gap-4 rounded-2xl p-4 lg:grid-cols-[1fr_auto_auto] lg:items-end" style={{ ["--i" as string]: 5 }}>
              <div>
                <div className="fx-eyebrow mb-1.5">SEARCH</div>
                <Autocomplete items={suggest} placeholder="アプリを探す（例：きちょう、年調、freee）" value={q} onChange={setQ} testid="app-search"
                  onPick={(s) => { const a = apps.find((x) => x.id === s.id); if (a) setDetail(a); }} />
              </div>
              <RadioGroup name="kind" label="開き方" value={kind} onChange={setKind}
                options={[{ value: "all", label: "すべて", count: apps.length }, ...(["html", "download", "page"] as const).map((k) => ({ value: k, label: KIND_LABEL[k], count: apps.filter((a) => a.kind === k).length }))]} />
              <Dropdown label="並べ方" value={sort} onChange={setSort} testid="sort"
                options={[{ value: "flow", label: "月の流れの順", hint: "記帳 → 年末調整" }, { value: "name", label: "名前の順", hint: "五十音" }, { value: "ready", label: "使えるものを先に", hint: "権限・ファイルあり" }]} />
            </section>

            {/* アプリのカード */}
            <ol className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="home-steps" key={`${kind}-${sort}-${step}`}>
              {shown.map((a, k) => (
                <li key={a.id} className="fx-rise" style={{ ["--i" as string]: k }}>
                  <AppCard a={a} busy={busy} get={get} onDetail={() => setDetail(a)} color={STEP_COLOR[steps.indexOf(a.step) % STEP_COLOR.length]} />
                </li>
              ))}
              {!shown.length ? <li className="col-span-full rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">条件に合うアプリはありません。</li> : null}
            </ol>

            {/* 受け渡しと注意 */}
            <section className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
              <div className="fx-glass rounded-2xl p-4">
                <div className="fx-eyebrow">DATA HANDOFF</div>
                <h2 className="mb-3 text-sm font-semibold text-slate-900">アプリの間の受け渡し（ファイル。外部のサーバーは通しません）</h2>
                <div data-testid="home-handoffs">
                  <Accordion testid="handoffs" multiple
                    items={data.handoffs.map((h, i) => ({
                      id: `h${i}`,
                      title: <span className="flex flex-wrap items-center gap-2">{h.from}<span className="fx-mono text-cyan-700">──▶</span>{h.to}</span>,
                      meta: h.what,
                      body: (
                        <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1 text-xs">
                          <dt className="text-slate-500">渡すもの</dt><dd>{h.what}</dd>
                          <dt className="text-slate-500">やり方</dt><dd>{h.how}</dd>
                          <dt className="text-slate-500">人の確認</dt><dd>{h.check}</dd>
                        </dl>
                      ),
                    }))} />
                </div>
              </div>
              <div className="fx-glass rounded-2xl p-4">
                <div className="fx-eyebrow">NOTES</div>
                <h2 className="mb-3 text-sm font-semibold text-slate-900">使うときの注意</h2>
                <Accordion testid="notes" multiple={false} defaultOpen={["n0"]}
                  items={data.notes.map((n, i) => ({ id: `n${i}`, title: n.length > 28 ? `${n.slice(0, 28)}…` : n, body: n }))} />
              </div>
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
                      {detail.sha256 ? <p className="fx-mono break-all text-slate-500">sha256 {detail.sha256}</p> : null}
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

function Slide({ eyebrow, title, body, tone }: { eyebrow: string; title: string; body: string; tone: string }) {
  return (
    <div className="fx-glass fx-scan relative h-48 overflow-hidden rounded-2xl p-6">
      <div className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full opacity-40 blur-3xl" style={{ background: tone }} />
      <div className="fx-eyebrow" style={{ color: tone }}>{eyebrow}</div>
      <h3 className="mt-2 text-lg font-semibold text-slate-900">{title}</h3>
      <p className="mt-2 text-sm leading-relaxed text-slate-600">{body}</p>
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
