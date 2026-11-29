"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, download } from "@/lib/api";
import { Badge, Button, Card, ErrorBox, Spinner } from "@/components/ui";

type App = {
  id: string; title: string; step: string; kind: "html" | "download" | "page"; summary: string; how: string[]; doc: string;
  allowed: boolean; available: boolean; network?: string; url?: string; version?: string; file?: string; sha256?: string; page?: string; missing?: string[];
};
type Handoff = { from: string; to: string; what: string; how: string; check: string };
type Apps = { apps: App[]; apps_url: string; notes: string[]; handoffs: Handoff[]; pending: string[] };

export default function HomePage() {
  const [data, setData] = useState<Apps | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    api<Apps>("/apps").then(setData).catch((e) => setErr(String(e.message || e)));
  }, []);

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

  const steps = data ? [...new Set(data.apps.map((a) => a.step))] : [];
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold">ホーム（会計アプリ）</h1>
        <p className="text-sm text-slate-600">
          事務所の会計アプリを、月の流れの順に並べています。記帳 → 記帳のレビュー → 月次のレビュー → 決算・申告 → 年末調整。
          アプリの間はファイルで受け渡します。外部への通信は各アプリのカードに書いたものだけです（freee の公式 API など）。申告の提出・会計ソフトへの登録は、人が確かめてから行います。
        </p>
      </div>
      {data?.pending?.length ? (
        <div className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="home-pending">
          <b>事務所で決めること（未決定）：</b>{data.pending.join("、")}。決まるまでは、架空データと開発用テスト事業所だけで使ってください（本番の顧問先データでは使わない）。
        </div>
      ) : null}
      <ErrorBox message={err} />
      {!data && !err ? <Spinner label="読み込んでいます…" /> : null}
      <ol className="space-y-4" data-testid="home-steps">
        {steps.map((s) => (
          <li key={s}>
            <h2 className="mb-2 text-sm font-semibold text-slate-500">{s}</h2>
            <div className="grid gap-3 md:grid-cols-2">
              {data!.apps.filter((a) => a.step === s).map((a) => (
                <Card key={a.id} title={a.title} actions={action(a, busy, get)}>
                  <div data-testid={`app-${a.id}`} className="space-y-2 text-sm">
                    <p className="text-slate-700">{a.summary}</p>
                    <div className="flex flex-wrap gap-2 text-xs">
                      <Badge className="bg-slate-100 text-slate-700">{a.kind === "html" ? "別のタブで開く" : a.kind === "download" ? "PC・Chrome に入れる" : "この画面の中"}</Badge>
                      {a.version ? <Badge className="bg-sky-100 text-sky-800">v{a.version}</Badge> : null}
                      {!a.available ? <Badge className="bg-red-100 text-red-800">ファイルがありません</Badge> : null}
                      {!a.allowed ? <Badge className="bg-slate-100 text-slate-500">管理者・レビュー担当者だけ</Badge> : null}
                    </div>
                    {a.network ? <p className="text-xs text-slate-500">外部への通信：{a.network}</p> : null}
                    {a.how.length ? <ol className="list-decimal pl-5 text-xs text-slate-600">{a.how.map((h, i) => <li key={i}>{h}</li>)}</ol> : null}
                    {a.sha256 ? <p className="text-[11px] text-slate-400" title={a.sha256}>{a.file}・sha256 {a.sha256.slice(0, 16)}…</p> : null}
                    {a.doc ? <p className="text-[11px] text-slate-400">説明書：{a.doc}</p> : null}
                  </div>
                </Card>
              ))}
            </div>
          </li>
        ))}
      </ol>
      {data?.handoffs?.length ? (
        <Card title="アプリの間の受け渡し（ファイル。外部のサーバーは通しません）">
          <table className="w-full text-xs [&_td]:px-2 [&_td]:py-1.5 [&_th]:px-2" data-testid="home-handoffs">
            <thead><tr className="border-b text-left text-slate-500"><th>渡すアプリ</th><th>受け取るアプリ</th><th>渡すもの</th><th>やり方</th><th>人の確認</th></tr></thead>
            <tbody>{data.handoffs.map((h, i) => <tr key={i} className="border-b align-top"><td>{h.from}</td><td>{h.to}</td><td>{h.what}</td><td>{h.how}</td><td>{h.check}</td></tr>)}</tbody>
          </table>
        </Card>
      ) : null}
      {data?.notes?.length ? <ul className="list-disc pl-5 text-xs text-slate-500">{data.notes.map((n, i) => <li key={i}>{n}</li>)}</ul> : null}
    </div>
  );
}

function action(a: App, busy: string | null, get: (a: App) => void) {
  if (!a.allowed || !a.available) return null;
  if (a.kind === "page" && a.page) return <Link href={a.page} className="rounded bg-slate-900 px-3 py-1.5 text-sm text-white" data-testid={`open-${a.id}`}>開く</Link>;
  if (a.kind === "html" && a.url)
    return <a href={a.url} target="_blank" rel="noopener noreferrer" className="rounded bg-slate-900 px-3 py-1.5 text-sm text-white" data-testid={`open-${a.id}`}>開く（別のタブ）</a>;
  return <Button onClick={() => get(a)} disabled={busy === a.id} data-testid={`get-${a.id}`}>{busy === a.id ? "作っています…" : "ZIP をダウンロード"}</Button>;
}
