import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { compareCanonicalStrings } from "./canonical.ts";

/**
 * Guard prototype persistence port.
 *
 * The kernel does not care where its objects live, but it must never be able to
 * pretend they survive when they do not. Every adapter therefore declares its
 * own durability, and the runtime refuses state-changing calls when the declared
 * durability is weaker than the deployment requires. That refusal is the point
 * of this file: an ephemeral store is legitimate for a local demo and is a
 * correctness bug in a multi-instance deployment, and only the adapter itself
 * can honestly say which one it is.
 *
 * The port is asynchronous because a store that is safe for concurrent writers
 * lives across a network, and a synchronous `Map`-shaped surface can never
 * reach one. That was not a style choice — the previous surface made a
 * multi-writer adapter unrepresentable, which is why a multi-instance
 * deployment had to refuse every state change outright.
 */
export type GuardStoreDurability =
  /** Per-process memory. Lost on cold start; never shared between instances. */
  | "EPHEMERAL_SINGLE_INSTANCE"
  /** Survives cold start on one writer. Not safe for concurrent instances. */
  | "DURABLE_SINGLE_WRITER"
  /** Survives cold start and concurrent writers. */
  | "DURABLE_MULTI_WRITER";

export const GUARD_COLLECTIONS = [
  "intents",
  "evaluations",
  "authorizations",
  "executions",
  "receipts",
  "idempotency",
  "transactionIndex",
  /* Treasury payout collections. Appended rather than folded into the existing
     names: a payout is a business facade over one `SEND` intent, and mixing the
     two in one collection would make a tenant scan over intents return records
     that are not intents. */
  "payouts",
  "payoutBeneficiaries",
  "payoutPolicies",
  "payoutApprovals",
  "payoutReservations",
  "payoutReceipts",
  /* Payout markers must never share the legacy Guard idempotency namespace:
     legacy keys are delimiter-concatenated and cannot be made collision-free by
     changing only the payout key encoding. */
  "payoutIdempotency",
  /* Agent Control lifecycle collections. Appended for the same reason the
     payout ones were: an agent intent is not a Guard SEND intent, and folding
     them together would make a scan over one return records of the other. The
     audit collection is written only through insertIfAbsent, which is what
     makes append-only a property of the store rather than of the caller. */
  "agentIntents",
  "agentArtifacts",
  "agentAuthorizations",
  "agentObservations",
  "agentReconciliations",
  "agentPolicies",
  "agentIdempotency",
  "agentAudit",
  /* Release D external-adoption collections. Appended for the third time on
     the same reasoning: an API key is not an agent intent, and a quota window
     is not either. They add no DDL — the Postgres adapter is one table keyed
     by (collection, key), so a new collection name is a new value in a column
     that already exists rather than a migration. */
  "agentTenants",
  "agentApiKeys",
  "agentQuotas",
  "agentOauthClients",
  "agentOauthGrants",
  "agentOauthTokens",
  "agentMcpReceipts",
  /* Solana owner-canary policy state. These are values in the existing generic
     Guard collection table, not new database tables: the ledger needs atomic
     multi-writer CAS and the intent claim must survive a warm-instance change
     before any mainnet submit path can open. */
  "solanaCanaryLedger",
  "solanaCanaryIntents",
  /* General Send submit-once state, keyed by network and transaction
     signature. Separate from the canary intents above because it is not about
     a budget: it records only that these exact bytes crossed the broadcast
     boundary, which is what makes "submitted once" true across instances and
     cold starts. Same generic table, one more value in an existing column. */
  "solanaSendAttempts",
  /* One durable owner-wide lock for the single M2 canary. It stores the
     issuer-bound Review/recovery artifact in the same generic CAS table, so a
     new browser tab cannot create a second requestId while one attempt exists. */
  "solanaSwapOwnerLocks",
  /* The CCTP duplicate-burn boundary, keyed by the burn *intent* rather than by
     a signature. `solanaSendAttempts` above proves that exact bytes were
     broadcast once and is blind to a second, freshly built burn of the same
     intent — new blockhash, new ephemeral account, new signature, same money
     leaving twice. A cross-chain burn cannot be undone from this side, so the
     thing that must be unique is the intent, not the bytes. */
  "solanaCctpBurns",
  /* The wallet's own history. Every collection above is a *boundary* — it
     answers "may this happen again", and each is keyed by whatever makes that
     question decidable: the exact bytes for Send, the owner slot for Swap, the
     burn intent for Bridge. None of them can answer the different question a
     person asks, which is "what did I do", because none of them leads with the
     wallet and `valuesWithPrefix` is the only scan this port has.

     So this one is additive and leads with the wallet:
     `solana:<network>:<wallet>:<action>`. It is an index, never a boundary —
     nothing compare-and-sets on it to decide whether money may move, and the
     three collections above keep deciding that exactly as they did. */
  "solanaWalletActions",
  /* Cross-chain swap orders through Mayan (Unified
     Swap V1). Keyed by the order *intent*, like `solanaCctpBurns`, and for the
     same reason: a swap that leaves one chain cannot be undone from this side,
     so the thing that must be unique is the intent, not the bytes. Same
     generic table, one more value in an existing column. */
  "solanaCrossSwapOrders",
  /* The controlled-operation ledger of the cross-swap lane. Exactly one row
     ever, holding whether the single permitted canary has been planned,
     attempted or resolved. It is separate from the order collection on
     purpose: an order record is per-intent and a rebuilt plan is a new intent,
     so an order can never answer "has this lane already had its one submit".
     That question needs a row that outlives every intent. */
  "solanaCrossSwapCanary",
  /* Public payment requests. Three records on purpose, because these are three
     kinds of data that must not be one row: the public request a payer page
     shows (`paymentRequests`, keyed by the opaque public id), the private
     creator association that lists a wallet's own requests behind proof of
     ownership (`paymentRequestOwners`, keyed wallet-first like the action
     ledger), and the settlement observation that alone may turn a request into
     `Paid` (`paymentRequestSettlements`). The reference index makes one Solana
     Pay reference key answer to one request, and `paymentIntents` remembers
     the exact unsigned bytes a payer was handed so the submit boundary can
     refuse anything else. Same generic table. */
  "paymentRequests",
  "paymentRequestOwners",
  "paymentRequestSettlements",
  "paymentRequestReferences",
  "paymentIntents",
  /* A payment request's one payment on its way — the payer's signature armed before the bytes leave, compare-and-set,
     so a retry after a lost answer is never a second payment (`lib/pay/attempt.ts`). No DDL. */
  "paymentAttempts",
  /* FIX-PAY-1: how far the reference of a payment request has been read — the last signature judged and the credits
     found up to it — so empty transactions carrying a public reference cost each read nothing twice and cannot hold a
     request in «checking» (`lib/pay/observe.ts`). No DDL. */
  "paymentReferenceReads",
  /* Rewards. Four records, and the split is the same one the payment request
     made: what a person is owed, who they are in the referral graph, which
     code answers to them, and the one claim that may be in flight.

     `rewardEntries` leads with the wallet like `solanaWalletActions`, because
     the question is "what am I owed" and `valuesWithPrefix` is the only scan
     this port has. Unlike that one it *is* a boundary: the key carries the
     provider and the operation reference, and `insertIfAbsent` on it is what
     makes a reload, a webhook retry or a second status read the same income
     rather than new income.

     `rewardCodes` is keyed by the opaque code rather than by the wallet, which
     is the whole reason it is a second collection: a link resolves code to
     owner, and a scan by wallet cannot answer that.

     `rewardClaims` holds at most one row per wallet and is compare-and-set on
     purpose. It is the durable answer to two tabs claiming at once, in the
     same shape `solanaSwapOwnerLocks` uses for two tabs swapping at once. */
  "rewardEntries",
  /* Frozen recipients and retriable valuation for one confirmed provider fee. */
  "rewardAccruals",
  /* Retryable bookkeeping only. These jobs cannot authorize a payout. */
  "benefitJobs",
  "rewardAccounts",
  "rewardCodes",
  "rewardClaims",
  /* The shared payout pot, and the only collection here that is about more
     than one person at a time. `rewardClaims` stops one wallet claiming
     twice; it cannot stop two wallets being promised the same dollar,
     because it is keyed by wallet and knows about no other. This is one row
     holding every open hold, and `compareAndSet` on it is what serializes
     claims from different people against one treasury balance. */
  "rewardReserve",
  /* Who invited whom, one row per edge, keyed referrer-first so a scan by
     prefix answers "how many chose me".

     It exists because a counter alone cannot be trusted. The first version
     incremented a number on the referrer at bind time, which is correct and
     unrecoverable: every attribution written before that code existed — the
     silent ones the old read-path made — counted nothing, and there was no
     way to find them again, because nothing indexed the graph by referrer.

     An edge inserted with `insertIfAbsent` is idempotent by construction, so
     it can be written on bind *and* re-asserted on every read: a binding the
     counter missed repairs itself the first time either party opens Rewards,
     and one it already has stays exactly as it is. */
  "rewardReferralEdges",
  /* Ranks (the Growth line, rules 2.0.0). `rewardRules` holds the moment each
     rules version came into force, written once with `insertIfAbsent`;
     `rankEvents` are points earned without a fee — a launch that reached a
     DEX — keyed `wallet:kind:ref`, append-only. Values in the same column; no
     DDL. */
  "rewardRules",
  "rankEvents",
  /* Rules 2.1.0 (the Growth line). `rewardWelcome` is one row per
     wallet — its first trade, and whether it holds «First $10 back» and its
     check; `rewardWelcomeMonths` holds each month's places. `rewardBudget` is
     the growth budget's month (limit, spent) and `rewardBudgetEntries` its
     lines, written together. Values in the same column; no DDL. */
  "rewardWelcome",
  "rewardWelcomeMonths",
  /* Ryntra Partners R3 (the Growth line): one row per pair `inviter:trader` — the check of a friend's trade before
     its share pays or its points count (`lib/growth/referral-guard.ts`). Hashless: the evidence stays in
     `growthSignals`. Values in the same column; no DDL. */
  "rewardReferralPairs",
  "rewardBudget",
  "rewardBudgetEntries",
  /* Leaderboards and seasons (the Growth line). `growthBoards` caches each
     week's computed figures and each season's counts so a board is not
     recomputed from every ledger on every read; `growthSeasons` holds when the
     first season began, written once; `growthPrefs` is one row per wallet
     that chose to be hidden from the boards. No money, no DDL. */
  "growthBoards",
  "growthSeasons",
  "growthPrefs",
  /* Trade cards (the Growth line): one row per card a wallet made of its own
     trade — the figures, rank and code frozen at that moment — written once
     with `insertIfAbsent`, read by the card's public page and picture. No
     money, no DDL. */
  "growthCards",
  /* The pool-share journal (the Growth line): Ryntra's received part of each
     launch pool's claims on each launch network, and beside it the stream-1
     rewards on the same pool's trades — keyed `<network>:<pool>:claim:<tx>:<index>`
     (a claim split over pools: `<network>:pooled:claim:…`) and
     `solana:<pool>:stream1:<signature>`, written once with `insertIfAbsent`,
     never changed. No money moves, no DDL. */
  "growthPoolShares",
  /* Creator partners (the Growth line). `growthPoolPartners` binds a launch
     pool to the partner who brought its creator — `pool:<network>:<pool>`,
     with the creator's own index `creator:<network>:<creator>:<pool>` — both
     written at once when the launch is signed and never changed;
     `growthWalletLinks` is one partner's Solana and EVM wallet linked by
     signatures from both, `solana:<address>` and `evm:<address>` written
     together under compare-and-set — a newer link both wallets signed
     replaces the older halves — with every link kept under both wallets as
     `history:<solana>:<linkedAt>:<evm>` and
     `historyEvm:<evm>:<linkedAt>:<solana>`. No money moves, no DDL. */
  "growthPoolPartners",
  "growthWalletLinks",
  /* The Ryntra Network's shadow ledger (the Growth line): what each creator
     partner earned from the pools of the creators they brought — never paid
     from here. `growthPartnerEntries` holds one entry per change of one
     claim's line, `<partner>:<network>:<pool>:<tx>:<index>:<seq>`, written
     only with `insertIfAbsent` (a decrease is a negative entry, nothing is
     rewritten); `growthPartnerChecks` holds the self-referral reasons a run
     found after the launch, `pool:<network>:<pool>:<reason>`, never removed;
     `growthFoundingPartners` is the one record of the Founding seats, `seats`,
     under compare-and-set. No money moves, no DDL. */
  "growthPartnerEntries",
  "growthPartnerChecks",
  "growthFoundingPartners",
  /* Protection of the Ryntra Network and of fixed rewards (the Growth line).
     `growthReviewEvents` is the review queue's append-only log,
     `<subject>:<seq>` — openings, signals, appeals, freezes and decisions with
     their reasons; `growthSignals` keeps each signal's evidence as keyed
     hashes with an expiry; `growthFunding` caches the chain's funding facts by
     hash, with an expiry; `growthDevices` keeps hashed device and IP /24
     sightings of proven wallets, with an expiry; `growthFundingHubs` are the
     sources the reviewer marked as exchanges or bridges; `growthActivations`
     holds when each launch's creator became activated, written once. No money
     moves, no DDL. */
  "growthReviewEvents",
  "growthSignals",
  "growthFunding",
  "growthDevices",
  "growthFundingHubs",
  "growthActivations",
  /* Partner payouts (the Growth line). `growthPartnerPayouts` holds one claim
     slot per partner and network, compare-and-set like `rewardClaims`, the
     canary's slot and the gate its paid receipt opens; `growthPartnerReceipts`
     is append-only — one receipt per paid payout, each line with its pool,
     rules version, claim transaction and amount. No DDL. */
  "growthPartnerPayouts",
  "growthPartnerReceipts",
  /* How many times a personal link was opened (the Growth line): one number
     per code per day, nothing about whoever opened it — the first step of a
     creator partner's funnel. No DDL. */
  "growthLinkOpens",
  /* The growth panel (the Growth line, Ріст 7): visits by source and day (a
     number, nothing about whoever visited), the post codes the panel issued,
     and the one source each wallet came from — written once, never a
     boundary. No DDL. */
  "growthVisits",
  "growthPostCodes",
  "growthTouchWallets",
  /* Liquidity badges (the Growth line): one row per proven wallet — the days
     Ryntra read one of its pool positions in range, the badges they earned
     and whether the wallet chose to show them on the boards. No money, no
     DDL. */
  "growthLiquidity",
  /* Admin business analytics. Two records, neither a boundary: nothing
     compare-and-sets on them to decide whether money may move.

     `walletPresence` leads with the wallet, one row per address, and answers
     the two questions the action ledger cannot — *did a wallet open the
     cabinet* and *did it prove it was its owner's* — because both happen
     before any money moves and the ledger only begins when money does.

     `adminInternalWallets` is the owner's own list of test wallets, kept
     server-side so the business figures can exclude them without a client
     ever carrying the list. Same generic table, two more values in a column
     that already exists. */
  "walletPresence",
  "adminInternalWallets",
  /* Spot watchlist, one row per proven wallet. A value in the same column, for
     the same reason as the two above. */
  "spotWatchlists",
  /* Ryntra Points. One append-only ledger keyed `wallet:day:reason:ref` and
     written only through `insertIfAbsent`, beside `rewardEntries` and for the
     same reason: a settlement read twice writes the same key. Not a boundary —
     nothing compare-and-sets on it to decide whether money may move. A value
     in the same column; no DDL. */
  "pointsEntries",
  /* Transaction fences and operation/qualification identities for Points.
     Values in the existing Guard table; no new database schema. */
  "pointsAccruals",
  /* Where every wallet stands on Points — one small record (`lib/points/standings.ts`) so the Rewards read never
     scans `pointsEntries`. A value in the same column; no DDL. */
  "pointsStandings",
  /* Feedback context: who wrote a thread, in the terms the inbox table does
     not hold — topic, wallet, contact, page — keyed by the thread id. A value
     in the same column; no DDL. */
  "feedbackContext",
  /* Telegram as a notification channel: one row per account — the chat the bot
     may write to — compare-and-set so a second Start from another chat
     replaces the first rather than racing it. Not a way in; nothing signs in
     through it. No DDL. */
  "notificationChannels",
  /* Trading plans: one row per plan, keyed `solana:mainnet:<wallet>:<planId>`
     so a wallet's plans are one prefix scan and never another wallet's;
     compare-and-set on the plan's own version number, so an edit made from the
     phone and one from the web cannot both become "version 3" — the loser
     re-reads and decides again. A value in the same column; no DDL. */
  "tradingPlans",
  /* The evidence layer: the per-provider credit ledger — one versioned record
     per (provider, day) and one per provider for the whole packet, advanced by
     compare-and-set so two instances reserving the same credit produce one
     reservation, never two — and the snapshot cache keyed
     `<provider>:<network>:<mint>:<window>`, a copy that lives no longer than
     the provider's documented cache and is shared between instances so the
     second reader of an asset costs nothing. Values in the same column; no
     DDL. */
  "evidenceLedger",
  "evidenceSnapshots",
  /* The recipient check: the address cache keyed
     `<provider>:<network>:address:<address>` — what the security provider said
     about one plain address, held an hour and shared between instances so ten
     people sending to one deposit address cost one read. A value in the same
     column; no DDL. */
  "evidenceAddresses",
  /* Predictions: the provider session behind a wallet's paper account — one
     versioned record per proven wallet, the tokens encrypted at rest
     (`lib/predictions/vault.ts`), compare-and-set so a refresh from two
     instances keeps one pair; the person's watchlist of events, one row per
     wallet; the paper orders as Ryntra records them (quote → Review →
     submitted → the provider's terminal state), keyed `<wallet>:<quoteId>` and
     reconciled against the provider's own ledger on every read; and the
     Prediction Plans, keyed `<wallet>:<planId>` like the trading plans and
     versioned the same way. Values in the same column; no DDL. */
  "predictionLinks",
  "predictionWatchlists",
  "predictionOrders",
  "predictionPlans",
  /* Predictions, live money: each signed webhook delivery the aggregator sent, keyed by its message id and claimed
     with insertIfAbsent so a retried delivery takes no second effect; and Ryntra's fee ledger — the venue orders
     (`order:<id>`), the trades they make up (`trade:<key>`) with the fee, the aggregator's share and the inviter, the
     quotes placed (`quote:<id>`) and the order list's read position (`cursor:orders`), version-checked. Values in the
     same column; no DDL. */
  "predictionWebhookEvents",
  "predictionFeeLedger",
  /* Monitoring: one condition engine for plans, evidence and paper
     predictions — monitors keyed by wallet, the inbox, durable trigger
     identities (insertIfAbsent so a retry is not a second alert), the outbox,
     push devices and quiet-hour preferences. Values in the same column; no
     DDL. */
  "monitoringMonitors",
  "monitoringInbox",
  "monitoringTriggers",
  "monitoringOutbox",
  "monitoringDevices",
  "monitoringPreferences",
  /* The IPO and conversion watch: one row per wallet and watched token, keyed
     `solana:mainnet:<wallet>:<mint>` — when the wallet's balance of the token
     was last read from the chain, what it was, and which reminders of the
     issuer's deadline were sent (each stage once; the note itself is claimed
     in `monitoringTriggers`); and one row per UTC day of the daily read of the
     issuer's product pages against the registry of events, for a person to
     verify what drifted. Values in the same column; no DDL. */
  "monitoringIssuerWatch",
  "issuerNoticeChecks",
  /* Earn's notes in the city (`city/lib/earn/notes-watch.ts`): one row per wallet that asked under its own
     proof to be told of Earn with Ryntra closed, keyed `solana:mainnet:<wallet>` and versioned — its language, when it
     was last read, the positions out of range and the loans' grades at that read. The notes themselves are the
     monitoring inbox's and outbox's, claimed once in `monitoringTriggers`. A value in the same column; no DDL. */
  "cityEarnNotes",
  /* Ryn, the agent: the durable conversation keyed by the proven wallet —
     structured turns, never a raw chat log as the source of any state; the
     drafts a turn prepared (a plan's rules, a condition, a trade intention),
     keyed by wallet and read back by the builder and the ticket for a bounded
     time; the budget meter — one versioned counter per (wallet, day), per
     (wallet, month), per (deployment, day) and the wallet's in-flight lease,
     advanced by compare-and-set so two instances answering one wallet count
     one call each, never a lost one; and the usage receipts the admin reads
     (model, tokens, latency, outcome — never the words). Values in the same
     column; no DDL. */
  "agentSessions",
  "agentDrafts",
  "agentBudget",
  "agentReceipts",
  /* Ryntra's news: the items collected from the allow-listed feeds, keyed `item:<UTC day>:<id>` and written
     once; a digest per token and one of the market, keyed `digest:<mint|market>`; the followed tokens as terms; the last
     run's report. Nobody's own data — public headlines with their source and time. A value in the same column; no DDL. */
  "assistantNews",
  /* «Ранковий огляд»: a wallet's settings (`settings:<wallet>` — on, the time, the zone, the language), the
     market's summary once per hour slot for everyone (`market:<UTC hour>`), each wallet's brief of a day
     (`brief:<wallet>:<day>`, created by compare-and-set so two passes make one) and the last pass's report. No DDL. */
  "assistantBriefs",
  /* The assistant's credits: one balance per holder (`bal:wallet:<address>` or `bal:account:<uuid>`), advanced by
     compare-and-set; entries that only append (`entry:<holder>:<seq>`), idempotency records (`idem:<holder>:<key>`) and
     one-time claims (`claim:welcome:…`), each written in the same atomic write as the balance. No DDL. */
  "assistantCredits",
  /* «Стежити за токеном»: a wallet's watches (`watch:solana:mainnet:<wallet>:<id>`, versioned), each watched
     token's latest read and short history shared by everyone who watches it (`market:<mint>`), the hour's count of
     deliveries per wallet (`rate:…`) and the last pass's report. No DDL. */
  "assistantWatches",
  /* «Знайомство»: the person's five answers or that they skipped them, keyed
     `profile:solana:mainnet:<wallet>`, versioned (lib/assistant/profile/store.ts). No DDL. */
  "assistantProfiles",
  /* «План угоди й критик»: a wallet's trade plans with every version and its critic
     (`plan:solana:mainnet:<wallet>:<id>`, versioned by compare-and-set; lib/assistant/plans/store.ts). No DDL. */
  "assistantPlans",
  /* The assistant in Telegram: one row per chat (`chat:<telegramId>`, versioned) — the account the chat is bound
     to, the wallet it reads for, the conversation, what waits for a button and the chat's minute; the deployment's day
     of voice (`voice:day:<YYYY-MM-DD>`). No DDL (lib/assistant/telegram/link.ts). */
  "assistantTelegram",
  /* «Голос у вебі»: the last recordings a credits holder had heard on the server (`voice:<holder>`, versioned) —
     the words, the seconds and what they cost — so a recording sent again is answered with its words, never charged
     twice. No DDL (lib/assistant/voice/web.ts). */
  "assistantVoice",
  /* «Автоінвест»: one row per rule, keyed `solana:mainnet:<wallet>:<ruleId>`
     so a wallet's rules are one prefix scan and never another wallet's;
     compare-and-set on the row's own revision, so the tick writing a reminder
     and the person pausing the rule from the phone cannot both win. A rule
     schedules a reminder and nothing more — it is never a boundary money moves
     through; the purchase is the wallet's signature on the swap path, and
     History is where it is read from. A value in the same column; no DDL. */
  "autoinvestRules",
  /* «Бюджет місяця»: one row per wallet, keyed `solana:mainnet:<wallet>` — the
     person's own ceiling for every rule's purchases in a month and the clock
     the month is counted on. Only the person writes it; the spend is never
     stored, History says it at every read. A value in the same column; no
     DDL. */
  "autoinvestBudgets",
  /* «З кожної оплати»: one row per wallet, keyed `solana:mainnet:<wallet>` —
     the watch over the wallet's USDC account: the cursor and the balance the
     next read continues from, the payments and incoming transfers numbered
     once, and the accounts the person named as their own. The tick writes it;
     the person writes only the own accounts. It moves nothing. A value in the
     same column; no DDL. */
  "autoinvestPaymentWatch",
  /* «Ryntra попередить» on a position: one row per wallet and token, keyed
     `solana:mainnet:<wallet>:<mint>` — the preset the person chose and the
     loss limit and target the server counted from the price then; Нагляд warns
     at them, the sale stays the person's signature. Closed, never deleted,
     when a complete read finds the token sold. It moves and holds nothing. A
     value in the same column; no DDL. */
  "positionWatches",
  /* Ryntra Launch: a token's picture and its metadata, each keyed by the
     sha256 of its own bytes — the address a mint names for ever cannot be
     made to serve anything else. Written once, never changed. A value in the
     same column; no DDL. */
  "launchImages",
  "launchMetadata",
  /* What Ryntra took down — a picture, a metadata record or a token — keyed `image:<sha256>`,
     `metadata:<sha256>`, `mint:<mint>`: who, when and why. The addresses keep naming the same bytes; Ryntra stops
     serving them. A value in the same column; no DDL. */
  "launchTakedowns",
  /* Ryntra Launch: the IPFS copy of a picture or metadata pinned by the operator's provider, keyed by the same
     sha256 — its address (the raw CID of the same bytes), the provider's host and when; and a market's survival at 7,
     30 and 90 days once decided, keyed `<cluster>:<token>:<days>` — a week of the chain that is over never changes.
     Written once each. A value in the same column; no DDL. */
  "launchIpfs",
  "launchSurvival",
  /* Ryntra Launch: a launch built and waiting for the creator's signature,
     keyed by its id — the hash of the exact message the server will co-sign,
     nothing else; it lives minutes. And a launch the chain confirmed, keyed
     `solana:<cluster>:<mint>` and, for the creator's own list and limit,
     `solana:<cluster>:<creator>:<mint>`. A value in the same column; no DDL. */
  "launchBuilds",
  "launches",
  "launchesByCreator",
  /* Ryntra Launch, «Розширений»: a launch's own config built and waiting for the creator's signature, keyed
     `<cluster>:<build id>` — the hash of the exact message the config's key signs after the creator; it lives minutes.
     And each config made, keyed `<cluster>:<config>` — the creator's, its numbers, PENDING until the network has it,
     USED once a launch on it was sent. A value in the same column; no DDL. */
  "launchAdvancedBuilds",
  "launchAdvancedConfigs",
  /* Ryntra Launch, Launch Boost: a creator's campaign for buyers, keyed `<cluster>:<token>` — its rules, the
     Met Lock escrow holding its budget, its payout's plan and signatures; the builds waiting for the creator's signature,
     keyed `<cluster>:<build id>`; and each build that was sent, under the same key, so a build is sent once. A value in
     the same column; no DDL. */
  "launchBoosts",
  "launchBoostBuilds",
  "launchBoostSends",
  /* Ryntra Launch, a distribution campaign (DROP-2): a vesting or airdrop campaign, keyed `<cluster>:<campaign id>` —
     its draft, the published list and root, the Met Lock root escrow holding exactly what the list adds up to, every
     claim a recipient made and every row its owner cancelled; the builds waiting for a signature, keyed
     `<cluster>:<build id>`; and each build that was sent, under the same key, so a build is sent once. A value in the
     same column; no DDL. */
  "launchDistributions",
  "launchDistributionBuilds",
  "launchDistributionSends",
  /* Ryntra Launch, the creator's split: a token's division of the creator's own share, keyed `<cluster>:<token>`
     — each rule the creator signed, the depth steps placed, each payout round with its rows and root, every signature
     and its state; the builds waiting for the creator's signature, keyed `<cluster>:<build id>`; and each build that was
     sent, under the same key, so a build is sent once. A value in the same column; no DDL. */
  "launchCreatorSplits",
  "launchCreatorSplitBuilds",
  "launchCreatorSplitSends",
  /* … and who bought what of the token, from its whole history read step by step: each wallet's bought less sold, the
     wallets the creator paid a buy for, and where the read of the curve and the pool stands. A value in the same
     column; no DDL. */
  "launchCreatorSplitBought",
  /* Ryntra Launch, a mission's crew: the creator's invitations by X handle and each invitee's own answer with
     their wallet, keyed `<cluster>:<crew id>` — fixed once made, bound to its token at liftoff. A value in the same
     column; no DDL. */
  "launchCrews",
  /* Ryntra Launch, early access: a token launched with an Alpha Vault, keyed `<cluster>:<mint>` — its rules, its
     mint, pool and vault, each creation step's signature and state; the builds waiting for a signature, keyed
     `<cluster>:<build id>`; and each build that was sent, under the same key. A value in the same column; no DDL. */
  "launchEarlyAccess",
  "launchEarlyAccessBuilds",
  "launchEarlyAccessSends",
  /* Ryntra Launch, straight into a pool on Meteora DLMM Pro: a coin launched with no curve, keyed
     `<cluster>:<mint>` — its pool, its opening time, the fee its pool settles at, its locked positions, each step's
     signatures and state; the builds waiting for a signature, keyed `<cluster>:<build id>`; and each build that was
     sent, under the same key. A value in the same column; no DDL. */
  "launchDlmmPro",
  "launchDlmmProBuilds",
  "launchDlmmProSends",
  /* «Conviction Pool»: a ladder built for a wallet, keyed `<cluster>:<mint>:<nft>` — only where it lives; its
     facts are read from the chain. The builds waiting for a signature, keyed `<cluster>:<build id>`, and each build
     that was sent, under the same key. A value in the same column; no DDL. */
  "launchConviction",
  "launchConvictionBuilds",
  "launchConvictionSends",
  /* Ryntra Launch: every send of a launch, keyed `solana:<cluster>:<creator>:<build>` — the creator's day and the
     network's hour are counted from it, the sends the chain refused included. */
  "launchAttempts",
  /* Ryntra Launch: a buy or a sale built for a wallet, keyed `<cluster>:<build>` — the unsigned bytes the signed ones
     are compared with; it lives minutes. And each build that was sent, under the same key, so a build is sent once. */
  "launchTradeBuilds",
  "launchTradeSends",
  /* Ryntra Launch: a trade that was sent, keyed `<cluster>:<signature>` — what the wallet reviewed, where its settlement
     stands, and its Outcome Receipt once the chain answered. Kept: it is the receipt History reads. */
  "launchTradeRecords",
  /* Ryntra Launch: a trade's Outcome Receipt, keyed `<cluster>:<signature>` — minted once, the first settlement's; every
     later settlement reads it. */
  "launchTradeReceipts",
  "launchFeeShares",
  "launchClaims",
  "launchClaimBuilds",
  "launchClaimSends",
  /* Ryntra Launch: «Комісія за переказ» — a creator's harvest or withdraw built for their wallet (`<cluster>:<id>`),
     its one send, and each step that landed with its signature (`<cluster>:<token>:<signature>`), the cycle's «withdrawn».
     A value in the same column; no DDL. */
  "launchTransferFeeBuilds",
  "launchTransferFeeSends",
  "launchTransferFeeSteps",
  /* Ryntra Launch: the revenue journal of the partner vault's Squads proposals — each proposal made through
     Ryntra with the claims it carries, and each line run through Ryntra with its transaction — keyed
     `<cluster>:<multisig>:<index, 20 digits>`. The financial panel holds it against the vault's claims on chain. A value
     in the same column; no DDL. */
  "launchPartnerClaims",
  /* Ryntra Launch: a launch's transactions as decoded from the chain, keyed `<cluster>:<token>:<fee wallet>:<signature>` —
     a confirmed transaction's trades never change, so every instance reads them here and asks the node only for what is
     new. Written once each, never changed. A value in the same column; no DDL. */
  "launchTradeIndex",
  /* Ryntra Launch: where each launch's creator notes stand — the holder mark passed, whether a fees note may be
     written for each wallet — keyed `<cluster>:<token>`; and the creators' pass's cursor, keyed `<cluster>`. A value in
     the same column; no DDL. */
  "launchCreatorNotes",
  "launchCreatorNotesCursor",
  /* Ryntra Launch: each pair currency's watch — the mint's profile as first read (or as the operator accepted
     it), the profile now, and whether it changed — keyed `<cluster>:<mint>`. A changed pair pauses new launches on it
     until it reads as before or the operator accepts it. A value in the same column; no DDL. */
  "launchQuoteWatch",
  /* Ryntra Launch: the routes' write windows shared by every instance, keyed `<route>:<address>:<window start>`, a
     version-checked count; an address's older windows are removed as it writes. A value in the same column; no DDL. */
  "launchLimits",
  /* Ryntra Launch's executor: each action it sent and the chain confirmed — a graduation, Ryntra's liquidity placed,
     moved or added to — keyed `solana:<cluster>:<token>:<signature>`, with the facts read from the confirmed
     transaction; and a graduation sent by anyone else, found from the graduated pool's first transaction. Written once
     each, never changed. A value in the same column; no DDL. */
  "launchAutopilot",
  /* Ryntra Launch's executor: Ryntra's liquidity on each graduated token — its pool, its position, its steps, what was
     placed, the prices the executor read — keyed `solana:<cluster>:<token>`, a version-checked record. And the lease an
     instance takes on a token while it acts on it, so two never act at once. A value in the same column; no DDL. */
  "launchFloors",
  "launchAutopilotLeases",
  /* Ryntra Launch's executor: when it last finished a pass on a network, keyed `solana:<cluster>` — what a market's
     health reads to say whether the executor acts there now. Rewritten each pass. A value in the same column; no DDL. */
  "launchAutopilotPasses",
  /* Ryntra Launch's executor, its switch and its own notes: the operator's stop for every market (`solana:<cluster>:*`)
     and for one (`solana:<cluster>:<token>`), a version-checked record each; what the executor keeps per market — its
     first pass, the state it last wrote down, a graduation in flight and its failures — keyed `solana:<cluster>:<token>`,
     version-checked; and the flight log's marks that rest on no transaction of their own — a state, a watch, a stop, a
     resume, a failed graduation — keyed `solana:<cluster>:<token>:<time>:<id>`, written once, never changed. A value in
     the same column; no DDL. */
  "launchExecutorStops",
  "launchExecutorMarkets",
  "launchJournalMarks",
  /* Ryntra Launch, a holder's position in a graduated pool: the entry and the permission as built, kept to compare the
     signed bytes with, keyed `<cluster>:<build id>`, and the mark that a build was sent once; the positions entered through
     Ryntra, keyed `<cluster>:<wallet>:<position>` (PENDING before the send, OPEN once the chain confirms); and each claim
     Ryntra's collector made for a position's owner, keyed `<cluster>:<position>:<signature>`, written once. A value in the
     same column; no DDL. */
  "launchHolderBuilds",
  "launchHolderSends",
  "launchHolderPositions",
  "launchHolderClaims",
  /* Ryntra Launch, a market's budget (1.39.0): the executor's ledger of its claims on a market whose fee claimer it is,
     the risk limits it read last and the steps' top-ups of the day, keyed `solana:<cluster>:<token>` (versioned); and
     Ryntra's revenue on the executor's wallet with the operator's last word about it, keyed `solana:<cluster>`. A value in
     the same column; no DDL. */
  "launchBudgets",
  "launchRevenue",
  /* Ryntra Launch, the holders' collector's own pace (1.41.0): when it reads each position again — an hour under a
     dollar, six after a refused claim — keyed `<cluster>:<position>`. A value in the same column; no DDL. */
  "launchHolderChecks",
  /* Ryntra Launch's executor at scale: each phase's queue — when each market is due next, its failures in a
     row — keyed `solana:<cluster>:<phase>`, rewritten each pass (advisory: a lost write only reorders the next pass);
     the operator's words the passes said and when, keyed `solana:<cluster>`; and the operator's switch of the budget and
     the ladder on people's Micro markets with its flips, keyed `solana:<cluster>`, version-checked. A value in the same
     column; no DDL. */
  "launchEngineQueue",
  "launchEngineAlerts",
  "launchEnginePeople",
  /* Ryntra Launch's signers: one row for every signature the pool payer or the executor made and every
     request it refused — role, address, adapter (env or KMS) and key version, what the message does, its sha256, the
     signature, when — keyed `solana:<cluster>:<role>:<time>:<message hash>:<outcome>`, written once, never changed.
     Public data only. A value in the same column; no DDL. */
  "launchSignatures",
  /* Spot limits on Solana: every Jupiter Trigger and Meteora DLMM limit order Ryntra relayed — the terms, the fee the
     chain wrote, and the signatures of its placing, fills and cancelling — keyed `mainnet:<wallet>:<venue>:<order>`, a
     version-checked record. Its own collection, not a lane of `solanaWalletActions`, whose lane list the public API and the
     phone decode. A value in the same column; no DDL. */
  "solanaLimitOrders",
  /* The treasury on Squads: each build the person's wallet is asked to sign — the unsigned bytes in order, to
     compare the signed ones with — keyed `<network>:<id>`, swept an hour after it expires; and its one send, keyed the
     same. A value in the same column; no DDL. */
  "solanaTreasuryBuilds",
  "solanaTreasurySends",
  /* The spending limits on Subscriptions: each build the person's wallet is asked to sign — its unsigned bytes,
     to compare the signed ones with — keyed `<network>:<id>`, swept an hour after it expires; and its one send, keyed
     the same. A value in the same column; no DDL. */
  "solanaAllowanceBuilds",
  "solanaAllowanceSends",
  /* «Стеження за гаманцями»: the wallets a person follows (`follow:solana:mainnet:<owner>`, versioned), each
     wallet's trades read from the chain and shared by all who follow it (`activity:<wallet>`), a token's creator and
     creation (`birth:<mint>`), the trades each person was told of (`told:…`) and the hour's count of notes sent per
     person (`sent:…`). No DDL. */
  "walletWatch",
  /* The action and budget ledger (`lib/core/actions/`): one head per action (`<actionId>`, versioned), its events
     (`<actionId>:<seq>`, inserted once), the idempotency claims (`<scope>:<key>`, once), the budgets (`<budgetId>`,
     versioned), one reservation per action (`<actionId>`, versioned) and the signature claims (`<cluster>:<signature>`,
     once). A value in the same column; the migration `supabase/prepared/20261025_action_ledger_v1.sql` adds the
     database's own refusal to rewrite the once-written rows and to pass a budget's limit. */
  "actionIntents",
  "actionEvents",
  "actionIdempotency",
  "actionBudgets",
  "actionReservations",
  "actionTransactions",
  /* The agents' procurement hub on Solana (`lib/agent-control/procurement/`): one row per payment identifier,
     keyed `<side>:<paymentId>` where the side is the sale Ryntra made or the purchase one of its agents was authorized
     to make. `insertIfAbsent` on that key is what makes «one payment, at most one execution» true across instances and
     cold starts: a retry of the same authorization finds the row it wrote, and a settlement nobody can confirm stays
     `AWAITING_RECONCILIATION` rather than becoming a second charge. A value in the same column; no DDL. */
  "agentProcurementPayments",
  /* The tasks of the A2A paths (`lib/agent-control/a2a/`): one row per task, keyed `<side>:task:<taskId>`, and one
     marker per request that asked for it, keyed `<side>:request:<requestKey>` — the side being the task Ryntra
     answered or the order Ryntra placed with somebody else's agent. The two keys are claimed in one
     `insertAllIfAbsent`, which is what makes a resent order the order it already is rather than a second one; a
     terminal state arriving from the other party moves a field named for a claim and never the delivery axis. A value
     in the same column; no DDL. */
  "agentExternalTasks",
  /* Ryntra's Solana connector for AI chats (`lib/connector/`): the clients that registered themselves
     (`<clientId>`), the wallet consents issued for one authorization request (`<nonce>`, spent once), the codes
     (`<codeId>`), the tokens (`<tokenId>` and the grant mirror `grant:<grantId>:<tokenId>`), each wallet's quota window
     (`<wallet>`) and one receipt per tool call (`<wallet>:<receiptId>`, inserted once). Beside Agent Control's OAuth
     records rather than inside them: a wallet grant is not a tenant key grant. A value in the same column; no DDL. */
  "connectorClients",
  "connectorConsents",
  "connectorCodes",
  "connectorTokens",
  "connectorQuotas",
  "connectorReceipts",
  /* The agent with a budget (`lib/mandate/`): the agent's book — each mandate it works for, with the
     person's strategy and the agent's trades (`m:<cluster>:<policy>`) and one claim per trading slot (`c:…`), so two
     instances never trade the same slot — and the journal of the agent's signatures, one row per signature or refusal.
     Public data only; a value in the same column; no DDL. */
  "agentMandates",
  "agentSignatures",
  /* The agent's daily report (`city/lib/autopilot/report-watch.ts`): per wallet, whether the person hears it, at
     which hour of her own day and in which language, and the last day it was told (`r:<owner>`, versioned). Public data
     only; a value in the same column; no DDL. */
  "agentReports",
  /* The money autopilot (`lib/pilot/`): per wallet and network, the plan for the whole budget — its parts, its
     care rules, the signatures of the legs that moved money, SOL's marks, what it earned and the agent's last holds
     (`p:<cluster>:<owner>`). Public data only; a value in the same column; no DDL. */
  "moneyPilots",
  /* The partners' weekly payout (`lib/partner-payouts/`): one statement per closed week, keyed
     `<cluster>:<YYYY-MM-DD>` (versioned) — what each partner earned, what the week's one Squads proposal pays and what is
     carried, with the operations it credited, so no operation is credited twice. A value in the same column; the
     prepared migration `supabase/prepared/20261102_partner_payouts_v1.sql` adds the database's refusal to
     rewrite a statement's lines once written. */
  "partnerPayoutWeeks",
  /* The agent looks after a person's Meteora pier (`lib/care/`): one row per care, keyed
     `c:<cluster>:<owner>:<vault index>` — the policies and the vault it lives in, the messages the person was asked to
     sign, what the agent did (`open`, `claim`, `reinvest`, `rebalance`, `exit`) with its signature. Public data only; a
     value in the same column; no DDL. */
  "agentCare",
  /* The grid that runs by itself (`lib/grid-auto/`): one row per grid, keyed `g:<cluster>:<owner>:<vault index>`
     — the policies and the vault it lives in, the messages the person was asked to sign, what the agent did; beside it
     the agent's round (`p:<row key>`: its orders, what waits to be placed, what it sent and has not yet seen land) and
     one claim per round window (`t:<row key>:<window>`), so two instances never act on the same grid at once. Public
     data only; a value in the same column; no DDL. */
  "gridAuto",
  /* The Conviction Pool's ladder the agent puts in by itself (`lib/conviction-auto/`): one row per ladder, keyed
     `l:<cluster>:<owner>:<vault index>` — the policy and the vault it lives in, the messages the person was asked to
     sign, the send the agent has not yet seen answered, what it did; beside it the stop's messages (`s:<row key>`) and
     one claim per round window (`t:<row key>:<window>`). Public data, but for the ladder's NFT key, sealed with the server's
     key (`nftSealed`); a value in the same column; no DDL. */
  "convictionAuto",
  /* The Scout (`lib/scout/`): its paper desk (`desk:<network>`, versioned), its journal by the hour
     (`journal:<network>:<hour>`, versioned) and one claim per pass slot (`pass:<network>:<slot>`). Public data only; a
     value in the same column; no DDL. */
  "agentScout",
  /* Ryntra Private's relay to Helius (`lib/privacy/relay-limit.server.ts`): one row per network, minute and
     subject (an address by its /64, a wallet, the prover's ceiling of either), keyed
     `<network>:<window start>:<sha256 of the subject>` — how many calls the subject used in that minute, stepped by the
     store in one atomic operation (`countStep`), so every instance counts the same window and parallel calls never race. A ledger row per minute, `<network>:minute:<window start>`, written once, names the minutes that hold
     rows; a minute's rows go in one step by their prefix (`deleteWithPrefix`) once it has been over a minute, so no sweep
     reads a count or a minute that holds none. The only collection those two methods serve
     (`RATE_COUNT_COLLECTIONS`). No address or wallet is kept in the clear; a value in the same column; no DDL. */
  "privacyRelayQuotas",
  /* Ryntra Private's gate (`lib/privacy/gate/ofac.ts`): the one shared copy of the public list the gate holds
     addresses against — `ofac:sol`, `{ published, read, addresses }`, the repository snapshot's own shape. Written by the
     daily check and by whichever instance reads the list, read by every instance before it reads the file itself. Public
     data only (the Solana addresses of the US Treasury's SDN list); a value in the same column; no DDL. */
  "privacyGateList",
  /* Stocks at the exchange's price through Sunrise (`lib/core/venues/sunrise/lane.server.ts`): one row per
     order Ryntra reviewed, keyed `<sha256 of the message the person signs>` — the quote's id, route and coins, what the
     person was shown, and what Sunrise said of it since. The execute door relays only a transaction whose message is one
     of these. Public data only (addresses, amounts, signatures); a value in the same column; no DDL. */
  "sunriseOrders",
  /* Stocks through DFlow's market makers (`lib/core/venues/dflow-equities/lane.server.ts`): one row per order Ryntra
     reviewed, keyed `<sha256 of the message the person signs>` — the coins, what the person was shown, where the signed
     bytes go and what was last known of the order; one row per order a wallet signed and that is not over,
     `person:<address>:<key>`; and one claim per hand-over of the signed bytes, `relay:<key>:<n>`, inserted once. The
     send hands on only a transaction whose message is one of these. Public data only (addresses, amounts,
     signatures); a value in the same column; no DDL. */
  "dflowEquityOrders",
  /* The paid CoinGecko key's calls, counted once for every instance: three rows whose keys never change — `paid:minute`, `paid:day`, `paid:month` — each a rate count
     `{ version, windowStartMs, used, key }` stepped by the store in one atomic operation (`countStep`) and started
     again when its window turns, so no row is added and nothing is swept. Counts only; a value in the same column; no
     DDL. */
  "coingeckoCalls",
  /* Funding and open interest by venue, an hour at a time (`lib/coingecko/snapshot.server.ts`): a ring of
     168 rows — a week of hours — keyed `hour:<hour of the epoch mod 168>`, each the hour's compact table of the
     perpetuals Phoenix lists and the same assets on the compared venues (venue, symbol, funding, open interest), at
     most 64 KB a row. An hour replaces the row of the same hour a week before, so the collection never grows past the
     ring. Public market data only; a value in the same column; no DDL. */
  "fundingHours",
  /* The futures brief in words (`lib/futures-brief/reading.server.ts`): one row a language — `reading:en`,
     `reading:uk` — holding the sentences a model wrote over the brief's own figures, the ten-minute window and the
     candidates they were written for, replaced in place when either changes; and `calls:day`, the reading's own count
     of model calls for the UTC day. Three rows, versioned, never more. Public market words only; a value in the same
     column; no DDL. */
  "futuresReadings",
  /* The futures brief's deep reads of Phoenix, kept warm for every instance (`lib/futures-brief/warm.server.ts`): one
     row a market read deep — `deep:<symbol>`, its candles, book and funding rates cut to what the parsers use and
     gzipped, some 10 KB and never past 96 KB — and one row `state`, a versioned record of whose turn the warm-up is,
     Phoenix's rest and when each market was read. Thirty-odd rows, each replaced in place every few minutes; a market
     no longer read deep leaves within the hour. Public market data only; a value in the same column; no DDL. */
  "futuresBriefWarm",
  /* The day's review in the futures journal (`lib/futures-journal/review.server.ts`): one row a wallet's day and
     language — `review:<wallet>:<day>:<offset>:<locale>` — the three sentences written over the figures the code
     counted from that wallet's public Phoenix trades, and the figures they were written for; replaced in place when
     the day is reviewed again. Versioned. A value in the same column; no DDL. */
  "futuresReviews",
  /* The pari keys' journal (`lib/predictions/signer/journal.server.ts`): one row for every signature of the
     `markets` or `judge` key and every request refused, keyed `solana:<cluster>:<role>:<UTC day>:<time>:<hash>:<outcome>`
     — what it named, what it cost, the signature. A day's rows are what the day's ceilings of our own wallets count.
     Beside them `rentsig:<cluster>:<vault>:<signature>` — each signed return of a pari's rent, read back by vault.
     Public data only; a value in the same column; no DDL. */
  "pariSignatures",
  /* The pari sentinel's state (`lib/predictions/sentinel/**`): `lock:<cluster>` — whose turn it is to sign
     with a pari role, the round's or the panel's, a versioned record; `rent:<cluster>:<vault>` — a launch rent's return
     claimed once, with its blockhash's last height, then its signature, then final once it landed — a versioned record
     changed only for its own message, `released` when let go; `verdict:<cluster>:<vault>` — the judge's final «no
     result»; `done:<cluster>:<vault>` — a pari no step can come for again; `origin:<cluster>:<vault>` — what a pari's
     creation wrote, kept once read; `hold:<cluster>:<step>:<vault>` — a step the bounds refused, asked again later;
     `build:<cluster>:<step>:<vault>` — the core of the bytes the panel built for a step. A few rows a pari.
     Public data only; a value in the same column; no DDL. */
  "pariSentinel",
  /* The agent's calls (`lib/predictions/calls/**`): `call:<cluster>:<n>` — one row a call: its number, its pari,
     the inputs the engine read and the words written over them; `next:<cluster>` — the next number, versioned. Public
     market data only; a value in the same column; no DDL. */
  "pariCalls",
  /* pm-AMM's numbers through Ryntra (`lib/predictions/numbers/**`): one row a successful transaction of the pm-AMM
     program, `tx:<cluster>:<slot, twelve digits>:<signature>` — the event the chain holds (wallet, kind, USDC amounts,
     whether a Ryntra memo marks it), some 300 bytes, written once with insertIfAbsent and never changed, since only
     finalized blocks are read. As many rows as the program has transactions (some 150 in its first six months).
     Public data only; a value in the same column; no DDL. */
  "pmAmmNumbers",
  /* Weekly leagues (`lib/leagues/**`): participant enrollments (`member:<league>:<wallet>`, created once with
     insertIfAbsent, divisions updated on season close), weekly season snapshots (`season:<league>:<YYYY-MM-DD>`), and
     immutable decoded pari stake commits (`pari-commits:<vault>`). Public data only; no keys, no money moves; no DDL. */
  "leagues",
  /* Two-leg Solana funding carry bot (`lib/bots/funding/**`): live & shadow position tracking keyed `p:<owner>:<id>`
     so owner queries are a single prefix scan, plus one-shot atomic ticket replay claims keyed `<ticketId>` via
     `insertIfAbsent`. Public addresses, rules, and execution signatures only; no private keys; no DDL. */
  "fundingBots",
  "fundingBotTickets",
] as const;

