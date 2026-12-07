"use client";

import { ArrowClockwise, ArrowSquareOut } from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";

import { InfoControl } from "@/app/shell/info-control";
import type { CreatorMarketRow, CreatorStatus, CreatorTicket, CreatorTickets, RelayAnswer } from "@/lib/predictions/pm-amm/creator.server";
import type { LadderPlan, LadderPlanRow } from "@/lib/predictions/pm-amm/ladder.server";
import { PM_AMM_RISK } from "@/lib/predictions/pm-amm/constants";
import { splitTicked, toCollect, withProposal } from "@/lib/predictions/pm-amm/morning";
import type { RuleProposal } from "@/lib/predictions/pm-amm/phoenix-result";
import { MAX_SIGNABLE_WINDOW_MS, mayOpenWallet, signableWindowClosed } from "@/lib/solana/blockhash-life";
import { connectWallet, detectWallets, signTransaction, signTransactions, type DetectedWallet, type WalletConnection } from "@/lib/solana/wallet.client";

import styles from "../admin.module.css";
import ext from "../panels.module.css";
import { formatDateTime } from "../format";
import { adminPost } from "../reverify";

const ROUTE = "/api/admin/predictions/pm-amm";
const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const solscan = (kind: "account" | "tx", id: string) => `https://solscan.io/${kind}/${id}`;
const usdc = (raw: string | null) => (raw === null ? "—" : (Number(raw) / 1_000_000).toFixed(2));

type LadderAsk = Readonly<{ asset: string; threshold: string; endsAt: string }>;
type Action = Readonly<{ action: "create"; marketId: string; liquidity: string; openingBps: number; ladder?: LadderAsk }> | Readonly<{ action: "resolve"; market: string; side: "yes" | "no" }> | Readonly<{ action: "collect"; market: string }>;
/** `receivedAtMs` — when the bytes reached the browser: they are signable for `MAX_SIGNABLE_WINDOW_MS` from their build at most. */
type Flow = Readonly<{ key: string; request: Action; ticket: CreatorTicket | null; receivedAtMs: number; sent: RelayAnswer | null }>;
type SendAnswer = RelayAnswer | Readonly<{ error: { message: string } }>;
/** Several transactions of one kind on their way under one approval: the day's ladder, the results, the liquidity. */
type BatchKind = "ladder" | "resolve" | "collect";
/** One row of a batch as it was when the batch was built — what the approval signs, frozen against any re-read. */
type BatchRow = Readonly<{ question: string; cells: readonly string[] }>;
type BatchFlow = Readonly<{ kind: BatchKind; requests: readonly Action[]; rows: readonly BatchRow[]; built: CreatorTickets | null; receivedAtMs: number; answers: readonly SendAnswer[] | null }>;
const BATCH_COLUMNS: Record<BatchKind, readonly string[]> = {
  resolve: ["Результат", "Ціна за правилом", "Час ціни"],
  collect: ["Результат", "У сховищі, USDC"],
  ladder: ["«Так» на старті, %", "USDC"],
};
type PanelStatus = CreatorStatus & Readonly<{ ladder: LadderPlan | null }>;

const LADDER_STAGE: Record<LadderPlanRow["stage"], string> = { planned: "", ryntra: "створено", foreign: "адреса зайнята" };
/** A dollar figure of a coin's ladder: cents unless its step is a hundred dollars or more. */
const money = (value: number, step: number) => value.toLocaleString("en-US", { maximumFractionDigits: step >= 100 ? 0 : 2, minimumFractionDigits: step >= 100 ? 0 : 2 });
/** The ladder's end as its markets name it: «20:00 UTC, 6 груд.». */
const utcEnd = (iso: string) => {
  const at = new Date(iso);
  return `${String(at.getUTCHours()).padStart(2, "0")}:00 UTC, ${at.toLocaleDateString("uk-UA", { day: "numeric", month: "short", timeZone: "UTC" })}`;
};

