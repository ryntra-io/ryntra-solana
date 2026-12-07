"use client";

import { ArrowClockwise, ArrowSquareOut } from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";

import { InfoControl } from "@/app/shell/info-control";
import { MAX_SIGNABLE_WINDOW_MS, mayOpenWallet, signableWindowClosed } from "@/lib/solana/blockhash-life";
import { connectWallet, detectWallets, signTransaction, type DetectedWallet, type WalletConnection } from "@/lib/solana/wallet.client";

import styles from "../admin.module.css";
import ext from "../panels.module.css";
import { adminPost } from "../reverify";

const ROUTE = "/api/admin/predictions/calls";
const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const solscan = (kind: "account" | "tx", id: string) => `https://solscan.io/${kind}/${id}`;

type Step = Readonly<{ kind: string; role: "markets" | "judge"; vault: string | null; to?: string; lamports?: string; n?: number | null }>;
type CallRow = Readonly<{ n: number; day: string; vault: string; chanceBps: number; words: { uk: { title: string } }; opened: { signature: string } | null; verdict: { kind: string; side?: string; reason?: string } | null }>;
type Status = Readonly<{ roles: { markets: string | null; judge: string | null }; planned: readonly Step[]; calls: readonly CallRow[] }>;
type Built = Readonly<{ ok: true; transaction: string; payer: string; units: number }> | Readonly<{ ok: false; reason: string }>;
type Sent = Readonly<{ ok: boolean; signature?: string; landed?: boolean; reason?: string }>;
type Flow = Readonly<{ key: string; step: Step; built: Built | null; receivedAtMs: number; sent: Sent | null }>;

const KIND: Record<string, string> = {
  "rent-back": "Повернути передоплату запуску",
  "refund-call": "Фонд забирає ставку (не стартувало)",
  "claim-call": "Фонд забирає виграш",
  "void-call": "Скасувати й забрати (фонд)",
  settle: "Розрахувати парі",
  void: "Скасувати парі",
  resolve: "Назвати результат",
  "launch-pari": "Запустити парі людини",
  "launch-call": "Запустити виклик",
  "open-call": "Відкрити виклик дня",
};

const keyOf = (step: Step) => `${step.kind}:${step.vault ?? "day"}`;

/**
 * The pari sentinel by hand, while the pari keys are not set up: the round's plan as the server reads it; each step is
 * built and simulated on mainnet by the server, signed here by the role's own wallet, held to the role's bounds and sent.
 */