export type GuardCollectionName = (typeof GUARD_COLLECTIONS)[number];

/**
 * Deliberately the smallest surface the kernel actually uses.
 *
 * `insertIfAbsent` is the one operation that cannot be composed from the
 * others. Read-then-write is a race: two instances both see a free idempotency
 * key, a free intent id or an unrecorded transaction hash, and both write. On a
 * single writer that window does not exist, which is exactly why the shape has
 * to carry the guarantee rather than the caller — the caller cannot tell which
 * adapter it is talking to.
 */
export type GuardCollection<T> = {
  get(key: string): Promise<T | undefined>;
  set(key: string, value: T): Promise<void>;
  /**
   * Atomically claim a key. Resolves `true` when this caller stored the value
   * and `false` when the key already existed — never overwriting the winner.
   */
  insertIfAbsent(key: string, value: T): Promise<boolean>;
  /**
   * Atomically claim every key in one collection. Either all entries are
   * inserted or none are. Sorting is handled by the adapter so concurrent
   * writers acquire overlapping keys in one deterministic order.
   */
  insertAllIfAbsent(entries: readonly { key: string; value: T }[]): Promise<boolean>;
  /**
   * Remove a key. Used to release a claim whose operation failed — a burnt
   * idempotency key would make a corrected retry impossible forever.
   */
  delete(key: string): Promise<void>;
  /**
   * Rate counts only (`RATE_COUNT_COLLECTIONS`; any other collection throws):
   * remove every row whose key starts with `keyPrefix`, in one step, and say
   * how many went — a minute's counts once the minute is over. An empty prefix
   * is refused: it would be the whole collection. Two callers removing the
   * same prefix at once remove each row once between them.
   */
  deleteWithPrefix(keyPrefix: string): Promise<number>;
  /**
   * Rate counts only (`RATE_COUNT_COLLECTIONS`; any other collection throws):
   * one step of the count at `key` — a record `{ version, windowStartMs, used,
   * key }` — decided by the store in one atomic operation, so callers in
   * parallel never race and never retry:
   * - `by: 1` — one more when below `limit`; a record that is absent or names
   *   another window starts at one. The count after, or null: it stood at
   *   `limit` and nothing was written;
   * - `by: -1` — one less when above zero in `windowStartMs`. The count
   *   after, or null: there was nothing to take back.
   * A record that cannot be read as a count throws.
   */
  countStep(key: string, step: GuardCountStep): Promise<number | null>;
  has(key: string): Promise<boolean>;
  /**
   * Every stored value whose key starts with `keyPrefix`.
   *
   * Keys are `${tenantId}:${objectId}`, so the prefix is what keeps a tenant
   * scan from reading another tenant's rows — on a shared table that is a
   * tenancy boundary, not an optimization.
   *
   * `limit` — at most that many, the oldest first: a caller that removes rows
   * a batch at a time reads only the batch. A wrapper may ignore it, so a
   * caller that passes it still takes no more than it asked for.
   */
  valuesWithPrefix(keyPrefix: string, options?: GuardPrefixOptions): Promise<readonly T[]>;
};

