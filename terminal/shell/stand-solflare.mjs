// A twin of Solflare's Wallet Standard wallet for the stands, made to behave as the published one does
// (`@solflare-wallet/wallet-adapter` 1.0.4 `src/wallet.ts`, `@solflare-wallet/sdk` 1.4.2; read 2026-12-04):
//   · `standard:connect` takes no argument — a silent restore is a window whenever it holds no account yet;
//   · its window closed rejects with no value at all; a refusal inside it arrives as `new Error(e?.toString?.() || …)`,
//     so an object reads «[object Object]»;
//   · `solana:signTransaction` with several inputs is one `signAllTransactions` — one window for all of them;
//   · the account is checked by identity («invalid account»), the chains of several inputs must agree.
//
// It is a coat over a stand's own stub wallet: the stub registered under `wrap` («Phantom» by default) is shown to the
// page as Solflare, and a «yes» is the stub's own answer — so a stand's walks, its sign gates and its sends stay as
// they are. With `base: true` the twin brings its own stub, which hands the bytes back as they came. It never holds a
// key. Every question the page asks is written to `window.__solflare.seen` and, when the stand exposes it, to
// `window.__solflareSaw`.
//
// In the page, through `page.addInitScript(solflareTwin, options)`, added before the stand's own stub:
//   connect — «approve» (default), «close», «refuse», «hang» (answered later by `window.__solflare.approveLate()`);
//   restore — how the person answers the window a page's own restore opens on load (Solflare cannot tell it from a
//   click; the stand can, by the page's `silent`): the same as `connect` unless given;
//   sign / message — «through» (default: the stub's answer), «refuse» (the object refusal), «words» (a refusal with
//   words), «close», «hang»;
//   address — the account of the twin's own stub (`base: true`).
// `localStorage['stand.solflare']` (JSON of the same fields) overrides them for the next load.