export function CallsPanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [markets, setMarkets] = useState("");
  const [judge, setJudge] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [wallets, setWallets] = useState<readonly DetectedWallet[]>([]);
  const [wallet, setWallet] = useState<WalletConnection | null>(null);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [busy, setBusy] = useState(false);

  const roles = useCallback(() => ({ markets: markets.trim() || undefined, judge: judge.trim() || undefined }), [markets, judge]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams(Object.entries(roles()).filter((e): e is [string, string] => typeof e[1] === "string"));
      const response = await fetch(`${ROUTE}?${q}`, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const read = (await response.json()) as Status;
      setStatus(read);
      if (read.roles.markets && !markets) setMarkets(read.roles.markets);
      if (read.roles.judge && !judge) setJudge(read.roles.judge);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не прочитано.");
    } finally {
      setLoading(false);
    }
  }, [roles, markets, judge]);

  useEffect(() => {
    void load();
    setWallets(detectWallets());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const prepare = async (step: Step) => {
    setBusy(true);
    setFlow({ key: keyOf(step), step, built: null, receivedAtMs: 0, sent: null });
    try {
      const response = await adminPost(ROUTE, { step: "build", kind: step.kind, vault: step.vault, ...roles() });
      setFlow({ key: keyOf(step), step, built: (await response.json()) as Built, receivedAtMs: Date.now(), sent: null });
      setError(null);
    } catch (e) {
      setFlow(null);
      setError(e instanceof Error ? e.message : "Не зібрано.");
    } finally {
      setBusy(false);
    }
  };

  const signAndSend = async () => {
    if (!flow?.built?.ok || !wallet) return;
    const life = { receivedAtMs: flow.receivedAtMs, signableMs: MAX_SIGNABLE_WINDOW_MS };
    if (!mayOpenWallet(life)) return void prepare(flow.step);
    setBusy(true);
    try {
      const signed = await signTransaction({ wallet: wallet.wallet, address: wallet.address, unsignedWireBase64: flow.built.transaction, chain: "solana:mainnet" });
      if (!signed.ok) throw new Error(signed.reason);
      if (signableWindowClosed(life)) throw new Error("Підписано надто пізно. Підготуй ще раз.");
      const response = await adminPost(ROUTE, { step: "send", kind: flow.step.kind, vault: flow.step.vault, signed: signed.signedWireBase64, ...roles() });
      setFlow({ ...flow, sent: (await response.json()) as Sent });
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не надіслано.");
    } finally {
      setBusy(false);
    }
  };

  const roleAddress = (step: Step) => (step.role === "markets" ? markets.trim() : judge.trim());

  const card = (step: Step) => {
    const key = keyOf(step);
    const mine = flow?.key === key ? flow : null;
    const ready = Boolean(wallet && wallet.address === roleAddress(step));
    return (
      <section key={key} className={styles.card} aria-label={KIND[step.kind] ?? step.kind}>
        <div className={styles.cardHead}>
          <h2 className={styles.cardTitle}>{KIND[step.kind] ?? step.kind}</h2>
          <span className={`${ext.chip} ${ext.chipMuted}`}>
            <i className={ext.chipDot} aria-hidden />
            {step.role === "markets" ? "Фонд" : "Суддя"}
          </span>
          <span className={styles.cardSpacer} />
          {step.vault ? (
            <a href={solscan("account", step.vault)} target="_blank" rel="noreferrer noopener" className={ext.kvMono}>
              {short(step.vault)} <ArrowSquareOut size={12} aria-hidden />
            </a>
          ) : null}
        </div>
        {step.kind === "rent-back" && step.to && step.lamports ? (
          <p className={ext.subtle}>
            {(Number(step.lamports) / 1e9).toFixed(6)} SOL → {short(step.to)}
          </p>
        ) : null}
        {!mine ? (
          <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={busy} onClick={() => void prepare(step)}>
            Підготувати
          </button>
        ) : !mine.built ? (
          <p className={ext.subtle}>Збираю й симулюю на mainnet…</p>
        ) : !mine.built.ok ? (
          <p className={`${styles.banner} ${styles.bannerError}`}>{mine.built.reason}</p>
        ) : mine.sent ? (
          <p className={`${styles.banner} ${mine.sent.ok && mine.sent.landed ? styles.bannerOk : styles.bannerError}`} role="status">
            {mine.sent.ok ? (mine.sent.landed ? "У ланцюгу." : "Надіслано — ще не видно.") : mine.sent.reason}{" "}
            {mine.sent.signature ? (
              <a href={solscan("tx", mine.sent.signature)} target="_blank" rel="noreferrer noopener">
                {short(mine.sent.signature)} <ArrowSquareOut size={12} aria-hidden />
              </a>
            ) : null}
          </p>
        ) : (
          <span className={ext.inlineActions}>
            <button type="button" className={`${styles.btn} ${styles.btnSm} ${styles.btnPrimary}`} disabled={busy || !ready} onClick={() => void signAndSend()}>
              {ready ? "Підписати" : `Під’єднай гаманець ${step.role === "markets" ? "фонду" : "судді"}`}
            </button>
            <button type="button" className={`${styles.btn} ${styles.btnSm} ${styles.btnGhost}`} disabled={busy} onClick={() => setFlow(null)}>
              Скасувати
            </button>
          </span>
        )}
      </section>
    );
  };

  return (
    <div>
      <div className={styles.cardHead}>
        <h1 className={styles.pageTitle}>Виклики агента</h1>
        <InfoControl label="Що тут робиться">
          <p>
            Кроки сторожа парі вручну, поки ключів ролей немає: сервер планує раунд, збирає байти кроку й симулює їх на
            mainnet; підписує гаманець ролі; сервер перевіряє підписане тими самими межами, що й ключ, і надсилає.
          </p>
        </InfoControl>
        <span className={styles.cardSpacer} />
        <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={loading} onClick={() => void load()}>
          <ArrowClockwise size={14} weight="bold" aria-hidden />
          {loading ? "Читаю…" : "Оновити"}
        </button>
      </div>

      {error ? (
        <p className={`${styles.banner} ${styles.bannerError}`} role="alert">
          {error}
        </p>
      ) : null}

      <section className={styles.card} aria-label="Ролі">
        <div className={styles.btnRow}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Гаманець фонду</span>
            <input className={styles.input} value={markets} disabled={Boolean(status?.roles.markets)} onChange={(e) => setMarkets(e.target.value)} />
          </label>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Гаманець судді</span>
            <input className={styles.input} value={judge} disabled={Boolean(status?.roles.judge)} onChange={(e) => setJudge(e.target.value)} />
          </label>
        </div>
        <span className={ext.inlineActions}>
          {wallet ? <span className={ext.kvMono}>{`${wallet.wallet} · ${short(wallet.address)}`}</span> : null}
          {wallets.map((w) => (
            <button
              key={w.name}
              type="button"
              className={`${styles.btn} ${styles.btnSm}`}
              onClick={async () => {
                const result = await connectWallet(w.name);
                if (result.ok) setWallet(result.connection);
                else setError(result.reason);
              }}
            >
              {w.name}
            </button>
          ))}
        </span>
      </section>

      {status?.planned.length === 0 ? <p className={ext.subtle}>Кроків зараз немає.</p> : null}
      {status?.planned.map(card)}

      {status?.calls.length ? (
        <section className={styles.card} aria-label="Виклики">
          <dl className={ext.kv}>
            {status.calls.map((call) => (
              <div key={call.n}>
                <dt>
                  №{call.n} · {call.day}
                </dt>
                <dd>
                  {call.words.uk.title}
                  {call.opened ? "" : " · ще не відкрито"}
                  {call.verdict && call.verdict.kind !== "wait" ? ` · ${call.verdict.kind === "result" ? (call.verdict.side === "yes" ? "Так" : "Ні") : "без результату"}` : ""}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
    </div>
  );
}
