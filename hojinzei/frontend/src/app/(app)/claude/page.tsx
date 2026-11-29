"use client";

// Claude で記帳：この PC の中継役（127.0.0.1:47615）経由で、Claude Code（Opus 5.5）が freee を読み、登録案を出す。
// 人が承認した案だけを、Opus 5.5 が freee に登録する（中継役のフックが、承認した中身と違う登録・許可していない事業所を止める）。
// この画面はバックエンド（/api）を通さず、中継役とだけ話す。ペアリングコードは sessionStorage（ブラウザを閉じると消える）。

import { useCallback, useEffect, useState } from "react";
import { useApp } from "@/components/AppShell";
import { Badge, Button, ErrorBox, Notice, TextInput, cx } from "@/components/ui";
import { Accordion, Dropdown, Modal, Stat } from "@/components/fx";

const BRIDGE = "http://127.0.0.1:47615";
const CODE_KEY = "hojinzei.bridge";

type Status = { ok: boolean; version: string; freee: { enabled: boolean; companies: number[]; model: string | null; busy: boolean; models?: { id: string; label: string }[] } };
type Line = { side: "debit" | "credit"; account: string; account_item_id: number | null; tax: string; tax_code: number | null; amount: number; partner: string; partner_id: number | null; description: string };
type Proposal = { id?: string; hash?: string; body?: unknown; date: string; summary: string; reason: string; lines: Line[]; balanced: boolean; debit: number; credit: number; ready: boolean; registered?: { at: string; status: string } | null };
type Finding = { title: string; detail: string; severity: "high" | "medium" | "low"; refs: string[] };
type Answer = { answer: string; findings: Finding[]; proposals: Proposal[]; model: string; company_id: number; api_calls: number | null };
type Registered = { status: "registered" | "unknown" | "not_sent"; manual_journal_id: number | null; message: string; at: string };

const TEMPLATES = [
  { label: "今月の記帳の点検", q: "今月の取引と振替伝票を読んで、二重計上・科目の誤り・税区分の誤り・未決済のまま残っているものを探してください。直すべきものは振替伝票の登録案にしてください。" },
  { label: "未処理の明細", q: "口座の明細のうち、まだ取引になっていない（未処理の）ものを一覧にして、登録すべき仕訳の案を出してください。" },
  { label: "税区分の確認", q: "今月の費用の取引で、科目と税区分の組み合わせがおかしいもの（例：交際費が対象外、10%と8%の取り違え）を探して、修正の振替伝票の案を出してください。" },
  { label: "前月との比較", q: "今月と前月の試算表（損益計算書）を比べて、大きく増減した科目と、その理由になっている取引を教えてください。" },
];
const SEV: Record<Finding["severity"], [string, string]> = {
  high: ["重要", "bg-rose-100 text-rose-800 ring-rose-600/20"],
  medium: ["要確認", "bg-amber-100 text-amber-800 ring-amber-600/20"],
  low: ["参考", "bg-sky-100 text-sky-800 ring-sky-600/20"],
};
const yen = (n: number) => n.toLocaleString("ja-JP");
const label = (id: string) => ({ "claude-opus-5-5": "Opus 5.5", "claude-fable-5-2": "Fable 5.2", "claude-sonnet-5-5": "Sonnet 5.5", "claude-haiku-5-5": "Haiku 5.5" } as Record<string, string>)[id] ?? id;

async function bridge<T>(path: string, code: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(BRIDGE + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "X-Bridge-Code": code, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "omit",
      cache: "no-store",
    });
  } catch {
    throw new Error("中継役につながりません。この PC で「Claude照合を起動.bat」を動かしてください。");
  }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.ok) throw new Error(j?.reason ?? `中継役がエラーを返しました（${r.status}）`);
  return j as T;
}