export type GuardPrefixOptions = Readonly<{ limit?: number }>;

/** One step of a rate count (`countStep`). */
export type GuardCountStep =
  | Readonly<{ by: 1; windowStartMs: number; limit: number }>
  | Readonly<{ by: -1; windowStartMs: number }>;

/** A rate count's record. */
export type GuardCount = Readonly<{ version: number; windowStartMs: number; used: number; key: string }>;

/**
 * The collections whose rows are rate counts — disposable, counted one at a time, removed a window at a time: the
 * relay's `privacyRelayQuotas` and the paid data key's `coingeckoCalls`, and nothing else. `countStep`
 * and `deleteWithPrefix` refuse every other collection: a payout, a claim, a ledger row is never counted
 * this way, nor removed by a prefix.
 */
export const RATE_COUNT_COLLECTIONS: ReadonlySet<string> = new Set(["privacyRelayQuotas", "coingeckoCalls"]);

/** Throws unless `name` is a rate-count collection. */
export function assertRateCounts(name: string): void {
  if (!RATE_COUNT_COLLECTIONS.has(name)) {
    throw new TypeError(`${name} holds no rate counts: no prefix delete and no count step here.`);
  }
}

/**
 * The record a count step leaves, or null when it writes nothing — the same rule for every adapter that steps a count
 * in memory (Postgres decides the same in SQL). Throws on a record that is no count.
 */
