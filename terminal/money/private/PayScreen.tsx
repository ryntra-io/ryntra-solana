'use client';

import { useEffect, useRef, useState } from 'react';
import { dateText, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { useWallet } from '@/city/lib/trade/wallet';
import { buildWalletPayment, paidIn, walletLamports } from '@/lib/privacy/invoices/chain.client';
import { PAY_PATH, decodeInvoice, encodeInvoice } from '@/lib/privacy/invoices/code';
import { checkMark, encodeMark, markMessage, markedFragment, splitPayHash, type MarkRefusal, type PaymentMark } from '@/lib/privacy/invoices/mark';
import { PRIVATE_INVOICE_COINS, coinOf, shortAddress, timeLeft, type PrivateInvoice } from '@/lib/privacy/invoices/model';
import { WAY_SEEN, failureOf, payView, payWay, walletShort, type PayFailure, type PayWay } from '@/lib/privacy/invoices/pay';
import { paymentHere, rememberPayment, type PaidHere } from '@/lib/privacy/invoices/store.client';
import { usePrivateInvoices, type Confirmed } from '@/lib/privacy/invoices/usePrivateInvoices';
import { PrivateError, submit } from '@/lib/privacy/flows';
import { PRIVATE_NET, PRIVATE_TEST, explorerUrl } from '@/lib/privacy/network';
import { signedAsIs } from '@/lib/privacy/report/receipt';
import { loadPrivate } from '@/lib/privacy/sdk.client';
import { usePrivate } from '@/lib/privacy/usePrivate';
import { walletSigner } from '@/lib/privacy/wallet.client';
import { isPhoneUserAgent, withoutFragment } from '@/lib/solana/open-in-wallet';
import { signMessageWithWallet } from '@/lib/solana/wallet-signin.client';
import { Glyph } from '@/terminal/portfolio/glyphs';
import { SeenLine } from '@/terminal/portfolio/private/PrivateBalance';
import { PRIVATE } from '@/terminal/portfolio/private/words';
import { connectWallet } from '@/terminal/shell/Wallet';
import { Action, ActionBody, Chip, Figure, Info, Kick, Page, PageHead, Panel, Quiet } from '@/terminal/ui';
import { ItemLines, leftText, sumOf } from './PrivateInvoices';
import { PRIVATE_INVOICE_WORDS } from './words';
import m from '../money.module.css';
import p from './private-invoices.module.css';

type VaEvent = { url: string } & Record<string, unknown>;
type Va = ((...args: unknown[]) => void) & { q?: unknown[] };

/*
 * The invoice rides in the `#fragment` — «what it is for» with it. Before any analytics event of this page can be sent,
 * every event's address loses its fragment: the queue `window.va` is Vercel Analytics' own documented way to set
 * `beforeSend` ahead of its script (as the claim page does). This runs when the module loads, before the script is in.
 */
if (typeof window !== 'undefined') {
  const holder = window as unknown as { va?: Va; vaq?: unknown[] };
  holder.va ??= ((...args: unknown[]) => void (holder.vaq ??= []).push(args)) as Va;
  holder.va('beforeSend', (event: VaEvent) => ({ ...event, url: withoutFragment(event.url) }));
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const copyHere = () => copyText(window.location.href);

type Read = 'reading' | 'broken' | 'ready';

/** The recipient's read of a payer's confirmation: not asked yet, being checked, or what it came to. */
type Marked = 'idle' | 'checking' | Confirmed;

/** Why the payer's wallet gave no confirmation: it said no, or it cannot sign the text as it is. */
type ConfirmSaid = 'refused' | 'cannot';

/** A refusal a second try may change: the payment not indexed yet, or a read that failed. */
const TRY_AGAIN: ReadonlySet<MarkRefusal> = new Set<MarkRefusal>(['noPayment', 'unread']);

/**
 * The payer's page of a private invoice (`/private/pay#i=…`): from whom, the sum, what it is for, how long
 * is left; the line «Others see» for the way it is paid; one amber «Pay».
 *
 * - The payer's private balance holds the sum — a private transfer: the coin and the sum hidden, both addresses seen.
 * - It does not (or there is none) — one approval puts the sum from the wallet straight into the recipient's private
 *   balance; one honest line says the sum will be seen.
 *
 * The invoice never leaves this browser: it is read from the fragment, and the payment carries no memo. The proof can
 * take up to 20 seconds; the press says so while it works. A payment made here is remembered here, so the page says
 * «Paid» rather than asking twice.
 *
 * The invoice's mark (`lib/privacy/invoices/mark.ts`). After the payment the payer may hand the recipient a
 * confirmation: their wallet signs one message (never a transaction) and the link, with the confirmation after the
 * invoice in its fragment, goes to the clipboard. The recipient opens that link here: the page holds the confirmation to
 * its signature, the recipient's own kept invoice and private history, and the paying transaction on chain — and only
 * then seals the invoice as paid. The sum alone never does.
 */
export function PayScreen() {
  const w = useWords(PRIVATE_INVOICE_WORDS);
  const pw = useWords(PRIVATE);
  const lang = useLang();
  const connection = useWallet((st) => st.connection);
  const wallets = useWallet((st) => st.wallets.length);
  const phase = usePrivate((st) => st.phase);
  const held = usePrivate((st) => st.held);
  const opening = usePrivate((st) => st.busy === 'open');
  const [read, setRead] = useState<Read>('reading');
  const [invoice, setInvoice] = useState<PrivateInvoice | null>(null);
  const [paidHere, setPaidHere] = useState<PaidHere | null>(null);
  // The signed confirmation the link carries after the invoice, when it carries one.
  const [markText, setMarkText] = useState<string | null>(null);
  const [marked, setMarked] = useState<Marked>('idle');
  const [again, setAgain] = useState(0);
  const sealed = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmSaid, setConfirmSaid] = useState<ConfirmSaid | null>(null);
  const [confirmCopied, setConfirmCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<PayFailure | 'short' | null>(null);
  const [phone, setPhone] = useState(false);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => setPhone(isPhoneUserAgent(navigator.userAgent)), []);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let live = true;
    const open = async () => {
      const parts = splitPayHash(window.location.hash);
      const found = await decodeInvoice(parts.invoice);
      if (!live) return;
      if (!found) return setRead('broken');
      sealed.current = false;
      setMarked('idle');
      setMarkText(parts.mark);
      setInvoice(found);
      setRead('ready');
      setPaidHere(await paymentHere(found.id));
    };
    void open();
    // A link pasted into the same tab changes only the fragment.
    window.addEventListener('hashchange', open);
    return () => {
      live = false;
      window.removeEventListener('hashchange', open);
    };
  }, []);

  // The payer's own private balance, read with their keys as in Portfolio: it decides which way pays.
  useEffect(() => {
    usePrivate.getState().follow(connection?.wallet ?? null, connection?.address ?? null);
  }, [connection?.wallet, connection?.address]);

  const payer = connection?.address ?? null;
  const view = invoice ? payView({ invoice, now, payer, paidHere: paidHere !== null }) : null;
  const mine = invoice && phase === 'ready' ? (held?.find((h) => h.mint === invoice.mint)?.amount ?? 0n) : null;
  const way = invoice ? payWay({ phase, held: mine }, invoice.amount) : 'wait';
  // The recipient opened a link that carries the payer's confirmation: the page checks it, whatever the clock says.
  const checks = invoice !== null && markText !== null && payer === invoice.to;
  const invoiceId = invoice?.id ?? null;
  const ready = phase === 'ready';

  useEffect(() => {
    if (!checks || !markText || !invoiceId || !payer || sealed.current) return;
    let live = true;
    setMarked('checking');
    const invoices = usePrivateInvoices.getState();
    invoices.follow(payer);
    void invoices.confirm(markText, invoiceId).then((got) => {
      if (!live) return;
      if (got.state === 'paid' || got.state === 'already') sealed.current = true;
      setMarked(got);
    });
    return () => {
      live = false;
    };
    // `ready` — the private balance was opened in this tab: its keys read the history a first try could not.
  }, [checks, markText, invoiceId, payer, ready, again]);

  /** «Confirmation for the recipient»: the paying wallet signs the mark once; the link goes to the clipboard. */
  async function confirm() {
    if (!invoice || !paidHere || confirming) return;
    setConfirmSaid(null);
    setConfirmCopied(false);
    let text = paidHere.confirmation ?? null;
    if (!text) {
      if (!connection || connection.address !== paidHere.payer) return;
      setConfirming(true);
      try {
        const mark: PaymentMark = { v: 1, net: PRIVATE_NET, id: invoice.id, tx: paidHere.signature, payer: paidHere.payer };
        const message = markMessage(mark);
        const signed = await signMessageWithWallet(connection.wallet, connection.address, message);
        if (!signed.ok) return setConfirmSaid(signed.state === 'UNSUPPORTED' ? 'cannot' : 'refused');
        // A wallet that signs an envelope of the text gives a signature the recipient's page cannot check: no link then.
        if (!signedAsIs(message, signed.signedMessage) || signed.signature.length !== 64) return setConfirmSaid('cannot');
        const made = encodeMark(mark, signed.signature);
        if ((await checkMark(made)).state === 'broken') return setConfirmSaid('cannot');
        text = made;
        const kept: PaidHere = { ...paidHere, confirmation: made };
        await rememberPayment(invoice.id, kept).catch(() => undefined);
        setPaidHere(kept);
      } catch {
        return setConfirmSaid('refused');
      } finally {
        setConfirming(false);
      }
    }
    // The wallet's window may have taken the page's focus, and the clipboard then refuses: the next press copies.
    setConfirmCopied(await copyText(`${window.location.origin}${PAY_PATH}#${markedFragment(await encodeInvoice(invoice), text)}`));
  }

  async function pay() {
    if (!invoice || !connection || busy || way === 'wait') return;
    setBusy(true);
    setFailure(null);
    const chosen: PayWay = way;
    try {
      // Before the wallet is asked, nothing can have moved: a failure here says so.
      let ctx: Awaited<ReturnType<typeof loadPrivate>>;
      let tx: unknown = null;
      try {
        ctx = await loadPrivate();
        if (walletShort(await walletLamports(ctx, connection.address), invoice, chosen)) return setFailure('short');
        if (chosen === 'wallet') tx = await buildWalletPayment(ctx, connection.address, invoice);
      } catch (error) {
        return setFailure(error instanceof PrivateError && error.code === 'NOT_REGISTERED' ? 'closed' : 'failed');
      }
      let signature: string | null = null;
      if (chosen === 'private') {
        const sent = await usePrivate.getState().send(invoice.to, invoice.amount);
        if (sent === 'link') return setFailure('closed');
        if (sent !== 'sent') return setFailure(failureOf(usePrivate.getState().failure?.code));
        signature = usePrivate.getState().last?.signature ?? null;
      } else {
        signature = (await submit(ctx, tx, { wallet: walletSigner(connection.wallet, connection.address) })).signature;
        paidIn(ctx, invoice);
      }
      if (!signature) return setFailure('unconfirmed');
      const mark: PaidHere = { signature, payer: connection.address, at: Date.now() };
      await rememberPayment(invoice.id, mark).catch(() => undefined);
      setPaidHere(mark);
    } catch (error) {
      setFailure(failureOf(error instanceof PrivateError ? error.code : null));
    } finally {
      setBusy(false);
    }
  }

  const sum = invoice ? sumOf(invoice, lang) : null;
  const left = invoice ? leftText(timeLeft(invoice, now), w) : null;

  const settledBy = marked !== 'idle' && marked !== 'checking' && (marked.state === 'paid' || marked.state === 'already') ? marked : null;

  let action = null;
  if (view === 'paidHere' && paidHere) {
    const canSign = connection?.address === paidHere.payer;
    action = (
      <>
        <p className={p.tx} role="status">
          {w.paidHere}{' '}
          <a href={explorerUrl('tx', paidHere.signature)} target="_blank" rel="noreferrer">
            {w.tx}
          </a>
        </p>
        {confirmSaid ? (
          <p className={p.fail} role="alert" data-pay-confirm={confirmSaid}>
            {confirmSaid === 'cannot' ? w.confirmCannot : w.confirmRefused}
          </p>
        ) : null}
        {paidHere.confirmation || canSign ? (
          <div className={p.confirm}>
            <Quiet full disabled={confirming} aria-busy={confirming || undefined} onClick={() => void confirm()}>
              {confirming ? w.opening : confirmCopied ? w.confirmCopied : paidHere.confirmation ? w.confirmCopy : w.confirmDo}
            </Quiet>
            <Info label={w.confirmWhyLabel}>{w.confirmWhy}</Info>
          </div>
        ) : (
          <p className={p.line}>{w.confirmWallet}</p>
        )}
      </>
    );
  } else if (checks) {
    // The recipient's own invoice, opened by the payer's confirmation: one answer, and «Try again» where a try may change it.
    if (marked === 'idle' || marked === 'checking')
      action = (
        <p className={p.line} role="status" aria-busy="true" data-pay-mark="checking">
          {w.markChecking}
        </p>
      );
    else if (settledBy)
      action = (
        <p className={p.tx} role="status" data-pay-mark={settledBy.state}>
          {settledBy.state === 'paid' ? w.markPaid : w.markAlready}{' '}
          {settledBy.paid ? (
            <a href={explorerUrl('tx', settledBy.paid.signature)} target="_blank" rel="noreferrer">
              {w.tx}
            </a>
          ) : null}
        </p>
      );
    else if (marked.state === 'nokeys')
      action = (
        <>
          <p className={p.line} data-pay-mark="nokeys">
            {w.noKeys}
          </p>
          {phase === 'locked' ? (
            <Quiet full disabled={opening} aria-busy={opening || undefined} onClick={() => void usePrivate.getState().unlock()}>
              {opening ? w.opening : w.openDo}
            </Quiet>
          ) : null}
        </>
      );
    else if (marked.state === 'refused') {
      const retry = TRY_AGAIN.has(marked.why);
      const line = marked.why === 'noPayment' ? w.markNoPayment : marked.why === 'unread' ? w.markUnread : marked.why === 'unchecked' ? w.markNoCheck : w.markRefused;
      action = (
        <>
          <p className={marked.why === 'noPayment' ? p.line : p.fail} role={marked.why === 'noPayment' ? 'status' : 'alert'} data-pay-mark={marked.why}>
            {line}
          </p>
          {retry ? (
            <Quiet full onClick={() => setAgain((n) => n + 1)}>
              {w.again}
            </Quiet>
          ) : null}
        </>
      );
    }
  } else if (view === 'expired') action = <p className={p.fail}>{w.expired}</p>;
  else if (view === 'own') action = <p className={p.line}>{w.own}</p>;
  else if (view === 'connect')
    action =
      phone && wallets === 0 ? (
        // A phone's browser with no wallet: the person copies the link and opens it in their wallet's browser — a
        // link that opens the wallet would carry the invoice to another site.
        <>
          <p className={p.line}>{w.noWalletPhone}</p>
          <Action onClick={async () => setCopied(await copyHere())}>{copied ? w.copied : w.copyLink}</Action>
        </>
      ) : (
        <>
          <p className={p.line}>{markText ? w.markConnect : w.connectLine}</p>
          <Action onClick={connectWallet}>{w.connect}</Action>
        </>
      );
  // A confirmation opened by someone who is not the recipient: it is not theirs to check, and nothing is offered to pay twice.
  else if (view === 'pay' && markText) action = <p className={p.line}>{w.markOther}</p>;
  else if (view === 'pay')
    action = (
      <>
        {phase === 'locked' && !busy ? (
          // The payer has a private balance, not opened in this tab: one signature opens it and the private way.
          <>
            <p className={p.line}>{w.openToPay}</p>
            <Quiet full disabled={opening} aria-busy={opening || undefined} onClick={() => void usePrivate.getState().unlock()}>
              {opening ? w.opening : w.openDo}
            </Quiet>
          </>
        ) : null}
        {way === 'wait' ? null : <SeenLine action={WAY_SEEN[way]} w={pw} />}
        <p className={p.line} data-pay-way={way}>
          {way === 'wait' ? w.readingYours : way === 'private' ? w.fromPrivate : w.fromWallet}
        </p>
        {failure ? (
          <p className={p.fail} role="alert" data-pay-failure={failure}>
            {w[failure]}
          </p>
        ) : null}
        <Action busy={busy} disabled={busy || way === 'wait'} onClick={() => void pay()}>
          {busy ? w.paying : w.pay}
        </Action>
      </>
    );

  return (
    <Page data-screen="private-pay">
      <PageHead title={w.payTitle} mark={PRIVATE_TEST ? <Chip>{w.net}</Chip> : undefined} />
      <ActionBody
        sideLabel={w.details}
        side={
          invoice ? (
            <Panel gap={12} edge label={w.details}>
              <Kick>{w.details}</Kick>
              <dl className={p.facts}>
                <div className={p.fact}>
                  <dt>{w.recipient}</dt>
                  <dd translate="no">{invoice.to}</dd>
                </div>
                <div className={p.fact}>
                  <dt>{w.validUntil}</dt>
                  <dd>{dateText(invoice.expiresAt, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }, lang)}</dd>
                </div>
              </dl>
            </Panel>
          ) : undefined
        }
      >
        <Panel tone="hi" pad="l" gap={16} edge label={w.payTitle} className={m.form}>
          <div className={p.head}>
            <span className={p.badge}>
              <Glyph name="lock" />
            </span>
            <span className={p.words}>
              {read === 'ready' && invoice && sum ? (
                <>
                  <Kick>
                    {w.from} · <span translate="no">{shortAddress(invoice.to)}</span>
                  </Kick>
                  <Figure value={sum.value} unit={sum.unit} size="xl" />
                  {invoice.items?.length ? <ItemLines items={invoice.items} decimals={(coinOf(invoice.mint) ?? PRIVATE_INVOICE_COINS[0]).decimals} unit={sum.unit} /> : null}
                  {invoice.forWhat ? <p className={p.forWhat}>{invoice.forWhat}</p> : null}
                  {view === 'paidHere' || (checks && settledBy) ? (
                    <span className={p.left}>
                      <Chip tone="ok">{w.paid}</Chip>
                    </span>
                  ) : left ? (
                    <span className={p.left}>
                      <Chip>{left}</Chip>
                    </span>
                  ) : null}
                </>
              ) : null}
              {read === 'broken' ? <p className={p.fail}>{w.broken}</p> : null}
            </span>
          </div>
          {/* Nothing to press (a link that does not read): no room held for an action. */}
          {action ? <div className={m.grow} /> : null}
          {action}
        </Panel>
      </ActionBody>
    </Page>
  );
}
