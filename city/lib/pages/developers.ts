/**
 * «Developers» behind «Technical details»: where an agent connects to Ryntra's engine, as the engine serves
 * it today — the versioned API (`lib/api/v1/contract.ts`, `openapi/ryntra-api-v1.yaml`), Sign In With Solana into a
 * bearer session, the public reads. Addresses and headers are code, the same in every language; what each row is comes
 * from the window's words (`DEVS.row…`). Not served yet, so not listed: project keys (the DEV-2 console waits for its
 * migration and `RYNTRA_DEV_CONSOLE=open`) and pay-per-call (x402) — the window says «soon». The AI-chat connector
 * is live and has its own page, «AI chats» (`connector.ts`).
 *
 * No React here: the tests check every address against the routes that answer it.
 */

export const API_BASE = 'https://ryntra.io/api/v1';

export type DevRowKey = 'rowBase' | 'rowVersion' | 'rowCapabilities' | 'rowSignIn' | 'rowModels' | 'rowSecurity';

/** One row: what it is (a key of the window's words) and its value, as code. */
export type DevRow = Readonly<{ what: DevRowKey; value: string }>;

export const DEV_ROWS: readonly DevRow[] = [
  { what: 'rowBase', value: API_BASE },
  { what: 'rowVersion', value: 'X-Ryntra-API: 1' },
  { what: 'rowCapabilities', value: 'GET /api/v1/capabilities' },
  { what: 'rowSignIn', value: 'POST /api/v1/auth/challenge → POST /api/v1/auth/verify' },
  { what: 'rowModels', value: '/llms.txt' },
  { what: 'rowSecurity', value: '/.well-known/security.txt' },
];

export type DevModuleKey =
  | 'modMarket'
  | 'modSwap'
  | 'modEarn'
  | 'modLaunch'
  | 'modStocks'
  | 'modPortfolio'
  | 'modPrivate'
  | 'modMcp';

/** Concise v1 & connector endpoint groups shown behind «API reference» on `/developers`. */
export const DEV_MODULES: readonly Readonly<{ what: DevModuleKey; value: string }>[] = [
  { what: 'modMarket', value: 'GET /api/v1/market/depth · GET /api/v1/research/evidence' },
  { what: 'modSwap', value: 'POST /api/solana/swap/quote · POST /api/solana/swap/order (DFlow + Jupiter)' },
  { what: 'modEarn', value: 'GET /api/v1/earn/pools · /api/v1/earn/pro/{piers,positions,review,submit} · /api/v1/ladders/*' },
  { what: 'modLaunch', value: 'GET /api/v1/launch/markets · POST /api/v1/launch/{quote,build,submit} · /api/v1/launch/dlmm-pro/*' },
  { what: 'modStocks', value: 'GET /api/v1/stocks/{popular,pools,pool-facts}' },
  { what: 'modPortfolio', value: 'GET /api/v1/portfolio · /api/v1/wallet/clean/* · /api/v1/pay/requests · /api/v1/contacts' },
  { what: 'modPrivate', value: 'GET /api/v1/privacy/ring · /api/v1/privacy/gate' },
  { what: 'modMcp', value: 'POST /mcp · POST /mcp/read · /agents.md' },
];