export function nextCount(current: unknown, key: string, step: GuardCountStep): GuardCount | null {
  if (!Number.isSafeInteger(step.windowStartMs)) throw new TypeError("A count step needs a whole window start.");
  let held: GuardCount | null = null;
  if (current !== undefined) {
    const record = current as Partial<GuardCount> | null;
    const version = record?.version ?? 0;
    if (
      !record ||
      !Number.isSafeInteger(version) ||
      version < 0 ||
      !Number.isSafeInteger(record.used) ||
      (record.used as number) < 0 ||
      !Number.isSafeInteger(record.windowStartMs)
    ) {
      throw new Error("A rate count is unreadable.");
    }
    held = { version, windowStartMs: record.windowStartMs as number, used: record.used as number, key };
  }
  const same = held !== null && held.windowStartMs === step.windowStartMs;
  if (step.by === 1) {
    if (!Number.isSafeInteger(step.limit) || step.limit < 1) return null;
    if (same && held!.used >= step.limit) return null;
    return { version: held ? held.version + 1 : 0, windowStartMs: step.windowStartMs, used: same ? held!.used + 1 : 1, key };
  }
  if (!same || held!.used <= 0) return null;
  return { version: held!.version + 1, windowStartMs: step.windowStartMs, used: held!.used - 1, key };
}

