"use client";

import { useEffect, useMemo, useState } from "react";
import { api, download, getUser } from "@/lib/api";
import { Badge, Button, Card, ErrorBox, Field, Money, Notice, Select, SeverityBadge, Spinner, Tabs, TextInput, useToast } from "@/components/ui";
import type { Severity } from "@/lib/types";

type Finding = { code: string; severity: Severity; severity_label: string; title: string; message: string; action: string; fingerprint: string; stage?: string };
type Candidate = { id: string; title: string; lines: { side: string; account: string; amount: number }[]; basis?: string };
type Pkg = {
  company_name: string;
  period_start: string;
  period_end: string;
  status: string;
  source: { source: string; profile: string };
  counts: { critical: number; warning: number; info: number };
  findings: Finding[];
  candidates: Candidate[];
  hashes: { package: string };
  statements: { figures: Record<string, number>; pl: { lines: [string, number][] } };
  corporate: { summary: Record<string, number> };
  local: { summary: Record<string, number | null> };
  shohizei: { summary: Record<string, number> };
  approvals: { approver: string; at: string; note: string }[];
};
type Rec = { id: string; meta: { preparer: string; source: string }; package: Pkg };
type Sample = { settings: Record<string, unknown>; nencho: Record<string, unknown>; period: { start: string; end: string }; company: string };

const SLOTS: Record<string, { key: string; label: string }[]> = {
  freee_csv: [
    { key: "trial_bs", label: "試算表（貸借対照表）CSV" },
    { key: "trial_pl", label: "試算表（損益計算書）CSV" },
    { key: "journal", label: "仕訳帳 CSV" },
  ],
  tkc_csv: [
    { key: "trial_balance", label: "残高試算表 CSV（FX/OMS）" },
    { key: "journal", label: "仕訳 CSV（FX/OMS）" },
  ],
};

function b64file(name: string, b64: string): File {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new File([u], name, { type: "text/csv" });
}

export default function AutopilotPage() {
  const [tab, setTab] = useState<"kessan" | "nencho">("kessan");
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold">決算・申告の全自動化</h1>
        <p className="text-sm text-slate-600">
          会計データ（freee / TKC の CSV）から、決算書・消費税・法人税・地方税のドラフトと確認リストをまとめて作ります。申告の提出や会計ソフトへの登録は行いません。
        </p>
      </div>
      <Tabs value={tab} onChange={setTab} items={[{ key: "kessan", label: "決算・申告" }, { key: "nencho", label: "年末調整" }]} />
      {tab === "kessan" ? <Kessan /> : <Nencho />}
    </div>
  );
}

