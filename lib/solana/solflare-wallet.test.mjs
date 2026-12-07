import assert from "node:assert/strict";
import test from "node:test";
import { signAsync, verifyAsync } from "@noble/ed25519";
import {
  AddressLookupTableAccount,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

/**
 * Solflare through Ryntra's own wallet client, before any real window opens.
 *
 * The wallet below is a double of Solflare's Wallet Standard wallet, written from its published source
 * (`@solflare-wallet/wallet-adapter` 1.0.4, `src/wallet.ts` and `src/account.ts`; its transport
 * `@solflare-wallet/sdk` 1.4.2 — read 2026-12-04): the name «Solflare»; mainnet, devnet and testnet; `legacy` and `0`;
 * an account checked by identity («invalid account»); a `connect` that takes no argument, so `silent` is never heard and
 * a wallet with no account opens its window; one input signed alone, several through `signAllTransactions`; a closed
 * connect window rejecting with no value; a window's answer wrapped as `new Error(e?.toString?.() || …)`.
 *
 * What is proved here is ours: the wallet is found and named; the exact bytes reach it and come back with only its
 * signature added — a v0 message with a lookup table, a legacy one with a second signer left for the server; several go
 * in one window; a closed window or a wordless answer is never a failure in raw characters; and the silent restore never
 * opens Solflare's window twice. The key is generated in memory for the test and never leaves it.
 */

const target = new EventTarget();
globalThis.window = Object.assign(target, {
  navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) node-test" },
  location: { origin: "https://ryntra.io", host: "ryntra.io", href: "https://ryntra.io/futures" },
  localStorage: (() => {
    const items = new Map();
    return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)), removeItem: (key) => items.delete(key) };
  })(),
  addEventListener: target.addEventListener.bind(target),
  removeEventListener: target.removeEventListener.bind(target),
  dispatchEvent: target.dispatchEvent.bind(target),
});

const wallet = await import("./wallet.client.ts");
const signin = await import("./wallet-signin.client.ts");
const { restoreUntilAnswered } = await import("./wallet-restore.client.ts");
const { checkRegisterSigned } = await import("../phoenix/onboard.ts");
const { collateralDigest } = await import("../phoenix/collateral.ts");
const { walletRows } = await import("../../terminal/shell/wallet-catalog.ts");

const person = Keypair.generate();
const OWNER = person.publicKey.toBase58();
const BLOCKHASH = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

/** What the Solflare app does behind its window: scripted per test. */
const provider = {
  connectMode: "approve",
  signMode: "approve",
  connects: 0,
  singles: 0,
  batches: [],
  async connect() {
    this.connects += 1;
    if (this.connectMode === "close") return Promise.reject(undefined);
    if (this.connectMode === "object") return Promise.reject(new Error({ code: 4001 }.toString()));
    if (this.connectMode === "hang") return new Promise(() => {});
    return { publicKey: person.publicKey };
  },
  answer() {
    if (this.signMode === "close") return Promise.reject(undefined);
    if (this.signMode === "object") return Promise.reject(new Error({ code: 4001 }.toString()));
    if (this.signMode === "words") return Promise.reject(new Error("User rejected the request."));
    return null;
  },
  async signTransaction(transaction) {
    this.singles += 1;
    const refused = this.answer();
    if (refused) return refused;
    transaction.sign([person]);
    return transaction;
  },
  async signAllTransactions(transactions) {
    this.batches.push(transactions.length);
    const refused = this.answer();
    if (refused) return refused;
    for (const transaction of transactions) transaction.sign([person]);
    return transactions;
  },
};

const SOLANA_CHAINS = ["solana:mainnet", "solana:devnet", "solana:testnet", "solana:localnet"];
const isSolanaChain = (chain) => SOLANA_CHAINS.includes(chain);