/** The page-side twin: self-contained, since Playwright sends its source text into the page. */
export function solflareTwin(options) {
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem("stand.solflare") || "{}");
    } catch {
      return {};
    }
  })();
  const mode = { connect: "approve", sign: "through", message: "through", wrap: "Phantom", ...options, ...saved };
  const seen = [];
  const listeners = new Set();
  let stub = null;
  let account = null;
  let pendingConnect = null;
  const CHAINS = ["solana:mainnet", "solana:devnet", "solana:testnet"];
  const icon = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#FFEF46"/><circle cx="14" cy="14" r="7" fill="#02050A"/></svg>')}`;
  const note = (entry) => {
    const line = { ...entry, page: location.pathname };
    seen.push(line);
    window.__solflareSaw?.(line);
  };
  const emit = () => {
    for (const listener of listeners) listener({ accounts: wallet.accounts });
  };

  /* The shape of a wire transaction, read as a wallet's window would show it: its version and its tables of addresses. */
  const compact = (bytes, at) => {
    let value = 0;
    let shift = 0;
    for (;;) {
      const byte = bytes[at++];
      if (byte === undefined) throw new Error("short");
      value |= (byte & 0x7f) << shift;
      if (!(byte & 0x80)) return [value, at];
      shift += 7;
    }
  };
  const shapeOf = (bytes) => {
    try {
      let [signatures, at] = compact(bytes, 0);
      at += signatures * 64;
      const versioned = (bytes[at] & 0x80) !== 0;
      const version = versioned ? bytes[at] & 0x7f : "legacy";
      if (versioned) at += 1;
      const required = bytes[at];
      at += 3;
      let keys;
      [keys, at] = compact(bytes, at);
      at += keys * 32 + 32;
      let instructions;
      [instructions, at] = compact(bytes, at);
      for (let i = 0; i < instructions; i += 1) {
        at += 1;
        let n;
        [n, at] = compact(bytes, at);
        at += n;
        [n, at] = compact(bytes, at);
        at += n;
      }
      let tables = 0;
      if (versioned) [tables] = compact(bytes, at);
      if (at > bytes.length) throw new Error("short");
      return { version, signers: required, keys, instructions, tables, size: bytes.length };
    } catch {
      return { version: "not a transaction", size: bytes.length };
    }
  };
  /* A window's answer, as Solflare's own code hands it on. */
  const answer = (how, yes) => {
    if (how === "close") return Promise.reject(undefined);
    if (how === "refuse") return Promise.reject(new Error(String({})));
    if (how === "words") return Promise.reject(new Error("User rejected the request."));
    if (how === "hang") return new Promise(() => {});
    return Promise.resolve().then(yes);
  };
  const stubAccount = () => stub?.accounts?.[0] ?? null;

  const features = {
    "standard:connect": {
      version: "1.0.0",
      // No argument, as Solflare's own: `silent` is never read.
      connect: async (...args) => {
        note({ ask: "connect", argument: args[0] ?? null, window: !account });
        if (!account) {
          const how = args[0]?.silent && mode.restore ? mode.restore : mode.connect;
          if (how === "hang") await new Promise((resolve, reject) => (pendingConnect = { resolve, reject }));
          else await answer(how, () => null);
          const { accounts } = await stub.features["standard:connect"].connect();
          const own = accounts[0];
          account = Object.freeze({ address: own.address, publicKey: own.publicKey, chains: CHAINS, features: ["solana:signAndSendTransaction", "solana:signTransaction", "solana:signMessage"] });
          emit();
        }
        return { accounts: wallet.accounts };
      },
    },
    "standard:disconnect": {
      version: "1.0.0",
      disconnect: async () => {
        account = null;
        await stub?.features["standard:disconnect"]?.disconnect?.();
        emit();
      },
    },
    "standard:events": { version: "1.0.0", on: (event, listener) => (listeners.add(listener), () => listeners.delete(listener)) },
    "solana:signAndSendTransaction": {
      version: "1.0.0",
      supportedTransactionVersions: ["legacy", 0],
      signAndSendTransaction: async () => {
        note({ ask: "signAndSendTransaction" });
        throw new Error("A stand never sends");
      },
    },
    "solana:signTransaction": {
      version: "1.0.0",
      supportedTransactionVersions: ["legacy", 0],
      signTransaction: async (...inputs) => {
        if (!account) throw new Error("not connected");
        const chains = new Set();
        for (const input of inputs) {
          if (input.account !== account) throw new Error("invalid account");
          if (input.chain) chains.add(input.chain);
        }
        if (chains.size > 1) throw new Error("conflicting chain");
        note({ ask: "signTransaction", windows: inputs.length ? 1 : 0, chain: [...chains][0] ?? null, transactions: inputs.map((input) => shapeOf(input.transaction)) });
        return answer(mode.sign, () => stub.features["solana:signTransaction"].signTransaction(...inputs.map((input) => ({ ...input, account: stubAccount() ?? input.account }))));
      },
    },
    "solana:signMessage": {
      version: "1.0.0",
      signMessage: async (...inputs) => {
        if (!account) throw new Error("not connected");
        for (const input of inputs) if (input.account !== account) throw new Error("invalid account");
        note({ ask: "signMessage", messages: inputs.length });
        return answer(mode.message, () => stub.features["solana:signMessage"].signMessage(...inputs.map((input) => ({ ...input, account: stubAccount() ?? input.account }))));
      },
    },
  };
  const wallet = {
    get version() {
      return "1.0.0";
    },
    get name() {
      return "Solflare";
    },
    get icon() {
      return icon;
    },
    get chains() {
      return CHAINS;
    },
    get accounts() {
      return account ? [account] : [];
    },
    get features() {
      return features;
    },
  };

  /* The stand's stub, shown as Solflare: its registration is caught on its way to the page. */
  const coat = (candidate) => {
    if (candidate?.name !== mode.wrap) return candidate;
    stub = candidate;
    return wallet;
  };
  const dispatch = window.dispatchEvent.bind(window);
  window.dispatchEvent = (event) => {
    if (event?.type === "wallet-standard:register-wallet" && typeof event.detail === "function") {
      const register = event.detail;
      return dispatch(new CustomEvent(event.type, { detail: (api) => register({ ...api, register: (...wallets) => api.register(...wallets.map(coat)) }) }));
    }
    return dispatch(event);
  };
  const listen = window.addEventListener.bind(window);
  window.addEventListener = (type, listener, ...rest) => {
    if (type !== "wallet-standard:app-ready" || typeof listener !== "function") return listen(type, listener, ...rest);
    return listen(type, (event) => listener({ ...event, type: event.type, detail: { ...event.detail, register: (...wallets) => event.detail.register(...wallets.map(coat)) } }), ...rest);
  };

  window.__solflare = {
    seen,
    mode,
    /** The person said «yes» in the window the page stopped waiting for: the account arrives, and the wallet says so. */
    approveLate: () => {
      pendingConnect?.resolve();
      pendingConnect = null;
    },
    /** The person closed that window. */
    closeLate: () => {
      pendingConnect?.reject(undefined);
      pendingConnect = null;
    },
    lock: () => ((account = null), emit()),
  };

  // The twin's own stub, for a stand that brings none: a «yes» hands the bytes back as they came.
  if (mode.base) {
    const own = { address: mode.address, publicKey: new Uint8Array(32), chains: ["solana:mainnet"], features: ["solana:signTransaction", "solana:signMessage"] };
    const base = {
      version: "1.0.0",
      name: mode.wrap,
      icon,
      chains: ["solana:mainnet"],
      accounts: [own],
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [own] }) },
        "standard:disconnect": { version: "1.0.0", disconnect: async () => undefined },
        "standard:events": { version: "1.0.0", on: () => () => {} },
        "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: async (...inputs) => inputs.map((input) => ({ signedTransaction: new Uint8Array(input.transaction) })) },
        "solana:signMessage": { version: "1.0.0", signMessage: async (...inputs) => inputs.map((input) => ({ signedMessage: input.message, signature: new Uint8Array(64) })) },
      },
    };
    window.addEventListener("wallet-standard:app-ready", (event) => event.detail.register(base));
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: (api) => api.register(base) }));
  }
}
