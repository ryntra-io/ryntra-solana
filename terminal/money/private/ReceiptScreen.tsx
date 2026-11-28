'use client';

import { useEffect, useState } from 'react';
import { dateText, digits, useWords } from '@/city/lib/i18n/dict';
import { useLang } from '@/city/lib/i18n/lang';
import { shortAddress } from '@/lib/privacy/invoices/model';
import { PRIVATE_NET, explorerUrl } from '@/lib/privacy/network';
import { checkReceipt, type ReceiptLink } from '@/lib/privacy/report/receipt';
import { withoutFragment } from '@/lib/solana/open-in-wallet';
import { Glyph } from '@/terminal/portfolio/glyphs';
import { ActionBody, Chip, Figure, Info, Kick, Page, PageHead, Panel } from '@/terminal/ui';
import { RECEIPT_WORDS } from './receipt-words';
import m from '../money.module.css';
import p from './private-invoices.module.css';

type VaEvent = { url: string } & Record<string, unknown>;
type Va = ((...args: unknown[]) => void) & { q?: unknown[] };

/*
 * The receipt rides in the `#fragment`. Before any analytics event of this page can be sent, every event's address loses
 * its fragment — the same queue the claim and pay pages set (`window.va`, Vercel Analytics' `beforeSend`).
 */
if (typeof window !== 'undefined') {
  const holder = window as unknown as { va?: Va; vaq?: unknown[] };
  holder.va ??= ((...args: unknown[]) => void (holder.vaq ??= []).push(args)) as Va;
  holder.va('beforeSend', (event: VaEvent) => ({ ...event, url: withoutFragment(event.url) }));
}

type Read = Readonly<{ state: 'reading' }> | Readonly<{ state: 'broken' }> | Readonly<{ state: 'ready'; receipt: ReceiptLink; signed: boolean }>;

/**
 * One payment's receipt (`/private/receipt#r=…`): the sum and whom it was paid to, what for, when, and the
 * transaction. The link carries only this payment; the page reads nothing from anywhere — no route, no ring, no wallet.
 * «Signed by the payer» stands only when the record's own wallet signed the link (checked here, `checkReceipt`); a
 * link anyone wrote opens nothing. The signature says who states the payment — the sum on chain stays hidden. What it proves and what not — behind «i».
 */
export function ReceiptScreen() {
  const w = useWords(RECEIPT_WORDS);
  const lang = useLang();
  const [read, setRead] = useState<Read>({ state: 'reading' });

  useEffect(() => {
    let mine = 0;
    const take = () => {
      const turn = (mine += 1);
      void checkReceipt(window.location.hash).then((check) => {
        if (turn !== mine) return;
        setRead(check.state === 'broken' ? { state: 'broken' } : { state: 'ready', receipt: check.receipt, signed: check.state === 'signed' });
      });
    };
    take();
    window.addEventListener('hashchange', take);
    return () => {
      mine += 1;
      window.removeEventListener('hashchange', take);
    };
  }, []);

  const receipt = read.state === 'ready' ? read.receipt : null;
  const when = receipt ? dateText(receipt.at, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }, lang) : '';
  const test = receipt ? receipt.net === 'devnet' : PRIVATE_NET === 'devnet';

  return (
    <Page data-screen="private-receipt">
      <PageHead title={w.title} mark={test ? <Chip>{w.net}</Chip> : undefined} />
      <ActionBody
        sideLabel={w.details}
        side={
          receipt ? (
            <Panel gap={12} edge label={w.details}>
              <Kick>{w.details}</Kick>
              <dl className={p.facts}>
                <div className={p.fact}>
                  <dt>{w.to}</dt>
                  <dd translate="no">{receipt.to}</dd>
                </div>
                {receipt.from ? (
                  <div className={p.fact}>
                    <dt>{w.from}</dt>
                    <dd translate="no">{receipt.from}</dd>
                  </div>
                ) : null}
                <div className={p.fact}>
                  <dt>{w.tx}</dt>
                  <dd translate="no">
                    <a className={p.txLink} href={explorerUrl('tx', receipt.tx, receipt.net)} target="_blank" rel="noreferrer">
                      {w.openTx}
                    </a>
                  </dd>
                </div>
              </dl>
            </Panel>
          ) : undefined
        }
      >
        <Panel tone="hi" pad="l" gap={16} edge label={w.title} className={m.form}>
          <div className={p.head}>
            <span className={p.badge}>
              <Glyph name="lock" />
            </span>
            <span className={p.words}>
              {receipt ? (
                <>
                  <Kick>
                    {w.to} · <span translate="no">{receipt.name ?? shortAddress(receipt.to)}</span>
                  </Kick>
                  <Figure value={digits(receipt.amount, lang)} unit={receipt.coin} size="xl" />
                  {receipt.note ? <p className={p.forWhat}>{receipt.note}</p> : null}
                  {read.state === 'ready' && read.signed ? (
                    <span className={p.left}>
                      <Chip tone="ok">{w.paid}</Chip>
                    </span>
                  ) : null}
                </>
              ) : null}
              {read.state === 'broken' ? <p className={p.fail}>{w.broken}</p> : null}
            </span>
          </div>
          <div className={m.grow} />
          {receipt ? (
            <div className={p.row}>
              <span className={p.line}>{when}</span>
              <span className={p.grow} />
              <Info label={w.how}>
                <span className={p.how}>
                  <span>{w.how1}</span>
                  <span>{w.how2}</span>
                  <span>{w.how3}</span>
                </span>
              </Info>
            </div>
          ) : null}
        </Panel>
      </ActionBody>
    </Page>
  );
}
