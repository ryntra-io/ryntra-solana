"use client";

import Link from "next/link";

import { useEffect, useState } from "react";

import { connectWallet, detectWallets, signTransaction, subscribeWallets, type DetectedWallet } from "@/lib/solana/wallet.client";

import styles from "../admin.module.css";

/**
 * Admin login: the operator's wallet, a Ledger included. Pick the wallet, confirm one sign-in on it — a memo the server
 * built and never sends — and the admin opens. No code, no bot link.
 */
type Step = "idle" | "connecting" | "signing" | "opening";

const SAY: Record<string, string> = {
  not_linked: "Цей гаманець ще не привʼязаний до адмінки. Один раз відкрий посилання з бота (/admin), повернись сюди й підпиши ще раз — гаманець привʼяжеться назавжди.",
  not_operator: "Цей гаманець належить іншому акаунту, не оператору.",
  invalid: "Підпис не підійшов. Спробуй ще раз.",
  rate_limited: "Забагато спроб. Зачекай хвилину.",
  unavailable: "Сервер не відповів. Спробуй ще раз.",
};

export function AdminLoginPanel({ opened, firstTime }: { opened: boolean; firstTime: boolean }) {
  const [wallets, setWallets] = useState<readonly DetectedWallet[]>([]);
  const [step, setStep] = useState<Step>("idle");
  const [line, setLine] = useState<string | null>(null);

  useEffect(() => {
    const read = () => setWallets(detectWallets());
    read();
    return subscribeWallets(read);
  }, []);

  const enter = async (name: string) => {
    setLine(null);
    setStep("connecting");
    const connected = await connectWallet(name);
    if (!connected.ok) {
      setStep("idle");
      setLine(connected.state === "CANCELLED" || connected.state === "REFUSED" ? null : "Гаманець не підʼєднався. Спробуй ще раз.");
      return;
    }
    const address = connected.connection.address;
    const challenge = await fetch(`/api/admin/auth/wallet?address=${encodeURIComponent(address)}`, { cache: "no-store" })
      .then(async (r) => (await r.json().catch(() => ({}))) as { status?: string; transaction?: string })
      .catch(() => ({ status: "unavailable" }) as { status?: string; transaction?: string });
    if (challenge.status !== "sign" || !challenge.transaction) {
      setStep("idle");
      setLine(SAY[challenge.status ?? "unavailable"] ?? SAY.unavailable);
      return;
    }
    setStep("signing");
    /* These bytes are never sent: their life is the memo's own five-minute expiry, which the server checks; aged
       bytes are refused there and a new press builds fresh ones. */
    const signed = await signTransaction({ wallet: name, address, unsignedWireBase64: challenge.transaction, chain: "solana:mainnet" });
    if (!signed.ok) {
      setStep("idle");
      setLine(/declin|reject|cancel|closed/i.test(signed.reason) ? null : "Гаманець не підписав. Спробуй ще раз.");
      return;
    }
    setStep("opening");
    const answer = await fetch("/api/admin/auth/wallet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address, transaction: signed.signedWireBase64 }),
    })
      .then(async (r) => (await r.json().catch(() => ({}))) as { status?: string; next?: string })
      .catch(() => ({ status: "unavailable" }) as { status?: string; next?: string });
    if (answer.status === "opened") {
      window.location.assign(answer.next ?? "/admin");
      return;
    }
    setStep("idle");
    setLine(SAY[answer.status ?? "unavailable"] ?? SAY.unavailable);
  };

  const busy = step !== "idle";

  return (
    <main className={styles.loginWrap}>
      <section className={styles.card}>
        <p className={styles.eyebrow}>Admin</p>
        <h1 className={styles.pageTitle}>Вхід гаманцем</h1>

        {opened ? (
          <div className={styles.actions}>
            <Link className={`${styles.btn} ${styles.btnPrimary}`} href="/admin">Перейти в адмінку</Link>
          </div>
        ) : null}

        <div className={styles.actions}>
          {wallets.length === 0 ? <p className={styles.pageLead}>Гаманця в цьому браузері не видно. Відкрий Backpack, Phantom чи Solflare з Ledger.</p> : null}
          {wallets.map((w) => (
            <button key={w.name} type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={() => void enter(w.name)} disabled={busy}>
              {w.icon ? (
                // eslint-disable-next-line @next/next/no-img-element -- the wallet's own icon, a data URL
                <img src={w.icon} alt="" width={18} height={18} style={{ verticalAlign: "middle", marginRight: 8 }} />
              ) : null}
              {w.name}
            </button>
          ))}
        </div>

        <p className={styles.pageLead} role="status">
          {step === "connecting" ? "Підʼєдную гаманець…" : step === "signing" ? "Підтверди вхід у гаманці чи на Ledger." : step === "opening" ? "Відкриваю адмінку…" : firstTime ? "Перший вхід: гаманець привʼяжеться до адмінки." : ""}
        </p>
        {line ? <p className={styles.laterCopy}>{line}</p> : null}

        <details className={styles.laterCopy}>
          <summary>Що я підписую</summary>
          Один запис «вхід в адмінку» з терміном на 5 хвилин. Його не надсилають у мережу: він нічого не переказує й не
          списує. Сесія живе до 12 годин, 30 хвилин без дій — вхід знову.
        </details>
      </section>
    </main>
  );
}