class SolflareAccount {
  #address;
  #publicKey;
  constructor(publicKey) {
    this.#address = publicKey.toBase58();
    this.#publicKey = publicKey.toBytes();
    Object.freeze(this);
  }
  get address() { return this.#address; }
  get publicKey() { return this.#publicKey.slice(); }
  get chains() { return SOLANA_CHAINS.slice(); }
  get features() { return ["solana:signAndSendTransaction", "solana:signTransaction", "solana:signMessage"]; }
  get label() { return "Solflare"; }
  get icon() { return undefined; }
}

class SolflareWallet {
  #listeners = new Set();
  #account = null;
  get version() { return "1.0.0"; }
  get name() { return "Solflare"; }
  get icon() { return "data:image/svg+xml;base64,PHN2Zy8+"; }
  get chains() { return ["solana:mainnet", "solana:devnet", "solana:testnet"]; }
  get accounts() { return this.#account ? [this.#account] : []; }
  get features() {
    return {
      "standard:connect": { version: "1.0.0", connect: this.#connect },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => this.lock() },
      "standard:events": { version: "1.0.0", on: (event, listener) => (this.#listeners.add(listener), () => this.#listeners.delete(listener)) },
      "solana:signAndSendTransaction": {
        version: "1.0.0",
        supportedTransactionVersions: ["legacy", 0],
        signAndSendTransaction: async () => {
          throw new Error("Ryntra never asks Solflare to sign and send");
        },
      },
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: this.#signTransaction },
      "solana:signMessage": { version: "1.0.0", signMessage: this.#signMessage },
    };
  }
  /** The wallet locking: its account goes, and it says so. */
  lock() {
    this.#account = null;
    for (const listener of this.#listeners) listener({ accounts: this.accounts });
  }
  /** Approved in its own window after the page stopped waiting: the account arrives, and it says so. */
  approveLate() {
    this.#account = new SolflareAccount(person.publicKey);
    for (const listener of this.#listeners) listener({ accounts: this.accounts });
  }
  // `src/wallet.ts`: `#connect: StandardConnectMethod = async () => {` — no argument; no account → its window.
  #connect = async () => {
    if (!this.#account) {
      await provider.connect();
      this.#account = new SolflareAccount(person.publicKey);
    }
    return { accounts: this.accounts };
  };
  #signTransaction = async (...inputs) => {
    if (!this.#account) throw new Error("not connected");
    const outputs = [];
    if (inputs.length === 1) {
      const { transaction, account, chain } = inputs[0];
      if (account !== this.#account) throw new Error("invalid account");
      if (chain && !isSolanaChain(chain)) throw new Error("invalid chain");
      const signed = await provider.signTransaction(VersionedTransaction.deserialize(transaction));
      outputs.push({ signedTransaction: signed.serialize() });
    } else if (inputs.length > 1) {
      let chain;
      for (const input of inputs) {
        if (input.account !== this.#account) throw new Error("invalid account");
        if (input.chain) {
          if (!isSolanaChain(input.chain)) throw new Error("invalid chain");
          if (chain && input.chain !== chain) throw new Error("conflicting chain");
          chain = input.chain;
        }
      }
      const signed = await provider.signAllTransactions(inputs.map(({ transaction }) => VersionedTransaction.deserialize(transaction)));
      outputs.push(...signed.map((transaction) => ({ signedTransaction: transaction.serialize() })));
    }
    return outputs;
  };
  #signMessage = async (...inputs) => {
    if (!this.#account) throw new Error("not connected");
    const outputs = [];
    for (const { message, account } of inputs) {
      if (account !== this.#account) throw new Error("invalid account");
      const refused = provider.answer();
      if (refused) await refused;
      outputs.push({ signedMessage: message, signature: await signAsync(message, person.secretKey.slice(0, 32)) });
    }
    return outputs;
  };
}

const solflare = new SolflareWallet();
/* `registerWallet` of `@wallet-standard/wallet`, as Solflare's `initialize` calls it: the wallet announces itself and
   answers a page that says it is ready — whichever side comes first. Here the wallet loaded before the page. */
window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(solflare));
window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(solflare) }));

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const memo = (text) => new TransactionInstruction({ programId: new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"), keys: [], data: Buffer.from(text) });

/** A v0 message the way the engine builds one: the person pays; one table of addresses, read from the chain. */
function v0WithTable() {
  const table = new AddressLookupTableAccount({
    key: Keypair.generate().publicKey,
    state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: [Keypair.generate().publicKey, Keypair.generate().publicKey] },
  });
  const ix = SystemProgram.transfer({ fromPubkey: person.publicKey, toPubkey: table.state.addresses[0], lamports: 1 });
  const message = new TransactionMessage({ payerKey: person.publicKey, recentBlockhash: BLOCKHASH, instructions: [ix, memo("ryntra")] }).compileToV0Message([table]);
  assert.equal(message.addressTableLookups.length, 1, "the table carries an address");
  return new VersionedTransaction(message);
}

test("Solflare is found by the registry the page keeps, under its own name, and offered with its own icon", () => {
  const listed = wallet.detectWallets();
  assert.deepEqual(listed.map((entry) => entry.name), ["Solflare"]);
  assert.equal(listed[0].supportsDevnet, true);
  assert.equal(wallet.walletSignsV1("Solflare"), false, "legacy and v0 only: the engine builds v0, never v1, for Solflare");
  const rows = walletRows(listed, "desk", { url: "https://ryntra.io/futures", origin: "https://ryntra.io" });
  assert.deepEqual(rows.installed.map((row) => [row.name, row.logo]), [["Solflare", solflare.icon]]);
  assert.equal(rows.more.some((row) => row.key === "solflare"), false, "Solflare in the browser is never offered as an install link too");
});

test("on a phone without a wallet, Solflare's row opens this page in Solflare's own browser, without the page's fragment", () => {
  for (const place of ["ios", "android"]) {
    const rows = walletRows([], place, { url: "https://ryntra.io/predictions/pari/abc?lang=uk#key", origin: "https://ryntra.io" });
    const row = rows.more.find((entry) => entry.key === "solflare");
    assert.equal(row.step, "open");
    assert.equal(row.href, `https://solflare.com/ul/v1/browse/${encodeURIComponent("https://ryntra.io/predictions/pari/abc?lang=uk")}?ref=${encodeURIComponent("https://ryntra.io")}`);
  }
});

test("a closed connect window is the person's answer, never a failure line", async () => {
  provider.connectMode = "close";
  const result = await wallet.connectWallet("Solflare");
  assert.equal(result.ok, false);
  assert.equal(result.state, "CANCELLED");
  provider.connectMode = "approve";
});

test("a connect answered with an object Solflare passed on as text is the closed window, never «[object Object]» in red", async () => {
  provider.connectMode = "object";
  const result = await wallet.connectWallet("Solflare");
  assert.equal(result.ok, false);
  assert.equal(result.state, "CANCELLED");
  assert.doesNotMatch(result.reason, /\[object/);
  provider.connectMode = "approve";
});

test("the silent restore asks a Solflare with no account once: its window, once closed, is never opened again", async () => {
  provider.connectMode = "close";
  provider.connects = 0;
  const timers = [];
  const listeners = new Set();
  const restored = [];
  restoreUntilAnswered((connection) => restored.push(connection), {
    hint: () => "Solflare",
    subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    watch: () => () => {},
    setTimer: (run) => timers.push(run),
    clearTimer: () => {},
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(provider.connects, 1, "Solflare does not hear `silent`: the first question opens its window");
  for (const run of timers.splice(0)) run();
  for (const listener of [...listeners]) listener();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(provider.connects, 1, "closed once, never opened again by the page");
  assert.deepEqual(restored, []);
  provider.connectMode = "approve";
});

test("a window still open when the silent question stopped waiting is not asked again; the late «yes» is taken", async () => {
  let asked = 0;
  let report = null;
  const timers = [];
  const restored = [];
  restoreUntilAnswered((connection) => restored.push(connection), {
    hint: () => "Solflare",
    registered: () => true,
    reconnect: async () => {
      asked += 1;
      return { ok: false, state: "PENDING", reason: "still waiting" };
    },
    subscribe: () => () => {},
    watch: (name, changed) => {
      assert.equal(name, "Solflare");
      report = changed;
      return () => (report = null);
    },
    setTimer: (run) => timers.push(run),
    clearTimer: () => {},
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(asked, 1);
  assert.equal(timers.length, 0, "nothing scheduled: the open window is the person's");
  report({ wallet: "Solflare", address: OWNER, chains: ["solana:mainnet"] });
  assert.deepEqual(restored.map((connection) => connection.address), [OWNER]);
  assert.equal(report, null, "the wallet is listened to no longer once it answered");
});

test("connected, the exact v0 bytes with a lookup table go to Solflare and come back with only its signature", async () => {
  const connected = await wallet.connectWallet("Solflare");
  assert.equal(connected.ok, true);
  assert.equal(connected.connection.address, OWNER);
  const built = v0WithTable();
  const unsigned = b64(built.serialize());
  const signed = await wallet.signTransaction({ wallet: "Solflare", address: OWNER, unsignedWireBase64: unsigned, chain: "solana:mainnet" });
  assert.equal(signed.ok, true, signed.reason);
  const back = VersionedTransaction.deserialize(Buffer.from(signed.signedWireBase64, "base64"));
  assert.deepEqual(Buffer.from(back.message.serialize()), Buffer.from(built.message.serialize()), "the message is the one built");
  assert.equal(back.message.addressTableLookups.length, 1);
  assert.equal(await verifyAsync(back.signatures[0], back.message.serialize(), person.publicKey.toBytes()), true);
});

test("several transactions go to Solflare in one window — one signAllTransactions — and come back in order", async () => {
  provider.batches = [];
  const built = [0, 1, 2].map((n) => new VersionedTransaction(new TransactionMessage({ payerKey: person.publicKey, recentBlockhash: BLOCKHASH, instructions: [memo(`step ${n}`)] }).compileToV0Message()));
  const signed = await wallet.signTransactions({ wallet: "Solflare", address: OWNER, unsignedWireBase64: built.map((tx) => b64(tx.serialize())), chain: "solana:mainnet" });
  assert.equal(signed.ok, true, signed.reason);
  assert.deepEqual(provider.batches, [3], "one window for all three");
  signed.signedWireBase64.forEach((wire, at) => {
    const back = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
    assert.deepEqual(Buffer.from(back.message.serialize()), Buffer.from(built[at].message.serialize()), `step ${at} in its place`);
  });
});

test("a legacy transaction with a second signer left for the server passes the server's own check once Solflare signed", async () => {
  const onboarder = Keypair.generate().publicKey;
  const tx = new Transaction({ feePayer: person.publicKey, recentBlockhash: BLOCKHASH });
  tx.add(new TransactionInstruction({ programId: new PublicKey("PHoeNiXZ8ByJGLkxNfZRnkUfjvmuYqLR89jjFHGqdXY"), keys: [{ pubkey: person.publicKey, isSigner: true, isWritable: true }, { pubkey: onboarder, isSigner: true, isWritable: false }], data: Buffer.from([1, 2, 3]) }));
  const unsigned = b64(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
  const signed = await wallet.signTransaction({ wallet: "Solflare", address: OWNER, unsignedWireBase64: unsigned, chain: "solana:mainnet" });
  assert.equal(signed.ok, true, signed.reason);
  const verdict = checkRegisterSigned({ owner: OWNER, onboarder: onboarder.toBase58(), digest: collateralDigest(tx) }, signed.signedWireBase64);
  assert.equal(verdict.ok, true, verdict.code);
  const back = Transaction.from(Buffer.from(signed.signedWireBase64, "base64"));
  assert.equal(back.signatures[1].signature, null, "the server's place is left empty for it");
});

test("a refusal reads in words: a closed window, a wordless answer and Solflare's own words", async () => {
  /* Every reader that tells the person's «no» from a fault does it by these words: the futures stores, the pay flow,
     the bridge and the launch. A «no» has to read as one in all of them, or it is said in red as a fault. */
  const readers = [/reject|declin|denied|cancel|closed before signing/i, /refus|reject|declin|cancel|denied/i, /reject|denie|cancel|declin/i, /closed|cancel|reject|declin|refus|denied|4001/i];
  const declined = { test: (line) => readers.every((reader) => reader.test(line)) };
  const readsAsNo = (line) => assert.ok(declined.test(line), `«${line}» is not read as the person's «no» by every reader`);
  const unsigned = b64(v0WithTable().serialize());
  const ask = () => wallet.signTransaction({ wallet: "Solflare", address: OWNER, unsignedWireBase64: unsigned, chain: "solana:mainnet" });

  provider.signMode = "close";
  const closed = await ask();
  assert.equal(closed.reason, "Solflare declined or was closed. Nothing was signed.");
  readsAsNo(closed.reason);

  provider.signMode = "object";
  const wordless = await ask();
  assert.equal(wordless.reason, "Solflare declined or was closed. Nothing was signed.");
  assert.doesNotMatch(wordless.reason, /\[object/);
  readsAsNo(wordless.reason);

  provider.signMode = "words";
  const said = await ask();
  assert.equal(said.reason, "User rejected the request.");
  readsAsNo(said.reason);

  provider.signMode = "approve";
});

test("the sign-in's window closed or a wordless answer is the calm «nothing was signed»; a wallet's real words keep their meaning", () => {
  assert.equal(signin.classify(undefined).state, "CANCELLED");
  assert.equal(signin.classify(new Error("[object Object]")).state, "CANCELLED");
  assert.equal(signin.classify(new Error("")).state, "CANCELLED");
  assert.equal(signin.classify(new Error("User rejected the request.")).state, "REFUSED");
  assert.equal(signin.classify(Object.assign(new Error(""), { code: -32002 })).state, "PENDING");
  assert.equal(signin.classify(new Error("Wallet is locked")).state, "FAILED");
  assert.equal(signin.classify("Wallet is locked").state, "FAILED");
  assert.equal(signin.classify(Object.assign(new Error(""), { code: 4001 })).state, "REFUSED");
});

test("Solflare signs the sign-in text through signMessage with the account it holds", async () => {
  const result = await signin.signMessageWithWallet("Solflare", OWNER, "ryntra.io wants you to sign in");
  assert.equal(result.ok, true, result.reason);
  assert.equal(await verifyAsync(result.signature, new TextEncoder().encode("ryntra.io wants you to sign in"), person.publicKey.toBytes()), true);
});

test("a locked Solflare lets the page go, and the account comes back only by the wallet's own report", async () => {
  const seen = [];
  const stop = wallet.watchWalletAccounts("Solflare", (connection) => seen.push(connection?.address ?? null));
  solflare.lock();
  solflare.approveLate();
  stop();
  assert.deepEqual(seen, [null, OWNER]);
});