export default function ClaudePage() {
  const { user } = useApp();
  const [code, setCode] = useState("");
  const [status, setStatus] = useState<Status | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [company, setCompany] = useState<string>("");
  const [model, setModel] = useState<string>("claude-opus-5-5");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [question, setQuestion] = useState(TEMPLATES[0].q);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [approve, setApprove] = useState<Proposal | null>(null);
  const [checked, setChecked] = useState(false);
  const [done, setDone] = useState<Record<string, Registered>>({});

  const connect = useCallback(async (c: string) => {
    setErr(null);
    try {
      const s = await bridge<Status>("/v1/status", c);
      setStatus(s);
      sessionStorage.setItem(CODE_KEY, c);
      if (s.freee.companies.length) setCompany((x) => x || String(s.freee.companies[0]));
      if (s.freee.model) setModel((m) => (s.freee.models?.some((x) => x.id === m) ? m : s.freee.model!));
    } catch (e) {
      setStatus(null);
      setErr((e as Error).message);
    }
  }, []);

  useEffect(() => {
    const c = sessionStorage.getItem(CODE_KEY);
    if (c) { setCode(c); connect(c); }
  }, [connect]);

  async function ask() {
    setBusy(true);
    setErr(null);
    setAnswer(null);
    try {
      setAnswer(await bridge<Answer>("/v1/freee/ask", code, { question, company_id: Number(company), model, start: start || undefined, end: end || undefined }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function register(p: Proposal) {
    setBusy(true);
    setErr(null);
    try {
      const r = await bridge<Registered>("/v1/freee/register", code, { id: p.id, hash: p.hash, approver: user.display_name, model: answer?.model });
      setDone((d) => ({ ...d, [p.id!]: r }));
      setApprove(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const f = status?.freee;
  const ready = answer?.proposals.filter((p) => p.ready).length ?? 0;
  return (
    <div className="space-y-5">
      <div className="fx-rise">
        <div className="fx-eyebrow">CLAUDE × FREEE</div>
        <h1 className="text-2xl font-bold text-slate-900">Claude で記帳</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">
          この PC の Claude Code（標準は Opus 5.5。Fable・Sonnet・Haiku も選べます。あなたのプランの枠の中で、追加料金なし）が freee を読み、気になる点と振替伝票の登録案を出します。
          freee に登録するのは、あなたが案を確かめて承認したものだけです。承認した中身と違う登録・許可していない事業所への登録は、中継役が止めます。
        </p>
      </div>

      <Notice tone="warning">事務所で決めること（会社ごとの仕訳方針・顧問先の同意など）が決まるまでは、開発用テスト事業所と架空データだけで使ってください。</Notice>

      {/* 接続 */}
      <section className="fx-rise fx-glass rounded-2xl p-4" style={{ ["--i" as string]: 1 }} data-testid="bridge-connect">
        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-[18rem] flex-1 text-sm">
            <span className="fx-eyebrow mb-1.5 block">PAIRING CODE</span>
            <TextInput type="password" value={code} onChange={(e) => setCode(e.target.value)} placeholder="中継役の黒い画面に出るペアリングコード" data-testid="bridge-code" />
          </label>
          <Button variant="primary" onClick={() => connect(code)} disabled={!code} data-testid="bridge-connect-btn">つなぐ</Button>
          <span className="flex items-center gap-2 text-xs text-slate-600">
            <span className={cx("h-2 w-2 rounded-full", status ? "fx-pulse bg-[var(--neon-lime)]" : "bg-slate-400")} />
            {status ? `中継役 v${status.version}・${f?.enabled ? `freee の事業所 ${f.companies.join("、")}` : "freee の事業所が未登録"}` : "まだつないでいません"}
          </span>
        </div>
        {status && !f?.enabled ? (
          <p className="mt-3 text-xs text-amber-800">中継役を <code className="fx-mono">--freee-company &lt;開発用テスト事業所の ID&gt;</code> 付きで1回起動してください（README の「Claude で記帳」）。</p>
        ) : null}
      </section>

      <ErrorBox message={err} />

      {f?.enabled ? (
        <section className="fx-rise fx-glass relative z-10 space-y-4 rounded-2xl p-4" style={{ ["--i" as string]: 2 }}>
          <div className="grid gap-4 md:grid-cols-[16rem_14rem_1fr_1fr]">
            <Dropdown label="モデル" value={model} onChange={setModel} testid="model"
              options={(f.models?.length ? f.models : [{ id: "claude-opus-5-5", label: "Opus 5.5" }]).map((m) => ({ value: m.id, label: m.label.replace(/（.*$/, ""), hint: m.label.match(/（(.*)）/)?.[1] }))} />
            <Dropdown label="事業所（許可したものだけ）" value={company} onChange={setCompany} testid="company"
              options={f.companies.map((c) => ({ value: String(c), label: `事業所 ${c}` }))} />
            <label className="text-sm"><span className="fx-eyebrow mb-1.5 block">FROM</span><TextInput type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
            <label className="text-sm"><span className="fx-eyebrow mb-1.5 block">TO</span><TextInput type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
          </div>
          <div>
            <div className="fx-eyebrow mb-1.5">REQUEST</div>
            <div className="mb-2 flex flex-wrap gap-1.5">
              {TEMPLATES.map((t) => (
                <button key={t.label} onClick={() => setQuestion(t.q)} className={cx("rounded-full border px-3 py-1 text-xs transition", question === t.q ? "border-cyan-200 bg-cyan-50 text-cyan-700" : "border-slate-300 text-slate-600 hover:border-cyan-200")}>
                  {t.label}
                </button>
              ))}
            </div>
            <textarea value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={2000} rows={4} data-testid="question"
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none" />
          </div>
          <div className="flex items-center gap-3">
            <Button variant="primary" onClick={ask} disabled={busy || !question.trim() || !company} data-testid="ask">
              {busy ? `${label(model)} が freee を読んでいます…` : `${label(model)} に頼む（freee は読むだけ）`}
            </Button>
            <span className="fx-mono text-[11px] text-slate-500">MODEL {model}</span>
          </div>
          {busy ? <div className="h-1 overflow-hidden rounded-full bg-slate-100"><div className="fx-btn-primary h-full w-1/3 animate-[fx-scan_1.6s_ease-in-out_infinite]" /></div> : null}
        </section>
      ) : null}

      {answer ? (
        <div className="space-y-4" data-testid="answer">
          <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat value={answer.findings.length} label="FINDINGS" unit="気になる点" tone="pink" i={0} />
            <Stat value={answer.findings.filter((x) => x.severity === "high").length} label="HIGH" unit="重要" tone="violet" i={1} />
            <Stat value={answer.proposals.length} label="PROPOSALS" unit="登録案" tone="cyan" i={2} />
            <Stat value={ready} label="READY" unit="承認できる案" tone="lime" i={3} />
          </section>
          <section className="fx-rise fx-glass rounded-2xl p-4">
            <div className="fx-eyebrow">ANSWER · {answer.model}</div>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">{answer.answer}</p>
          </section>
          {answer.findings.length ? (
            <section className="fx-rise fx-glass rounded-2xl p-4">
              <div className="fx-eyebrow mb-2">FINDINGS</div>
              <Accordion testid="findings" items={answer.findings.map((x, i) => ({
                id: `f${i}`, title: <span className="flex items-center gap-2"><Badge className={SEV[x.severity][1]}>{SEV[x.severity][0]}</Badge>{x.title}</span>,
                meta: x.refs.join("・"), body: <p className="whitespace-pre-wrap">{x.detail}</p>,
              }))} />
            </section>
          ) : null}
          <section className="grid gap-4 lg:grid-cols-2">
            {answer.proposals.map((p, i) => {
              const r = p.id ? done[p.id] : undefined;
              return (
                <article key={i} className="fx-rise fx-glass fx-edge rounded-2xl p-4" style={{ ["--i" as string]: i }} data-testid={`proposal-${i}`}>
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="fx-eyebrow">PROPOSAL {String(i + 1).padStart(2, "0")} · {p.date || "日付なし"}</div>
                      <h3 className="text-base font-semibold text-slate-900">{p.summary}</h3>
                    </div>
                    {r ? <Badge className={r.status === "registered" ? "bg-emerald-100 text-emerald-800 ring-emerald-600/20" : "bg-amber-100 text-amber-800 ring-amber-600/20"}>
                      {r.status === "registered" ? `登録済み #${r.manual_journal_id}` : r.status === "unknown" ? "結果を freee で確認" : "送っていません"}</Badge>
                      : p.registered ? <Badge className="bg-emerald-100 text-emerald-800 ring-emerald-600/20">登録済み</Badge>
                      : p.ready ? <Badge className="bg-cyan-100 text-cyan-800 ring-cyan-600/20">承認できます</Badge>
                      : <Badge className="bg-slate-100 text-slate-600 ring-slate-500/20">{p.balanced ? "ID が足りない" : "貸借が合わない"}</Badge>}
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{p.reason}</p>
                  <table className="mt-3 w-full text-xs">
                    <thead><tr className="border-b border-slate-200 text-left text-slate-500"><th className="py-1">借/貸</th><th>科目</th><th>税区分</th><th className="text-right">金額</th></tr></thead>
                    <tbody>
                      {p.lines.map((l, k) => (
                        <tr key={k} className="border-b border-slate-100 align-top">
                          <td className="py-1">{l.side === "debit" ? "借方" : "貸方"}</td>
                          <td>{l.account}<span className="fx-mono ml-1 text-[10px] text-slate-400">#{l.account_item_id ?? "?"}</span>{l.partner ? <div className="text-slate-500">{l.partner}</div> : null}{l.description ? <div className="text-slate-500">{l.description}</div> : null}</td>
                          <td>{l.tax}<span className="fx-mono ml-1 text-[10px] text-slate-400">#{l.tax_code ?? "?"}</span></td>
                          <td className="num text-right">{yen(l.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="mt-3 flex items-center justify-between">
                    <span className="fx-mono text-[11px] text-slate-500">借方 {yen(p.debit)} / 貸方 {yen(p.credit)}</span>
                    {r ? <span className="text-xs text-slate-600">{r.message}</span> : p.ready && !p.registered ? (
                      <Button variant="primary" onClick={() => { setChecked(false); setApprove(p); }} data-testid={`approve-${i}`}>確かめて承認する</Button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </section>
        </div>
      ) : null}

      <Modal open={!!approve} onClose={() => setApprove(null)} title="この振替伝票を freee に登録します" eyebrow="APPROVE · ONE ENTRY ONLY" wide
        footer={<>
          <Button variant="ghost" onClick={() => setApprove(null)}>やめる</Button>
          <Button variant="primary" disabled={!checked || busy} onClick={() => approve && register(approve)} data-testid="register">
            {busy ? `${label(answer?.model ?? model)} が登録しています…` : "承認して登録する"}
          </Button>
        </>}>
        {approve ? (
          <div className="space-y-3 text-sm">
            <p className="text-slate-700">下の JSON と1文字でも違う登録は、中継役が止めます。送るのは1回だけで、同じ案は2回送りません。</p>
            <pre className="fx-mono max-h-72 overflow-auto rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-800" data-testid="approve-json">{JSON.stringify(approve.body, null, 2)}</pre>
            <p className="fx-mono break-all text-[10px] text-slate-500">sha256 {approve.hash}</p>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} data-testid="approve-check" />
              日付・科目・税区分・金額・事業所を確かめました（承認者：{user.display_name}）
            </label>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