/** The prefix a `deleteWithPrefix` removes by: never empty, so never a whole collection. */
export function deletablePrefix(keyPrefix: string): string {
  if (typeof keyPrefix !== "string" || keyPrefix.length === 0) {
    throw new TypeError("A prefix delete needs a non-empty prefix.");
  }
  return keyPrefix;
}

/** The row ceiling a prefix read asks for: a positive whole number, or none. */
export function prefixLimit(options: GuardPrefixOptions | undefined): number | null {
  const limit = options?.limit;
  return typeof limit === "number" && Number.isSafeInteger(limit) && limit > 0 ? limit : null;
}

/**
 * A record whose updates are serialized by an explicit version counter.
 *
 * `insertIfAbsent` decides who *creates* a key. It cannot decide who *updates*
 * one, and a daily-outflow reservation is updated several times across its
 * life — reserved, then committed or released. Read-modify-write on that record
 * is the same race the insert helper exists to close, one step later: two
 * writers read version 3, both write version 4, and one transition disappears.
 */
export type GuardVersionedRecord = { readonly version: number };

export type GuardAtomicVersionedWrite = {
  readonly collection: GuardCollectionName;
  readonly key: string;
  readonly expectedVersion: number | null;
  readonly next: GuardVersionedRecord;
};

export type GuardVersionedCollection<T extends GuardVersionedRecord> = GuardCollection<T> & {
  /**
   * Atomically write `next` only if the stored record is still at
   * `expectedVersion`.
   *
   * - `expectedVersion === null` means "create": the write succeeds only if the
   *   key is absent, so a create cannot silently clobber a concurrent one.
   * - Otherwise the write succeeds only if the stored `version` matches exactly.
   *
   * Resolves `true` when this caller wrote and `false` when it lost the race.
   * A loser is expected to re-read and decide again — see
   * {@link withBoundedCasRetry} — never to retry blindly forever.
   */
  compareAndSet(key: string, expectedVersion: number | null, next: T): Promise<boolean>;
};

