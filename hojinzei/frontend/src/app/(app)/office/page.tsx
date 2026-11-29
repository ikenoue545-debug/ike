"use client";

import { useEffect, useState } from "react";
import { PullToRefresh } from "@/components/fx";
import { api, download } from "@/lib/api";
import { Badge, Button, Card, ErrorBox, Money, Notice, Spinner } from "@/components/ui";

type Deadline = { kind: string; title: string; due: string; statutory: string; basis: string; period: string; uncertain: string[] };
type Row = {
  code: string; name: string; status: string; status_label: string; next_action: string; staff?: string;
  period_end?: string; due?: string; days_left?: number; critical?: number; warning?: number; package_id?: string;
  next_deadline?: Deadline | null; deadlines?: Deadline[]; uncertain?: string[];
  review_handoff?: { code: string; severity: string; title: string };
};
type NRow = Row & { year?: number; totals?: { employees: number }; after?: { payment: { due: number; refund_carry: number; period: string; confirmed?: boolean; review?: string[] }; legal_records_salary: { submit: { people: number } } } };
type Board = { today?: string; counts: Record<string, number>; clients: Row[]; nencho: NRow[]; upcoming: (Deadline & { name: string; code: string })[]; notes?: string[]; deadline_rule?: string; empty?: boolean };

const TONE: Record<string, string> = {
  import_error: "bg-red-100 text-red-800", changed_after_approval: "bg-pink-100 text-pink-800", critical: "bg-orange-100 text-orange-800",
  review: "bg-amber-100 text-amber-800", ready: "bg-sky-100 text-sky-800", waiting: "bg-slate-100 text-slate-700",
  approved: "bg-emerald-100 text-emerald-800", not_applicable: "bg-slate-100 text-slate-500",
};
const DEMO_TODAY = "2026-11-29";

