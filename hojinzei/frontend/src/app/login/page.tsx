"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, setSession, type SessionUser } from "@/lib/api";
import { Button, ErrorBox, Field, TextInput } from "@/components/ui";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ token: string; user: SessionUser }>("/auth/login", { method: "POST", json: { email, password } });
      setSession(r.token, r.user);
      const next = params.get("next");
      router.replace(next && next.startsWith("/") && !next.startsWith("//") ? next : "/home");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="メールアドレス">
        <TextInput type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
      </Field>
      <Field label="パスワード">
        <TextInput type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </Field>
      <ErrorBox message={err} />
      <Button variant="primary" className="w-full" disabled={busy}>
        {busy ? "確認中…" : "ログイン"}
      </Button>
    </form>
  );
}

export default function LoginPage() {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="fx-pop fx-glass fx-glow fx-edge fx-scan relative w-full max-w-sm overflow-hidden rounded-3xl p-7">
        <div className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-[var(--neon-violet)] opacity-30 blur-3xl" />
        <div className="mb-6 flex items-center gap-3">
          <span className="fx-pulse flex h-10 w-10 items-center justify-center rounded-2xl font-bold text-[#04111f]"
            style={{ background: "linear-gradient(135deg, var(--neon-cyan), var(--neon-violet))" }}>法</span>
          <div>
            <div className="fx-eyebrow">ACCOUNTING OS</div>
            <h1 className="fx-title text-lg font-semibold">会計アプリ（統合）</h1>
            <p className="text-xs text-slate-500">ログインしてください</p>
          </div>
        </div>
        <Suspense>
          <LoginForm />
        </Suspense>
        <p className="mt-5 text-xs leading-relaxed text-slate-500">
          開発用の初期データ（すべて架空）では、staff@example.com・reviewer@example.com・admin@example.com を使えます。パスワードは README を参照してください。
        </p>
      </div>
    </div>
  );
}