export type GuardStore = {
  readonly durability: GuardStoreDurability;
  /** Human-readable adapter identity for `/health`, status limitations and docs. */
  readonly description: string;
  collection<T>(name: GuardCollectionName): GuardCollection<T>;
  /**
   * The same collection, with compare-and-set.
   *
   * Every adapter implements the identical semantic contract; only the
   * mechanism differs — a synchronous check in one process, a whole-file
   * replace on one writer, a conditional `UPDATE` in the database. An adapter
   * that could not offer it would be an adapter on which a daily limit is not
   * a limit.
   */
  versioned<T extends GuardVersionedRecord>(name: GuardCollectionName): GuardVersionedCollection<T>;
  /**
   * Atomically apply version-checked writes across Guard collections.
   *
   * This is intentionally a store-level primitive rather than a service-level
   * compensation loop. A payout authorization and its outflow reservation, or
   * a transaction-hash claim and the payout record that consumes it, are one
   * correctness boundary: a process interruption may expose both or neither,
   * never only one side.
   */
  compareAndSetMany(writes: readonly GuardAtomicVersionedWrite[]): Promise<boolean>;
  /** Release adapter resources. Adapters that hold none resolve immediately. */
  close?(): Promise<void>;
};

/** How many times a lost compare-and-set is re-attempted before giving up. */
export const GUARD_CAS_MAX_ATTEMPTS = 5;