/** Why the rule's price source proposes no result: the result is then named by hand. */
const NO_PYTH: Record<NonNullable<Extract<RuleProposal, { kind: "pyth" }>["reason"]>, string> = {
  archive: "архів Pyth не дав відповіді",
  key: "архів Pyth просить ключ",
  timeout: "архів Pyth не відповів вчасно",
  early: "секунда строку ще не устоялась",
  late: "в архіві лише ціна після строку",
  stale: "ціна старша за хвилину до строку",
  split: "у секунду строку ціни по обидва боки порога",
  equal: "ціна дорівнює порогу — за правилом це «Ні»; назви вручну",
  straddle: "поріг між оновленнями довкола строку",
  rule: "правило не про ціну Pyth",
};
const NO_PHOENIX: Record<NonNullable<Extract<RuleProposal, { kind: "phoenix" }>["reason"]>, string> = {
  early: "бар Phoenix ще не закритий",
  unanswered: "Phoenix не відповів",
  timeout: "Phoenix не відповів вчасно",
  missing: "у Phoenix немає бару цієї хвилини — правило бере останній раніший бар; перевір вручну: rule-price-check",
  unreadable: "Phoenix віддав бар без ціни маркування — перевір вручну",
  equal: "ціна дорівнює порогу — за правилом це «Ні»; назви вручну",
};
const noProposal = (p: RuleProposal | null) => (!p ? "правило без джерела ціни" : p.kind === "phoenix" ? (p.reason ? NO_PHOENIX[p.reason] : "—") : p.reason ? NO_PYTH[p.reason] : "—");
/** The reason, ending in what to do: «вручну» once. */
const byHand = (text: string) => (text.includes("вручну") ? text : `${text} · вручну`);
const dollars = (value: number, decimals: number) => `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: decimals })}`;
/** A price by the rule: as many decimals as a small price needs. */
const rulePrice = (value: number) => dollars(value, value < 1 ? 6 : value < 1_000 ? 4 : 2);
/** The rule's price beside its threshold: more decimals (up to 8) while the two would read the same but are not. */
const rulePriceBeside = (price: number, threshold: number) => {
  const line = rulePrice(threshold);
  let text = rulePrice(price);
  for (let decimals = 3; text === line && price !== threshold && decimals <= 8; decimals += 1) text = dollars(price, decimals);
  return text;
};
/** A time as the source stamps it: «19:59:53 UTC». */
const utcClock = (seconds: number) => `${new Date(seconds * 1000).toISOString().slice(11, 19)} UTC`;
/** The proposal's price with its source: «$61.6000 · Pyth». */
const priceCell = (p: RuleProposal | null) => (p?.price != null ? `${rulePriceBeside(p.price, p.threshold)} · ${p.kind === "phoenix" ? "Phoenix" : "Pyth"}` : "—");
/** When that price is from: Pyth's publish time and its age, or the opening minute of Phoenix's bar. */
const timeCell = (p: RuleProposal | null) => {
  if (!p) return "—";
  if (p.kind === "phoenix") return p.barOpenSeconds != null ? `бар ${utcClock(p.barOpenSeconds).slice(0, 5)} UTC` : "—";
  return p.publishTime != null ? `${utcClock(p.publishTime)}${p.ageSeconds ? ` · −${p.ageSeconds} с` : ""}` : "—";
};
const SIDE = { yes: "Так", no: "Ні" } as const;
/** A count of markets in Ukrainian. */
const marketsWord = (n: number) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? "ринок" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "ринки" : "ринків"}`;

const STAGE: Record<CreatorMarketRow["stage"], string> = { planned: "ще не створено", open: "торгується", awaiting: "чекає результату", resolved: "результат названо", foreign: "адреса зайнята" };

async function errorOf(response: Response): Promise<string> {
  const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } | string };
  return typeof body.error === "string" ? body.error : body.error?.message ?? `HTTP ${response.status}`;
}

/**
 * Ryntra's own pm-AMM markets, for the operator. Each market is on record before it exists (question, end, rule,
 * source); here the operator creates it with the creator wallet's signature, names its result after the end, and collects
 * the liquidity back. The morning reads top to bottom: the ended markets' results, proposed from each rule's price source and
 * named under one approval; the liquidity of the named ones, under the next; then the day's ladder. The server builds,
 * checks and simulates every transaction on mainnet and relays only what the creator wallet signed; it holds no key.
 */
export function PmAmmPanel() {
  const [status, setStatus] = useState<PanelStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [wallets, setWallets] = useState<readonly DetectedWallet[]>([]);
  const [wallet, setWallet] = useState<WalletConnection | null>(null);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [busy, setBusy] = useState(false);
  const [liquidity, setLiquidity] = useState<Record<string, string>>({});
  const [opening, setOpening] = useState<Record<string, string>>({});
  /** The ladder's rows left out (by market id) and its chances changed by hand, %; the liquidity of each of its markets. */
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [ladderChance, setLadderChance] = useState<Record<string, string>>({});
  const [ladderLiquidity, setLadderLiquidity] = useState("50");
  /** The ladder's day, «YYYY-MM-DD»; empty — today's (or tomorrow's when today's is too near). */
  const [day, setDay] = useState("");
  const [batch, setBatch] = useState<BatchFlow | null>(null);
  /** The rows unticked in the morning's two tables, by market id. */
  const [untickedResults, setUntickedResults] = useState<ReadonlySet<string>>(new Set());
  const [untickedCollect, setUntickedCollect] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(day ? `${ROUTE}?end=${day}` : ROUTE, { cache: "no-store" });
      if (!response.ok) throw new Error(await errorOf(response));
      setStatus((await response.json()) as PanelStatus);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не прочитано.");
    } finally {
      setLoading(false);
    }
  }, [day]);

  useEffect(() => {
    void load();
    setWallets(detectWallets());
  }, [load]);

  const connect = async (name: string) => {
    const result = await connectWallet(name);
    if (result.ok) setWallet(result.connection);
    else setError(result.reason);
  };

  const prepare = async (key: string, request: Action) => {
    setBusy(true);
    setFlow({ key, request, ticket: null, receivedAtMs: 0, sent: null });
    try {
      const response = await adminPost(ROUTE, { step: "build", request });
      if (!response.ok) throw new Error(await errorOf(response));
      setFlow({ key, request, ticket: (await response.json()) as CreatorTicket, receivedAtMs: Date.now(), sent: null });
      setError(null);
    } catch (e) {
      setFlow(null);
      setError(e instanceof Error ? e.message : "Не зібрано.");
    } finally {
      setBusy(false);
    }
  };

  const signAndSend = async () => {
    if (!flow?.ticket || !wallet) return;
    const life = { receivedAtMs: flow.receivedAtMs, signableMs: MAX_SIGNABLE_WINDOW_MS };
    /* Bytes near the end of their blockhash's life are built again first; bytes signed past it are never sent. */
    if (!mayOpenWallet(life)) return void prepare(flow.key, flow.request);
    setBusy(true);
    try {
      const signed = await signTransaction({ wallet: wallet.wallet, address: wallet.address, unsignedWireBase64: flow.ticket.transaction, chain: "solana:mainnet" });
      if (!signed.ok) throw new Error(signed.reason);
      if (signableWindowClosed(life)) throw new Error("Підписано надто пізно: байти вже не ляжуть. Підготуй ще раз.");
      const response = await adminPost(ROUTE, { step: "send", request: flow.request, signed: signed.signedWireBase64 });
      if (!response.ok) throw new Error(await errorOf(response));
      setFlow({ ...flow, sent: (await response.json()) as RelayAnswer });
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не надіслано.");
    } finally {
      setBusy(false);
    }
  };

  const ladderRows = (status?.ladder?.coins ?? []).flatMap((coin) => coin.rows.filter((r) => r.stage === "planned").map((r) => ({ coin, row: r })));
  const chosen = ladderRows.filter(({ row: r }) => !skipped.has(r.marketId));

  const prepareBatch = async (kind: BatchKind, requests: readonly Action[], rows: readonly BatchRow[]) => {
    if (requests.length === 0) return setError(kind === "ladder" ? "Обери ринки драбини." : "Обери ринки.");
    setBusy(true);
    setFlow(null);
    setBatch({ kind, requests, rows, built: null, receivedAtMs: 0, answers: null });
    try {
      const response = await adminPost(ROUTE, { step: "build", requests });
      if (!response.ok) throw new Error(await errorOf(response));
      setBatch({ kind, requests, rows, built: (await response.json()) as CreatorTickets, receivedAtMs: Date.now(), answers: null });
      setError(null);
    } catch (e) {
      setBatch(null);
      setError(e instanceof Error ? e.message : "Не зібрано.");
    } finally {
      setBusy(false);
    }
  };

  const prepareLadder = () => {
    const raw = Math.round(Number(ladderLiquidity) * 1_000_000);
    if (!(raw > 0)) return setError("Ліквідність на ринок — понад 0 USDC.");
    const requests: Action[] = [];
    const rows: BatchRow[] = [];
    for (const { coin, row: r } of chosen) {
      const bps = Math.round(Number(ladderChance[r.marketId] ?? String(r.openingBps / 100)) * 100);
      if (!(bps >= 100 && bps <= 9_900)) return setError(`«Так» на старті — 1…99 % (${r.question}).`);
      requests.push({ action: "create", marketId: r.marketId, liquidity: String(raw), openingBps: bps, ladder: { asset: coin.asset, threshold: r.threshold, endsAt: status!.ladder!.endsAt } });
      rows.push({ question: r.question, cells: [String(bps / 100), usdc(String(raw))] });
    }
    void prepareBatch("ladder", requests, rows);
  };

  const signBatch = async () => {
    if (!batch?.built || !wallet) return;
    const life = { receivedAtMs: batch.receivedAtMs, signableMs: MAX_SIGNABLE_WINDOW_MS };
    /* Bytes near the end of their blockhash's life are built again first; bytes signed past it are never sent. */
    if (!mayOpenWallet(life)) return void prepareBatch(batch.kind, batch.requests, batch.rows);
    setBusy(true);
    try {
      const signed = await signTransactions({ wallet: wallet.wallet, address: wallet.address, unsignedWireBase64: batch.built.tickets.map((t) => t.transaction), chain: "solana:mainnet" });
      if (!signed.ok) throw new Error(signed.reason);
      if (signableWindowClosed(life)) throw new Error("Підписано надто пізно: байти вже не ляжуть. Підготуй ще раз.");
      const response = await adminPost(ROUTE, { step: "send", requests: batch.requests, signed: signed.signedWireBase64 });
      if (!response.ok) throw new Error(await errorOf(response));
      setBatch({ ...batch, answers: ((await response.json()) as { answers: SendAnswer[] }).answers });
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не надіслано.");
    } finally {
      setBusy(false);
    }
  };

  const creatorConnected = Boolean(wallet && status && wallet.address === status.creator);

  const ticketCard = (key: string) => {
    if (!flow || flow.key !== key) return null;
    if (!flow.ticket) return <p className={ext.subtle}>Збираю й перевіряю на mainnet…</p>;
    const t = flow.ticket;
    return (
      <div className={ext.subsection}>
        <dl className={ext.kv}>
          <div>
            <dt>SOL на мережу й ренту</dt>
            <dd className={ext.kvMono}>{(t.solCostLamports / 1e9).toFixed(4)}</dd>
          </div>
          <div>
            <dt>USDC</dt>
            <dd className={ext.kvMono}>{usdc(t.collateralDelta)}</dd>
          </div>
          {t.memo ? (
            <div>
              <dt>Правило в транзакції</dt>
              <dd>{t.memo}</dd>
            </div>
          ) : null}
        </dl>
        <p className={ext.subtle}>{PM_AMM_RISK.uk}</p>
        {flow.sent ? (
          <p className={`${styles.banner} ${flow.sent.landed ? styles.bannerOk : styles.bannerError}`} role="status">
            {flow.sent.landed ? "У ланцюгу." : flow.sent.error ?? "Ще не видно в ланцюгу — перевір підпис."}{" "}
            <a href={solscan("tx", flow.sent.signature)} target="_blank" rel="noreferrer noopener">
              {short(flow.sent.signature)} <ArrowSquareOut size={12} aria-hidden />
            </a>
          </p>
        ) : (
          <span className={ext.inlineActions}>
            <button type="button" className={`${styles.btn} ${styles.btnSm} ${styles.btnPrimary}`} disabled={busy || !creatorConnected} onClick={() => void signAndSend()}>
              {creatorConnected ? "Підписати гаманцем творця" : "Під’єднай гаманець творця"}
            </button>
            <button type="button" className={`${styles.btn} ${styles.btnSm} ${styles.btnGhost}`} disabled={busy} onClick={() => setFlow(null)}>
              Скасувати
            </button>
          </span>
        )}
      </div>
    );
  };

  const row = (m: CreatorMarketRow) => {
    const ended = Date.parse(m.endsAt) <= Date.now();
    return (
      <section key={m.marketId} className={styles.card} aria-label={m.question}>
        <div className={styles.cardHead}>
          <h2 className={styles.cardTitle}>{m.question}</h2>
          <span className={`${ext.chip} ${m.stage === "open" ? ext.chipOk : m.stage === "awaiting" ? ext.chipWarn : m.stage === "foreign" ? ext.chipRisk : ext.chipMuted}`}>
            <i className={ext.chipDot} aria-hidden />
            {STAGE[m.stage]}
            {m.winner ? ` · ${m.winner === "yes" ? "Так" : "Ні"}` : ""}
          </span>
          <span className={styles.cardSpacer} />
          <InfoControl label="Правило й джерело">
            <p>{m.rule}</p>
            <p>Джерело: {m.source}</p>
          </InfoControl>
        </div>
        <dl className={ext.kv}>
          <div>
            <dt>Кінець</dt>
            <dd>{formatDateTime(m.endsAt)}</dd>
          </div>
          <div>
            <dt>Адреса</dt>
            <dd className={ext.kvMono}>
              <a href={solscan("account", m.address)} target="_blank" rel="noreferrer noopener">
                {short(m.address)} <ArrowSquareOut size={12} aria-hidden />
              </a>
            </dd>
          </div>
          <div>
            <dt>У сховищі ринку</dt>
            <dd className={ext.kvMono}>{usdc(m.vault)} USDC</dd>
          </div>
        </dl>
        {m.stage === "planned" && !ended ? (
          <div className={styles.btnRow}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Ліквідність, USDC</span>
              <input className={styles.input} inputMode="decimal" value={liquidity[m.marketId] ?? "50"} onChange={(e) => setLiquidity({ ...liquidity, [m.marketId]: e.target.value })} />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>«Так» на старті, %</span>
              <input className={styles.input} inputMode="numeric" value={opening[m.marketId] ?? String(m.openingBps / 100)} onChange={(e) => setOpening({ ...opening, [m.marketId]: e.target.value })} />
            </label>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnSm}`}
              disabled={busy}
              onClick={() => {
                const raw = Math.round(Number(liquidity[m.marketId] ?? "50") * 1_000_000);
                const bps = Math.round(Number(opening[m.marketId] ?? String(m.openingBps / 100)) * 100);
                if (!(raw > 0) || !(bps >= 100 && bps <= 9_900)) return setError("Ліквідність понад 0; «Так» на старті — 1…99 %.");
                void prepare(m.marketId, { action: "create", marketId: m.marketId, liquidity: String(raw), openingBps: bps });
              }}
            >
              Підготувати створення
            </button>
          </div>
        ) : null}
        {m.stage === "awaiting" ? (
          <span className={ext.inlineActions}>
            <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={busy} onClick={() => void prepare(m.marketId, { action: "resolve", market: m.address, side: "yes" })}>
              Результат: Так
            </button>
            <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={busy} onClick={() => void prepare(m.marketId, { action: "resolve", market: m.address, side: "no" })}>
              Результат: Ні
            </button>
          </span>
        ) : null}
        {m.stage === "resolved" ? (
          <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={busy} onClick={() => void prepare(m.marketId, { action: "collect", market: m.address })}>
            Забрати ліквідність
          </button>
        ) : null}
        {ticketCard(m.marketId)}
      </section>
    );
  };

  /** One approval's batch, once built: its own rows as they were built, what it costs, the sign button, then what each send answered. */
  const batchBlock = (kind: BatchKind) => {
    if (batch?.kind !== kind) return null;
    const built = batch.built;
    if (!built) return <p className={ext.subtle}>Збираю й перевіряю кожну транзакцію на mainnet…</p>;
    return (
      <div className={ext.subsection}>
        <div className={styles.tableWrap}>
          <table className={styles.table} aria-label="Під підпис">
            <thead>
              <tr>
                <th scope="col">Під підпис · {batch.rows.length}</th>
                {BATCH_COLUMNS[kind].map((label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {batch.rows.map((r, i) => (
                <tr key={i}>
                  <td>{r.question}</td>
                  {r.cells.map((cell, j) => (
                    <td key={j}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <dl className={ext.kv}>
          <div>
            <dt>Транзакцій під один підпис</dt>
            <dd className={ext.kvMono}>{built.tickets.length}</dd>
          </div>
          {kind === "ladder" ? (
            <div>
              <dt>USDC у ринки</dt>
              <dd className={ext.kvMono}>{usdc(built.liquidity)}</dd>
            </div>
          ) : (
            <div>
              <dt>USDC до гаманця творця</dt>
              <dd className={ext.kvMono}>{usdc(String(built.tickets.reduce((sum, t) => sum + BigInt(t.collateralDelta), 0n)))}</dd>
            </div>
          )}
          <div>
            <dt>{kind === "ladder" ? "SOL на мережу й ренту" : "SOL на мережу"}</dt>
            <dd className={ext.kvMono}>{(built.solCostLamports / 1e9).toFixed(kind === "ladder" ? 4 : 6)}</dd>
          </div>
        </dl>
        {kind === "ladder" ? <p className={ext.subtle}>{PM_AMM_RISK.uk}</p> : null}
        {kind === "resolve" && !batch.answers ? <p className={ext.subtle}>Результат незворотний: звір кожен рядок перед підписом.</p> : null}
        {batch.answers ? (
          <ul className={ext.subtle}>
            {batch.answers.map((a, i) => {
              const label = batch.rows[i] ? `${batch.rows[i]!.question} · ` : "";
              return (
                <li key={i}>
                  {label}
                  {"signature" in a ? (
                    <a href={solscan("tx", a.signature)} target="_blank" rel="noreferrer noopener">
                      {a.landed ? "У ланцюгу" : a.error ?? "Ще не видно"} · {short(a.signature)} <ArrowSquareOut size={12} aria-hidden />
                    </a>
                  ) : (
                    a.error.message
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <span className={ext.inlineActions}>
            <button type="button" className={`${styles.btn} ${styles.btnSm} ${styles.btnPrimary}`} disabled={busy || !creatorConnected} onClick={() => void signBatch()}>
              {creatorConnected ? `Підписати один раз · ${built.tickets.length}` : "Під’єднай гаманець творця"}
            </button>
            <button type="button" className={`${styles.btn} ${styles.btnSm} ${styles.btnGhost}`} disabled={busy} onClick={() => setBatch(null)}>
              Скасувати
            </button>
          </span>
        )}
      </div>
    );
  };

  const tick = (set: ReadonlySet<string>, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.delete(id);
    else next.add(id);
    return next;
  };

  /** Ticked rows past one approval: said in one line, and marked in their row. */
  const laterLine = (now: number, later: number) => (later > 0 ? <span className={ext.subtle}>{`У цьому підписі ${now}, ще ${later} — наступним`}</span> : null);

  /** The ended markets awaiting their result: what each one's rule's price gives, and the proposed ones under one approval. */
  const resultsSection = (rows: readonly CreatorMarketRow[]) => {
    const { now, later } = splitTicked(withProposal(rows), untickedResults);
    const inThis = new Set(now.map((m) => m.marketId));
    const locked = busy || (batch?.kind === "resolve" && Boolean(batch.built) && !batch.answers);
    const prepareResults = () =>
      void prepareBatch(
        "resolve",
        now.map((m): Action => ({ action: "resolve", market: m.address, side: m.proposal!.side! })),
        now.map((m) => ({ question: m.question, cells: [SIDE[m.proposal!.side!], priceCell(m.proposal), timeCell(m.proposal)] })),
      );
    return (
      <section className={styles.card} aria-label="Результати">
        <div className={styles.cardHead}>
          <h2 className={styles.cardTitle}>Результати · {marketsWord(rows.length)} чекають</h2>
          <span className={styles.cardSpacer} />
          <InfoControl label="Звідки результат">
            <p>
              Драбина дня — ціна маркування ф’ючерса Phoenix: закриття хвилинного бару, що відкривається за хвилину до
              строку. Пропозиція є лише з цього бару, коли він закритий. Ринки з запису — остання ціна Pyth, опублікована не
              пізніше строку, з усіма оновленнями тієї секунди.
            </p>
            <p>Пропозиції немає, якщо джерело не відповіло, ціни немає або вона дорівнює порогу. Тоді результат — кнопками в картці ринку.</p>
          </InfoControl>
        </div>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Ринок</th>
                <th scope="col" className={styles.cellNum}>Поріг</th>
                <th scope="col" className={styles.cellNum}>Ціна за правилом</th>
                <th scope="col" className={styles.cellNum}>Час ціни</th>
                <th scope="col">Результат</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => {
                const p = m.proposal;
                const on = Boolean(p?.side) && !untickedResults.has(m.marketId);
                return (
                  <tr key={m.marketId}>
                    <td>
                      <label>
                        <input type="checkbox" checked={on} disabled={!p?.side || locked} onChange={(e) => setUntickedResults(tick(untickedResults, m.marketId, e.target.checked))} />{" "}
                        {m.question}
                      </label>
                    </td>
                    <td className={styles.cellNum}>{p ? rulePrice(p.threshold) : "—"}</td>
                    <td className={styles.cellNum}>{priceCell(p)}</td>
                    <td className={styles.cellNum}>{timeCell(p)}</td>
                    <td>
                      {p?.side ? (
                        <span className={`${ext.chip} ${p.side === "yes" ? ext.chipOk : ext.chipRisk}`}>
                          <i className={ext.chipDot} aria-hidden />
                          {SIDE[p.side]}
                          {on && !inThis.has(m.marketId) ? " · наступним підписом" : ""}
                        </span>
                      ) : (
                        <span className={ext.subtle}>{byHand(noProposal(p))}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className={styles.btnRow}>
          <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={locked || now.length === 0} onClick={prepareResults}>
            Назвати результати · {now.length}
          </button>
          {laterLine(now.length, later)}
        </div>
        {batchBlock("resolve")}
      </section>
    );
  };

  /** The markets with a named result and something of the creator's left on them: collected under one approval. */
  const collectSection = (rows: readonly CreatorMarketRow[]) => {
    const { now, later } = splitTicked(rows, untickedCollect);
    const inThis = new Set(now.map((m) => m.marketId));
    const locked = busy || (batch?.kind === "collect" && Boolean(batch.built) && !batch.answers);
    const prepareCollect = () =>
      void prepareBatch(
        "collect",
        now.map((m): Action => ({ action: "collect", market: m.address })),
        now.map((m) => ({ question: m.question, cells: [m.winner ? SIDE[m.winner] : "—", usdc(m.vault)] })),
      );
    return (
      <section className={styles.card} aria-label="Ліквідність">
        <div className={styles.cardHead}>
          <h2 className={styles.cardTitle}>Ліквідність · {marketsWord(rows.length)} з названим результатом</h2>
        </div>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Ринок</th>
                <th scope="col">Результат</th>
                <th scope="col" className={styles.cellNum}>У сховищі, USDC</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => {
                const on = !untickedCollect.has(m.marketId);
                return (
                  <tr key={m.marketId}>
                    <td>
                      <label>
                        <input type="checkbox" checked={on} disabled={locked} onChange={(e) => setUntickedCollect(tick(untickedCollect, m.marketId, e.target.checked))} />{" "}
                        {m.question}
                      </label>
                    </td>
                    <td>
                      {m.winner ? SIDE[m.winner] : "—"}
                      {on && !inThis.has(m.marketId) ? " · наступним підписом" : ""}
                    </td>
                    <td className={styles.cellNum}>{usdc(m.vault)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className={styles.btnRow}>
          <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={locked || now.length === 0} onClick={prepareCollect}>
            Забрати ліквідність · {now.length}
          </button>
          {laterLine(now.length, later)}
        </div>
        {batchBlock("collect")}
      </section>
    );
  };

  const ladderSection = (plan: LadderPlan) => {
    const liquidityEach = Number(ladderLiquidity);
    const total = Number.isFinite(liquidityEach) ? liquidityEach * chosen.length : 0;
    /* A batch on its way keeps the day: a new day would re-read everything under it. */
    const dayLocked = busy || loading || Boolean(batch && !batch.answers);
    /* A ladder built and awaiting its signature keeps its rows, chances and liquidity: what is on screen is what is signed. */
    const locked = busy || (batch?.kind === "ladder" && Boolean(batch.built) && !batch.answers);
    return (
      <section className={styles.card} aria-label="Драбина дня">
        <div className={styles.cardHead}>
          <h2 className={styles.cardTitle}>Драбина дня · до {utcEnd(plan.endsAt)}</h2>
          <span className={styles.cardSpacer} />
          <span className={ext.inlineActions}>
            <button type="button" className={`${styles.btn} ${styles.btnSm} ${day ? styles.btnGhost : ""}`} disabled={dayLocked} aria-pressed={!day} onClick={() => setDay("")}>
              Сьогодні · 20:00 UTC
            </button>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Кінець — 20:00 UTC дня</span>
              <input
                className={styles.input}
                type="date"
                aria-label="День кінця драбини"
                disabled={dayLocked}
                value={day || plan.endsAt.slice(0, 10)}
                onChange={(e) => {
                  setSkipped(new Set());
                  setLadderChance({});
                  setDay(e.target.value);
                }}
              />
            </label>
          </span>
          <InfoControl label="Як складено драбину">
            <p>
              Кінець — 20:00 UTC обраного дня; пороги й чесний шанс рахуються з годин до нього. Пороги стоять навколо ціни
            Phoenix з кроком у половину очікуваного руху до кінця (σ√t, σ — з годинних свічок
              Phoenix за тиждень). Ціна «Так» на старті — шанс, що ціна закінчиться вище порога, у лог-нормальній моделі без
              дрейфу. Правило кожного ринку випливає з його питання й кінця, а адреса ринку — з хешу правила: записано до
              створення без нового випуску коду. Результат — ціна маркування ф’ючерса Phoenix на кінець.
            </p>
            {plan.missing.map((m) => (
              <p key={m.asset}>
                {m.asset}: {m.reason}
              </p>
            ))}
          </InfoControl>
        </div>
        {plan.late ? <p className={ext.subtle}>{plan.late === "past" ? "Кінець цього дня вже минув — обери інший день." : "До кінця цього дня менше 10 хвилин — обери інший день."}</p> : null}
        {plan.coins.map((coin) => (
          <div key={coin.asset} className={ext.subsection}>
            <dl className={ext.kv}>
              <div>
                <dt>{coin.asset} · Phoenix</dt>
                <dd className={ext.kvMono}>${money(coin.price, coin.step)}</dd>
              </div>
              <div>
                <dt>Крок</dt>
                <dd className={ext.kvMono}>${money(coin.step, coin.step)}</dd>
              </div>
              <div>
                <dt>Очікуваний рух до кінця</dt>
                <dd className={ext.kvMono}>±${money(coin.move, coin.step)}</dd>
              </div>
            </dl>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Поріг</th>
                    <th scope="col" className={styles.cellNum}>Чесно, %</th>
                    <th scope="col" className={styles.cellNum}>«Так» на старті, %</th>
                    <th scope="col" aria-label="Правило" />
                  </tr>
                </thead>
                <tbody>
                  {coin.rows.map((r) => (
                    <tr key={r.marketId}>
                      <td>
                        <label style={{ whiteSpace: "nowrap" }}>
                          <input
                            type="checkbox"
                            checked={r.stage === "planned" && !skipped.has(r.marketId)}
                            disabled={r.stage !== "planned" || locked}
                            onChange={(e) => {
                              const next = new Set(skipped);
                              if (e.target.checked) next.delete(r.marketId);
                              else next.add(r.marketId);
                              setSkipped(next);
                            }}
                          />{" "}
                          вище {r.threshold}
                          {r.stage !== "planned" ? ` · ${LADDER_STAGE[r.stage]}` : ""}
                        </label>
                      </td>
                      <td className={styles.cellNum}>{(r.chance * 100).toFixed(1)}</td>
                      <td className={styles.cellNum}>
                        <input
                          className={styles.input}
                          style={{ width: "4.5em", textAlign: "right" }}
                          inputMode="decimal"
                          aria-label={`«Так» на старті, ${r.question}`}
                          disabled={r.stage !== "planned" || locked}
                          value={ladderChance[r.marketId] ?? String(r.openingBps / 100)}
                          onChange={(e) => setLadderChance({ ...ladderChance, [r.marketId]: e.target.value })}
                        />
                      </td>
                      <td>
                        <InfoControl label="Правило ринку">
                          <p>{r.question}</p>
                          <p>{r.rule}</p>
                          <p>Джерело: {r.source}</p>
                        </InfoControl>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
        <div className={styles.btnRow}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Ліквідність на ринок, USDC</span>
            <input className={styles.input} inputMode="decimal" disabled={locked} value={ladderLiquidity} onChange={(e) => setLadderLiquidity(e.target.value)} />
          </label>
          <button type="button" className={`${styles.btn} ${styles.btnSm}`} disabled={locked || chosen.length === 0} onClick={() => prepareLadder()}>
            Підготувати {marketsWord(chosen.length)} · {total.toFixed(2)} USDC
          </button>
        </div>
        {batchBlock("ladder")}
      </section>
    );
  };

  return (
    <div>
      <div className={styles.cardHead}>
        <h1 className={styles.pageTitle}>Ринки прогнозів</h1>
        <InfoControl label="Що тут робиться">
          <p>
            Ринки «Так / Ні» на pm-AMM, які створює Ryntra. Творець ринку отримує половину комісії 2 % з кожної купівлі й
            продажу і сам називає результат — тому правило й джерело записані до створення, а створення несе їх у
            транзакції. Кожну транзакцію сервер збирає, перевіряє й симулює на mainnet; підписує лише гаманець творця.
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

      {status ? (
        <section className={styles.card} aria-label="Гаманець творця">
          <dl className={ext.kv}>
            <div>
              <dt>Гаманець творця</dt>
              <dd className={ext.kvMono}>
                <a href={solscan("account", status.creator)} target="_blank" rel="noreferrer noopener">
                  {short(status.creator)} <ArrowSquareOut size={12} aria-hidden />
                </a>
              </dd>
            </div>
            <div>
              <dt>SOL</dt>
              <dd className={ext.kvMono}>{status.sol.toFixed(4)}</dd>
            </div>
            <div>
              <dt>USDC</dt>
              <dd className={ext.kvMono}>{usdc(status.usdc)}</dd>
            </div>
            <div>
              <dt>Під’єднано</dt>
              <dd className={ext.kvMono}>{wallet ? `${wallet.wallet} · ${short(wallet.address)}${creatorConnected ? "" : " — не творець"}` : "—"}</dd>
            </div>
          </dl>
          {!creatorConnected ? (
            <span className={ext.inlineActions}>
              {wallets.map((w) => (
                <button key={w.name} type="button" className={`${styles.btn} ${styles.btnSm}`} onClick={() => void connect(w.name)}>
                  {w.name}
                </button>
              ))}
              {wallets.length === 0 ? <span className={ext.subtle}>Гаманця в браузері не знайдено.</span> : null}
            </span>
          ) : null}
        </section>
      ) : null}

      {status && status.markets.some((m) => m.stage === "awaiting") ? resultsSection(status.markets.filter((m) => m.stage === "awaiting")) : null}

      {status && toCollect(status.markets).length > 0 ? collectSection(toCollect(status.markets)) : null}

      {status?.ladder ? ladderSection(status.ladder) : null}

      {status?.markets.map(row)}
    </div>
  );
}