export default function OfficePage() {
  const [board, setBoard] = useState<Board | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = () => api<Board>("/autopilot/office").then(setBoard).catch((e) => setErr(String(e.message || e)));
  useEffect(() => {
    load();
  }, []);

  async function runAll() {
    setBusy(true);
    setErr(null);
    try {
      setBoard(await api<Board>("/autopilot/office/run", { method: "POST", json: { today: DEMO_TODAY } }));
    } catch (e) {
      setErr(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <PullToRefresh onRefresh={load}>
    <div className="space-y-4">
      <div data-ptr-handle>
        <div className="fx-eyebrow">OFFICE BOARD</div>
        <h1 className="text-xl font-bold">事務所ボード</h1>
        <p className="text-sm text-slate-600">
          登録簿のすべての顧問先について、置き場所の資料から決算・申告パッケージと年末調整の集計をまとめて作り、期限の近い順に並べます。
          資料が前回と同じ顧問先は作り直しません。申告の提出・納付・会計ソフトへの登録は行いません。
        </p>
      </div>
      <Card title="一括実行" actions={<Button variant="primary" onClick={runAll} disabled={busy} data-testid="office-run">全顧問先を作り直す</Button>}>
        {busy ? <Spinner label="全顧問先を処理しています…" /> : null}
        <ErrorBox message={err} />
        {board && !board.empty ? (
          <div className="flex flex-wrap gap-2 text-sm" data-testid="office-counts">
            <span className="text-slate-500">{board.today} 時点：</span>
            {board.clients.length ? Object.entries(countBy(board.clients)).map(([k, v]) => (
              <Badge key={k} className={TONE[k]}>{board.clients.find((c) => c.status === k)?.status_label} {v}</Badge>
            )) : null}
          </div>
        ) : <p className="text-sm text-slate-500">まだ一括実行していません。</p>}
        {board?.notes ? <Notice tone="warning">{board.notes.join("。")}。</Notice> : null}
        {board && !board.empty ? (
          <div className="mt-2 flex gap-2">
            <Button onClick={() => download("/autopilot/office/board.xlsx", "ボード.xlsx")}>Excel で出す</Button>
            <Button onClick={() => download("/autopilot/office/board.html", "ボード.html")}>1枚の HTML で出す</Button>
          </div>
        ) : null}
      </Card>

      {board && board.clients.length ? (
        <Card title="決算・申告">
          <table className="w-full text-sm [&_td]:px-2 [&_th]:px-2 [&_th]:whitespace-nowrap" data-testid="office-table">
            <thead><tr className="border-b text-left text-slate-500">
              <th className="py-1.5">顧問先</th><th>状態</th><th>期末</th><th>申告期限</th><th className="text-right">残り</th>
              <th className="text-right">重大</th><th className="text-right">要確認</th><th>記帳レビュー</th><th>次にやること</th><th></th>
            </tr></thead>
            <tbody>
              {board.clients.map((r) => (
                <tr key={r.code} className="border-b align-top" data-testid={`office-row-${r.code}`}>
                  <td className="py-2"><div className="font-medium">{r.name}</div><div className="text-xs text-slate-500">{r.code}・{r.staff}</div></td>
                  <td className="whitespace-nowrap"><Badge className={TONE[r.status]}>{r.status_label}</Badge></td>
                  <td className="whitespace-nowrap">{r.period_end}</td>
                  <td className="whitespace-nowrap">{r.due}{(r.deadlines || []).some((d) => d.uncertain.length) || (r.uncertain || []).length ? <div className="text-xs text-amber-700">要確認あり</div> : null}</td>
                  <td className="text-right whitespace-nowrap">{r.days_left !== undefined ? `${r.days_left}日` : ""}</td>
                  <td className="text-right">{r.critical ?? ""}</td>
                  <td className="text-right">{r.warning ?? ""}</td>
                  <td className="text-xs min-w-[11rem]">{r.review_handoff ? <span className={r.review_handoff.severity === "info" ? "text-emerald-700" : "text-amber-700"}>{r.review_handoff.title}</span> : ""}</td>
                  <td className="text-xs">{r.next_action}{(r.uncertain || []).map((u) => <div key={u} className="text-amber-700">{u}</div>)}</td>
                  <td className="whitespace-nowrap">{r.package_id ? <a className="text-sky-700 underline" href={`/autopilot?id=${r.package_id}`} data-testid={`open-${r.code}`}>開く</a> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      {board && board.nencho.length ? (
        <Card title="年末調整">
          <table className="w-full text-sm [&_td]:px-2 [&_th]:px-2 [&_th]:whitespace-nowrap" data-testid="office-nencho">
            <thead><tr className="border-b text-left text-slate-500"><th className="py-1.5">顧問先</th><th>状態</th><th>年分</th><th className="text-right">人数</th>
              <th className="text-right">源泉徴収票の提出</th><th className="text-right">1月の納付（給与分）</th><th className="text-right">残る超過額</th><th>期限</th><th>次にやること</th></tr></thead>
            <tbody>
              {board.nencho.map((r) => (
                <tr key={r.code} className="border-b align-top">
                  <td className="py-2">{r.name}</td><td><Badge className={TONE[r.status] || ""}>{r.status_label}</Badge></td><td>{r.year}</td>
                  <td className="text-right">{r.totals?.employees}</td><td className="text-right">{r.after?.legal_records_salary.submit.people}人</td>
                  <td className="text-right"><Money v={r.after?.payment.due} />{r.after?.payment.confirmed === false ? <div className="text-xs text-amber-700" title={(r.after?.payment.review || []).join("\n")}>見込み（要確認）</div> : null}</td><td className="text-right"><Money v={r.after?.payment.refund_carry} /></td>
                  <td className="whitespace-nowrap">{r.due}</td><td className="text-xs">{r.next_action}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}

      {board && board.upcoming.length ? (
        <Card title="60日以内の期限">
          <ul className="space-y-1 text-sm" data-testid="office-upcoming">
            {board.upcoming.slice(0, 20).map((d, i) => (
              <li key={i}><span className="font-mono">{d.due}</span>　{d.name}：{d.title}{d.due !== d.statutory ? <span className="text-xs text-slate-500">（法定の日 {d.statutory} が休日のため）</span> : null}</li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-500">期限のルール：{board.deadline_rule}（専門家レビュー未）</p>
        </Card>
      ) : null}
    </div>
    </PullToRefresh>
  );
}

function countBy(rows: Row[]): Record<string, number> {
  const o: Record<string, number> = {};
  for (const r of rows) o[r.status] = (o[r.status] || 0) + 1;
  return o;
}