export class GuardCasExhaustedError extends Error {
  constructor(attempts: number) {
    super(`Contended record did not settle within ${attempts} attempts.`);
    this.name = "GuardCasExhaustedError";
  }
}

/**
 * Run a read-decide-write cycle until it wins or the attempt budget runs out.
 *
 * The budget is the point. An unbounded retry under sustained contention is a
 * request that never returns and a connection that is never released; failing
 * after a stated number of attempts turns that into an honest, retryable error
 * the caller can surface.
 *
 * `attempt` returns `false` to mean "I lost the race, re-read and try again"
 * and any value to mean "done". It must re-read state itself: a closure that
 * captures the version it read the first time will lose every subsequent round.
 */
export async function withBoundedCasRetry<T>(
  attempt: () => Promise<T | false>,
  attempts: number = GUARD_CAS_MAX_ATTEMPTS,
): Promise<T> {
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new TypeError("A compare-and-set budget must be at least one attempt.");
  }
  for (let round = 0; round < attempts; round += 1) {
    const result = await attempt();
    if (result !== false) return result;
  }
  throw new GuardCasExhaustedError(attempts);
}

export function storeSurvivesColdStart(store: GuardStore): boolean {
  return store.durability !== "EPHEMERAL_SINGLE_INSTANCE";
}

export function storeSupportsConcurrentInstances(store: GuardStore): boolean {
  return store.durability === "DURABLE_MULTI_WRITER";
}

/** The exact limitation strings the API reports for a given adapter. */
export function guardStoreLimitations(store: GuardStore): readonly string[] {
  if (!storeSurvivesColdStart(store)) return ["EPHEMERAL_SINGLE_INSTANCE_STORE"];
  if (!storeSupportsConcurrentInstances(store)) return ["DURABLE_SINGLE_WRITER_STORE"];
  return ["DURABLE_MULTI_WRITER_STORE"];
}

export function createMemoryGuardStore(): GuardStore {
  const maps = new Map<GuardCollectionName, Map<string, unknown>>();

  function mapFor(name: GuardCollectionName): Map<string, unknown> {
    let map = maps.get(name);
    if (!map) {
      map = new Map<string, unknown>();
      maps.set(name, map);
    }
    return map;
  }

  function collection<T>(name: GuardCollectionName): GuardCollection<T> {
    return {
        async get(key) {
          return mapFor(name).get(key) as T | undefined;
        },
        async set(key, value) {
          mapFor(name).set(key, value);
        },
        async insertIfAbsent(key, value) {
          /* A single JavaScript process runs this to completion with no await
             in between, so the check and the write cannot interleave. */
          const map = mapFor(name);
          if (map.has(key)) return false;
          map.set(key, value);
          return true;
        },
        async insertAllIfAbsent(entries) {
          const ordered = [...entries].sort((left, right) =>
            compareCanonicalStrings(left.key, right.key),
          );
          const keys = new Set(ordered.map((entry) => entry.key));
          if (keys.size !== ordered.length) {
            throw new TypeError("Guard batch claims require unique keys.");
          }
          const map = mapFor(name);
          if (ordered.some((entry) => map.has(entry.key))) return false;
          for (const entry of ordered) map.set(entry.key, entry.value);
          return true;
        },
        async delete(key) {
          mapFor(name).delete(key);
        },
        async deleteWithPrefix(keyPrefix) {
          assertRateCounts(name);
          const prefix = deletablePrefix(keyPrefix);
          const map = mapFor(name);
          let removed = 0;
          for (const key of [...map.keys()]) {
            if (key.startsWith(prefix) && map.delete(key)) removed += 1;
          }
          return removed;
        },
        async countStep(key, step) {
          /* No await between the read and the write: atomic in this process. */
          assertRateCounts(name);
          const map = mapFor(name);
          const next = nextCount(map.get(key), key, step);
          if (next === null) return null;
          map.set(key, next);
          return next.used;
        },
        async has(key) {
          return mapFor(name).has(key);
        },
        async valuesWithPrefix(keyPrefix, options) {
          const limit = prefixLimit(options);
          const out: T[] = [];
          for (const [key, value] of mapFor(name)) {
            if (limit !== null && out.length >= limit) break;
            if (key.startsWith(keyPrefix)) out.push(value as T);
          }
          return out;
        },
    };
  }

  return {
    durability: "EPHEMERAL_SINGLE_INSTANCE",
    description: "in-process memory (demo only; lost on cold start)",
    collection,
    versioned<T extends GuardVersionedRecord>(name: GuardCollectionName): GuardVersionedCollection<T> {
      return {
        ...collection<T>(name),
        async compareAndSet(key, expectedVersion, next) {
          /* Same guarantee as `insertIfAbsent` and for the same reason: this
             body runs to completion with no await inside it, so no other task
             can observe or write between the check and the write. */
          const map = mapFor(name);
          const current = map.get(key) as T | undefined;
          if (expectedVersion === null) {
            if (current !== undefined) return false;
          } else if (current === undefined || current.version !== expectedVersion) {
            return false;
          }
          map.set(key, next);
          return true;
        },
      };
    },
    async compareAndSetMany(writes) {
      const ordered = normalizeAtomicWrites(writes);
      for (const write of ordered) {
        const current = mapFor(write.collection).get(write.key) as GuardVersionedRecord | undefined;
        if (!atomicExpectationMatches(current, write.expectedVersion)) return false;
      }
      /* No await occurs between validation and mutation, so another task in
         this process cannot observe a partial batch. */
      for (const write of ordered) mapFor(write.collection).set(write.key, write.next);
      return true;
    },
  };
}