function Kessan() {
  const { toast, toastNode } = useToast();
  const [source, setSource] = useState("freee_csv");
  const [company, setCompany] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [settings, setSettings] = useState("{}");
  const [files, setFiles] = useState<Record<string, File | null>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [rec, setRec] = useState<Rec | null>(null);
  const [confirmed, setConfirmed] = useState<Set<string>>(new Set());
  const user = typeof window !== "undefined" ? getUser() : null;

  // ?id= でレビュー担当者が担当者の作ったパッケージを開く
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("id");
    if (!id) return;
    api<Rec>(`/autopilot/kessan/${id}`).then(setRec).catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);

  async function loadSample() {
    setErr(null);
    try {
      const s = await api<Sample>("/autopilot/sample");
      const raw = await api<Record<string, string>>(`/autopilot/sample/files/${source === "freee_csv" ? "freee" : "tkc"}`);
      const names = Object.keys(raw);
      const pick = (word: string) => names.find((n) => n.includes(word));
      const f: Record<string, File | null> = {};
      if (source === "freee_csv") {
        for (const [k, w] of [["trial_bs", "貸借対照表"], ["trial_pl", "損益計算書"], ["journal", "仕訳帳"]]) {
          const n = pick(w);
          f[k] = n ? b64file(n, raw[n]) : null;
        }
      } else {
        for (const [k, w] of [["trial_balance", "残高試算表"], ["journal", "仕訳"]]) {
          const n = names.find((x) => x.startsWith(w));
          f[k] = n ? b64file(n, raw[n]) : null;
        }
      }
      setFiles(f);
      setCompany(s.company);
      setStart(s.period.start);
      setEnd(s.period.end);
      setSettings(JSON.stringify(s.settings, null, 1));
      toast("架空の会社（あおば商会）のデータを読み込みました");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function runIt() {
    setBusy(true);
    setErr(null);
    try {
      const fd = new FormData();
      fd.set("source", source);
      fd.set("company", company);
      fd.set("start", start);
      fd.set("end", end);
      fd.set("settings", settings);
      for (const s of SLOTS[source]) if (files[s.key]) fd.set(s.key, files[s.key] as File);
      const r = await api<Rec>("/autopilot/kessan", { method: "POST", body: fd });
      setRec(r);
      setConfirmed(new Set());
      window.history.replaceState(null, "", `/autopilot?id=${r.id}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    if (!rec) return;
    setErr(null);
    try {
      const r = await api<Rec>(`/autopilot/kessan/${rec.id}/approve`, {
        method: "POST",
        json: { confirmed: [...confirmed], reviewed_hash: rec.package.hashes.package },
      });
      setRec(r);
      toast("承認しました（確認の記録です。提出・登録は人が行います）");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  const p = rec?.package;
  const warnings = useMemo(() => p?.findings.filter((f) => f.severity === "warning") ?? [], [p]);
  const allConfirmed = warnings.every((w) => confirmed.has(w.fingerprint));
  const canApprove = !!p && p.counts.critical === 0 && allConfirmed && p.status !== "approved" && user?.role !== "staff" && user?.email !== rec?.meta.preparer;

  return (
    <div className="space-y-4">
      {toastNode}
      <Card title="1. 会計データを選ぶ" actions={<Button onClick={loadSample} data-testid="sample">架空データで試す</Button>}>
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="会計ソフト">
            <Select value={source} onChange={(e) => { setSource(e.target.value); setFiles({}); }}>
              <option value="freee_csv">freee（CSV）</option>
              <option value="tkc_csv">TKC FX/OMS（CSV）</option>
            </Select>
          </Field>
          <Field label="会社名"><TextInput value={company} onChange={(e) => setCompany(e.target.value)} /></Field>
          <Field label="事業年度の開始"><TextInput type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="事業年度の終了"><TextInput type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        </div>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          {SLOTS[source].map((s) => (
            <Field key={s.key} label={s.label} hint={files[s.key]?.name}>
              <input type="file" accept=".csv,.txt" onChange={(e) => setFiles({ ...files, [s.key]: e.target.files?.[0] ?? null })} className="text-sm" />
            </Field>
          ))}
        </div>
        {source === "tkc_csv" && (
          <div className="mt-3">
            <Notice tone="warning">TKC には公開 API がないため、FX/OMS から書き出した CSV を読み込みます。列の対応は仮の版のため、結果に「要確認」が付きます。</Notice>
          </div>
        )}
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-slate-600">設定（税率・中間納付・前期の繰越など）</summary>
          <textarea className="mt-2 h-48 w-full rounded border border-slate-300 p-2 font-mono text-xs" value={settings} onChange={(e) => setSettings(e.target.value)} />
        </details>
        <div className="mt-3 flex items-center gap-3">
          <Button variant="primary" onClick={runIt} disabled={busy || !start || !end} data-testid="run">全自動で作成</Button>
          {busy && <Spinner label="決算書・消費税・法人税・地方税を計算しています…" />}
        </div>
        <ErrorBox message={err} />
      </Card>

      {p && (
        <>
          <Card title={`2. 結果　${p.company_name}　${p.period_start}〜${p.period_end}`}
            actions={<Badge className={p.status === "approved" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}>{p.status === "approved" ? "承認済み" : "ドラフト（未承認）"}</Badge>}>
            <div className="grid gap-3 md:grid-cols-3 lg:grid-cols-6" data-testid="kpis">
              {[
                ["当期純利益", p.statements.figures.net_income],
                ["所得金額（別表四）", p.corporate.summary.income],
                ["法人税等（国税・中間後の差引）", p.corporate.summary.national_final_total],
                ["住民税・事業税等（差引）", (p.local.summary.pref_due ?? 0) + (p.local.summary.muni_due ?? 0) + (p.local.summary.enterprise_due ?? 0)],
                ["消費税等（納付）", p.shohizei.summary.payable_total],
                ["法人税等（PL計上）", p.statements.figures.income_taxes],
              ].map(([l, v]) => (
                <div key={l as string} className="rounded-lg border border-slate-200 p-3">
                  <div className="text-xs text-slate-500">{l}</div>
                  <div className="text-lg font-semibold"><Money v={v as number} /></div>
                </div>
              ))}
            </div>
            <p className="mt-2 text-xs text-slate-500">重大エラー {p.counts.critical}・要確認 {p.counts.warning}・参考情報 {p.counts.info}　／　ハッシュ {p.hashes.package.slice(0, 16)}…</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button onClick={() => download(`/autopilot/kessan/${rec!.id}/download/xlsx`, "決算・申告パッケージ.xlsx")}>Excel（決算書・申告書・確認リスト）</Button>
              <Button onClick={() => download(`/autopilot/kessan/${rec!.id}/download/csv`, "転記表.csv")}>申告書ソフトへの転記表</Button>
              <Button onClick={() => download(`/autopilot/kessan/${rec!.id}/download/html`, "確認用.html")}>確認用の1枚（HTML）</Button>
              {p.status === "approved" ? (
                <>
                  <Button onClick={() => download(`/autopilot/kessan/${rec!.id}/download/posting_freee`, "登録案_freee振替伝票.json")} data-testid="posting-freee">決算整理の登録案（freee 振替伝票）</Button>
                  <Button onClick={() => download(`/autopilot/kessan/${rec!.id}/download/posting_tkc`, "登録案_TKC仕訳.csv")}>決算整理の登録案（TKC 仕訳）</Button>
                </>
              ) : null}
            </div>
          </Card>

          <Card title="3. 確認リスト">
            <ul className="space-y-2" data-testid="findings">
              {p.findings.map((f) => (
                <li key={f.fingerprint} className="flex gap-3 rounded border border-slate-200 p-2">
                  {f.severity === "warning" ? (
                    <input type="checkbox" className="mt-1" checked={confirmed.has(f.fingerprint)} disabled={p.status === "approved"}
                      onChange={(e) => {
                        const n = new Set(confirmed);
                        if (e.target.checked) n.add(f.fingerprint);
                        else n.delete(f.fingerprint);
                        setConfirmed(n);
                      }} />
                  ) : <span className="w-[13px]" />}
                  <div className="text-sm">
                    <div className="flex items-center gap-2"><SeverityBadge severity={f.severity} /><b>{f.title}</b></div>
                    <div className="text-slate-600">{f.message}</div>
                    {f.action && <div className="text-slate-500">対応：{f.action}</div>}
                  </div>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="4. 決算整理の候補（会計ソフトへの登録は人が行います）">
            <table className="w-full text-sm">
              <tbody>
                {p.candidates.map((c) => (
                  <tr key={c.id} className="border-b border-slate-100 align-top">
                    <td className="py-2 pr-4 font-medium">{c.title}<div className="text-xs text-slate-500">{c.basis}</div></td>
                    <td className="py-2">
                      {c.lines.map((l, i) => (
                        <div key={i} className="tabular-nums">{l.side === "debit" ? "借" : "貸"}　{l.account}　{l.amount.toLocaleString()}</div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <Card title="5. 承認">
            {p.status === "approved" ? (
              <Notice tone="success">承認済み：{p.approvals.at(-1)?.approver}（{p.approvals.at(-1)?.at}）。{p.approvals.at(-1)?.note}</Notice>
            ) : (
              <div className="space-y-2">
                <p className="text-sm text-slate-600">レビュー担当者に渡すリンク：<code className="text-xs">{typeof window !== "undefined" ? `${window.location.origin}/autopilot?id=${rec!.id}` : ""}</code></p>
                <p className="text-sm text-slate-600">承認できるのは、重大エラーが0件で、要確認をすべて確認し、作成者（{rec!.meta.preparer}）と別のレビュー担当者のときです。</p>
                <Button variant="primary" onClick={approve} disabled={!canApprove} data-testid="approve">確認して承認する</Button>
                {!allConfirmed && <p className="text-xs text-amber-700">未確認の要確認が {warnings.filter((w) => !confirmed.has(w.fingerprint)).length} 件あります</p>}
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

type Bucket = { people: number; pay: number; tax: number };
type After = {
  rule: string;
  legal_records_salary: { total: Bucket; adjusted: Bucket; not_adjusted: Bucket; officers: Bucket; submit: Bucket };
  salary_report: { municipality: string; people: number; in_service: number; left: number; pay: number }[];
  payment: { period: string; withheld_salary: number; nencho_shortfall: number; nencho_refund: number; due: number; refund_carry: number; note: string; confirmed?: boolean; review?: string[] };
  findings: { severity_label: string; title: string; message: string }[];
};
type NenchoOut = {
  after?: After;
  year: number;
  totals: Record<string, number>;
  employees: { code: string; name: string; status: string; status_reason?: string; summary: { annual?: number; withheld?: number; diff?: number } }[];
  review: Record<string, string>[];
  files: Record<string, string>;
  notes: string[];
};

function Nencho() {
  const [input, setInput] = useState("");
  const [out, setOut] = useState<NenchoOut | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Sample>("/autopilot/sample").then((s) => setInput(JSON.stringify(s.nencho, null, 1))).catch(() => undefined);
  }, []);

  async function runIt() {
    setBusy(true);
    setErr(null);
    try {
      setOut(await api<NenchoOut>("/autopilot/nencho", { method: "POST", json: JSON.parse(input) }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function save(name: string, b64: string) {
    const f = b64file(name, b64);
    const url = URL.createObjectURL(f);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4">
      <Card title="年末調整のデータ（freee人事労務の年末調整データ、または同じ形の JSON）">
        <Notice tone="info">マイナンバー（個人番号）は読み込みません。含まれていると取込を止めます。表示中は架空の4名です。</Notice>
        <textarea className="mt-2 h-56 w-full rounded border border-slate-300 p-2 font-mono text-xs" value={input} onChange={(e) => setInput(e.target.value)} />
        <div className="mt-2 flex items-center gap-3">
          <Button variant="primary" onClick={runIt} disabled={busy} data-testid="nencho-run">年末調整を計算</Button>
          {busy && <Spinner label="計算しています…" />}
        </div>
        <ErrorBox message={err} />
      </Card>
      {out && (
        <>
          <Card title={`令和${out.year - 2018}年分の結果`}>
            <table className="w-full text-sm" data-testid="nencho-table">
              <thead><tr className="text-left text-slate-500"><th>社員番号</th><th>氏名</th><th>状態</th><th className="text-right">年税額</th><th className="text-right">徴収済み</th><th className="text-right">過不足</th></tr></thead>
              <tbody>
                {out.employees.map((e) => (
                  <tr key={e.code} className="border-t border-slate-100">
                    <td>{e.code}</td><td>{e.name}</td>
                    <td>{{ adjusted: "計算済み", excluded: "対象外", blocked: "止めた" }[e.status] ?? e.status}</td>
                    <td className="text-right"><Money v={e.summary?.annual} /></td>
                    <td className="text-right"><Money v={e.summary?.withheld} /></td>
                    <td className="text-right"><Money v={e.summary?.diff} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-3 flex flex-wrap gap-2">
              {Object.entries(out.files).map(([n, b]) => (
                <Button key={n} onClick={() => save(n, b)}>{n}（TPS9000 読込用）</Button>
              ))}
            </div>
            <ul className="mt-2 list-disc pl-5 text-xs text-slate-500">{out.notes.map((n) => <li key={n}>{n}</li>)}</ul>
          </Card>
          {out.after ? (
            <Card title="年末調整の後工程（1月の届出・納付の集計）">
              <div className="grid gap-4 md:grid-cols-3 text-sm" data-testid="nencho-after">
                <div>
                  <div className="font-medium">法定調書合計表（給与の欄）</div>
                  <table className="w-full"><tbody>
                    {([["総額", out.after.legal_records_salary.total], ["うち年末調整をしたもの", out.after.legal_records_salary.adjusted],
                       ["うち年末調整をしなかったもの", out.after.legal_records_salary.not_adjusted], ["源泉徴収票を提出するもの", out.after.legal_records_salary.submit]] as [string, Bucket][]).map(([l, b]) => (
                      <tr key={l} className="border-t border-slate-100"><td>{l}</td><td className="text-right">{b.people}人</td><td className="text-right"><Money v={b.pay} /></td><td className="text-right"><Money v={b.tax} /></td></tr>
                    ))}
                  </tbody></table>
                </div>
                <div>
                  <div className="font-medium">給与支払報告書（総括表）</div>
                  <table className="w-full"><tbody>
                    {out.after.salary_report.map((m) => (
                      <tr key={m.municipality} className="border-t border-slate-100"><td>{m.municipality}</td><td className="text-right">{m.people}人</td><td className="text-right"><Money v={m.pay} /></td></tr>
                    ))}
                  </tbody></table>
                </div>
                <div>
                  <div className="font-medium">{out.after.payment.period}分の源泉所得税（給与分）</div>
                  <table className="w-full"><tbody>
                    <tr className="border-t border-slate-100"><td>源泉徴収税額</td><td className="text-right"><Money v={out.after.payment.withheld_salary} /></td></tr>
                    <tr className="border-t border-slate-100"><td>年末調整の不足額</td><td className="text-right"><Money v={out.after.payment.nencho_shortfall} /></td></tr>
                    <tr className="border-t border-slate-100"><td>年末調整の超過額</td><td className="text-right"><Money v={-out.after.payment.nencho_refund} /></td></tr>
                    <tr className="border-t border-slate-300 font-medium"><td>納付する額{out.after.payment.confirmed === false ? "（見込み・要確認）" : ""}</td><td className="text-right"><Money v={out.after.payment.due} /></td></tr>
                    <tr className="border-t border-slate-100"><td>残る超過額（繰越・要確認）</td><td className="text-right"><Money v={out.after.payment.refund_carry} /></td></tr>
                  </tbody></table>
                  {out.after.payment.review?.length ? <ul className="mt-1 list-disc pl-5 text-xs text-amber-700">{out.after.payment.review.map((w, i) => <li key={i}>{w}</li>)}</ul> : null}
                </div>
              </div>
              <ul className="mt-2 list-disc pl-5 text-xs text-slate-600">{out.after.findings.map((f, i) => <li key={i}>[{f.severity_label}] {f.title}：{f.message}</li>)}</ul>
            </Card>
          ) : null}
          <Card title={`要判断リスト（${out.review.length} 件）`}>
            <ul className="space-y-1 text-sm">
              {out.review.map((r, i) => (
                <li key={i} className="rounded border border-slate-200 p-2"><b>{r["社員番号"]} {r["氏名"]}</b>　[{r["区分"]}] {r["項目"]}：{r["内容"]}<div className="text-slate-500">対応：{r["対応"]}</div></li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}