function normalizeAtomicWrites(
  writes: readonly GuardAtomicVersionedWrite[],
): readonly GuardAtomicVersionedWrite[] {
  if (writes.length === 0) throw new TypeError("An atomic Guard write batch cannot be empty.");
  const ordered = [...writes].sort((left, right) =>
    compareCanonicalStrings(`${left.collection}:${left.key}`, `${right.collection}:${right.key}`),
  );
  const identities = new Set(ordered.map((write) => `${write.collection}\u0000${write.key}`));
  if (identities.size !== ordered.length) {
    throw new TypeError("An atomic Guard write batch cannot target the same record twice.");
  }
  return ordered;
}

function atomicExpectationMatches(
  current: GuardVersionedRecord | undefined,
  expectedVersion: number | null,
): boolean {
  return expectedVersion === null
    ? current === undefined
    : current !== undefined && current.version === expectedVersion;
}

function readCollectionFile(file: string): Map<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new TypeError(`Invalid Guard collection state in ${file}.`);
    }
    return new Map(Object.entries(parsed as Record<string, unknown>));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw new Error(`Guard collection is corrupt or unreadable: ${file}.`, { cause: error });
  }
}

function writeCollectionFile(directory: string, file: string, map: Map<string, unknown>): void {
  /* The directory is created at construction, but a long-lived process can
     outlive it: a cleanup, a container restart with an unmounted volume, or an
     operator clearing state by hand. Without this, every later write throws
     ENOENT and the lifecycle fails permanently behind a generic 503 with no
     hint of the cause. Re-asserting the directory is cheap and idempotent. */
  mkdirSync(directory, { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify(Object.fromEntries(map), null, 0), "utf8");
  renameSync(temporary, file);
}

/**
 * JSON-file adapter for a local or single-writer deployment.
 *
 * Every write is a whole-collection atomic replace (temp file + rename), which
 * is correct at prototype volume and keeps a torn file from ever being read.
 * It is explicitly NOT multi-writer safe: two instances writing the same
 * directory would clobber each other, which is why it declares
 * `DURABLE_SINGLE_WRITER` and the runtime blocks it on multi-instance targets.
 */
export function createFileGuardStore(options: { directory: string }): GuardStore {
  mkdirSync(options.directory, { recursive: true });
  const loaded = new Map<GuardCollectionName, Map<string, unknown>>();
  const transactionFile = join(options.directory, ".guard-atomic-transaction.json");

  function recoverAtomicTransaction(): void {
    if (!existsSync(transactionFile)) return;
    const parsed: unknown = JSON.parse(readFileSync(transactionFile, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new TypeError(`Invalid Guard atomic transaction state in ${transactionFile}.`);
    }
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!GUARD_COLLECTIONS.includes(name as GuardCollectionName)) {
        throw new TypeError(`Unknown Guard collection in ${transactionFile}.`);
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new TypeError(`Invalid Guard collection snapshot in ${transactionFile}.`);
      }
      const collectionName = name as GuardCollectionName;
      const next = new Map(Object.entries(value as Record<string, unknown>));
      writeCollectionFile(options.directory, join(options.directory, `${collectionName}.json`), next);
      loaded.set(collectionName, next);
    }
    unlinkSync(transactionFile);
  }

  recoverAtomicTransaction();

  function snapshot(name: GuardCollectionName): Map<string, unknown> {
    recoverAtomicTransaction();
    let map = loaded.get(name);
    if (!map) {
      map = readCollectionFile(join(options.directory, `${name}.json`));
      loaded.set(name, map);
    }
    return map;
  }

  function collection<T>(name: GuardCollectionName): GuardCollection<T> {
    const file = join(options.directory, `${name}.json`);
    return {
        async get(key) {
          return snapshot(name).get(key) as T | undefined;
        },
        async set(key, value) {
          const next = new Map(snapshot(name));
          next.set(key, value);
          writeCollectionFile(options.directory, file, next);
          loaded.set(name, next);
        },
        async insertIfAbsent(key, value) {
          /* Atomic against this process only, which is precisely what
             DURABLE_SINGLE_WRITER promises and no more. */
          const current = snapshot(name);
          if (current.has(key)) return false;
          const next = new Map(current);
          next.set(key, value);
          writeCollectionFile(options.directory, file, next);
          loaded.set(name, next);
          return true;
        },
        async insertAllIfAbsent(entries) {
          const ordered = [...entries].sort((left, right) =>
            compareCanonicalStrings(left.key, right.key),
          );
          const keys = new Set(ordered.map((entry) => entry.key));
          if (keys.size !== ordered.length) {
            throw new TypeError("Guard batch claims require unique keys.");
          }
          const current = snapshot(name);
          if (ordered.some((entry) => current.has(entry.key))) return false;
          const next = new Map(current);
          for (const entry of ordered) next.set(entry.key, entry.value);
          /* One collection map becomes one temp-file rename, so no caller or
             cold-start reader can observe only half of this batch. */
          writeCollectionFile(options.directory, file, next);
          loaded.set(name, next);
          return true;
        },
        async delete(key) {
          const current = snapshot(name);
          if (!current.has(key)) return;
          const next = new Map(current);
          next.delete(key);
          writeCollectionFile(options.directory, file, next);
          loaded.set(name, next);
        },
        async deleteWithPrefix(keyPrefix) {
          assertRateCounts(name);
          const prefix = deletablePrefix(keyPrefix);
          const current = snapshot(name);
          const next = new Map([...current].filter(([key]) => !key.startsWith(prefix)));
          const removed = current.size - next.size;
          if (removed === 0) return 0;
          writeCollectionFile(options.directory, file, next);
          loaded.set(name, next);
          return removed;
        },
        async countStep(key, step) {
          /* Atomic against this process only, which is what DURABLE_SINGLE_WRITER promises. */
          assertRateCounts(name);
          const current = snapshot(name);
          const counted = nextCount(current.get(key), key, step);
          if (counted === null) return null;
          const next = new Map(current);
          next.set(key, counted);
          writeCollectionFile(options.directory, file, next);
          loaded.set(name, next);
          return counted.used;
        },
        async has(key) {
          return snapshot(name).has(key);
        },
        async valuesWithPrefix(keyPrefix, options) {
          const limit = prefixLimit(options);
          const out: T[] = [];
          for (const [entryKey, value] of snapshot(name)) {
            if (limit !== null && out.length >= limit) break;
            if (entryKey.startsWith(keyPrefix)) out.push(value as T);
          }
          return out;
        },
    };
  }

  return {
    durability: "DURABLE_SINGLE_WRITER",
    description: `JSON files under ${options.directory} (single writer)`,
    collection,
    versioned<T extends GuardVersionedRecord>(name: GuardCollectionName): GuardVersionedCollection<T> {
      const file = join(options.directory, `${name}.json`);
      return {
        ...collection<T>(name),
        async compareAndSet(key, expectedVersion, next) {
          const current = snapshot(name);
          const stored = current.get(key) as T | undefined;
          if (expectedVersion === null) {
            if (stored !== undefined) return false;
          } else if (stored === undefined || stored.version !== expectedVersion) {
            return false;
          }
          const updated = new Map(current);
          updated.set(key, next);
          /* One temp-file rename, so a cold-start reader never sees a
             half-applied transition — the same guarantee the other writes make,
             and the reason a reservation's history survives a restart. */
          writeCollectionFile(options.directory, file, updated);
          loaded.set(name, updated);
          return true;
        },
      };
    },
    async compareAndSetMany(writes) {
      const ordered = normalizeAtomicWrites(writes);
      for (const write of ordered) {
        const current = snapshot(write.collection).get(write.key) as GuardVersionedRecord | undefined;
        if (!atomicExpectationMatches(current, write.expectedVersion)) return false;
      }

      const nextByCollection = new Map<GuardCollectionName, Map<string, unknown>>();
      for (const write of ordered) {
        let next = nextByCollection.get(write.collection);
        if (!next) {
          next = new Map(snapshot(write.collection));
          nextByCollection.set(write.collection, next);
        }
        next.set(write.key, write.next);
      }

      /* The journal is the crash-recovery commit record. A cold start that
         encounters it deterministically replays every collection snapshot
         before serving a read, so a process exit between file renames cannot
         expose half of an authorization boundary. */
      writeFileSync(
        `${transactionFile}.tmp`,
        JSON.stringify(Object.fromEntries(
          [...nextByCollection].map(([name, map]) => [name, Object.fromEntries(map)]),
        )),
        "utf8",
      );
      renameSync(`${transactionFile}.tmp`, transactionFile);
      recoverAtomicTransaction();
      return true;
    },
  };
}
