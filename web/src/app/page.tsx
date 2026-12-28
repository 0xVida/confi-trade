"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { Deployment } from "../lib/env.ts";
import {
  EXPLORER,
  GUIDE_STEPS,
  REFUSALS,
  START_RATE,
  Refused,
  ask,
  excerpt,
  linkClass,
  money,
  shortHex,
  type AuditState,
  type QuoteReqState,
  type QuoteState,
  type SettlementState,
} from "./desk-shared.ts";

function Amount(props: {
  label: string;
  currency: string;
  value: string;
  disabled?: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <span className="text-sm text-quiet">{props.label}</span>
      <span className="mt-1 flex items-baseline gap-2 border-b-2 border-line focus-within:border-seal">
        <input
          inputMode="numeric"
          value={props.disabled ? money(props.value) : props.value}
          disabled={props.disabled}
          onChange={(e) => props.onChange(e.target.value.replace(/\D/g, "").slice(0, 9))}
          className="w-full bg-transparent py-1 text-2xl font-semibold tabular-nums outline-none"
        />
        <span className="text-quiet">{props.currency}</span>
      </span>
    </label>
  );
}

function Button(props: { onClick: () => void; disabled: boolean; children: ReactNode; quiet?: boolean }) {
  return (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      className={`rounded-md px-4 py-2.5 text-sm font-semibold disabled:opacity-35 ${
        props.quiet ? "border border-line" : "bg-seal text-ground"
      }`}
    >
      {props.children}
    </button>
  );
}

export default function Page() {
  const [deployment, setDeployment] = useState<Deployment>();
  const [balances, setBalances] = useState<{ maker: string; taker: string }>();
  const [wanted, setWanted] = useState("100000");
  const [amountA, setAmountA] = useState("");
  const [amountB, setAmountB] = useState("");
  const [request, setRequest] = useState<QuoteReqState>();
  const [quote, setQuote] = useState<QuoteState>();
  const [settlement, setSettlement] = useState<SettlementState>();
  const [audit, setAudit] = useState<AuditState>();
  const [busy, setBusy] = useState<string>();
  const [refusal, setRefusal] = useState<string>();
  const [error, setError] = useState<string>();
  const [dark, setDark] = useState(false);
  const [showGuide, setShowGuide] = useState(true);
  const [popupOpen, setPopupOpen] = useState(true);

  const refreshBalances = () =>
    ask<{ maker: string; taker: string }>({ step: "balances" }).then(setBalances, () => {});

  useEffect(() => {
    ask<Deployment>({ step: "deployment" }).then(
      (d) => {
        setDeployment(d);
        refreshBalances();
      },
      (e: Error) => setError(e.message),
    );
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError(undefined);
    setRefusal(undefined);
    try {
      await action();
    } catch (e) {
      if (e instanceof Refused) setRefusal(e.message);
      else setError((e as Error).message);
    } finally {
      setBusy(undefined);
    }
  }

  const sendRequest = () =>
    run("The buyer is sealing a request", async () => {
      const sent = await ask<QuoteReqState>({ step: "request", amountA: wanted });
      setRequest(sent);
      setAmountA(sent.amountA);
      setAmountB(String(Math.max(1, Math.round(Number(sent.amountA) * START_RATE))));
    });
  const sendQuote = () =>
    run("The seller is signing leg A and posting the offer on Stellar", async () => {
      setQuote(await ask({ step: "quote", request: request!.envelope, amountA, amountB }));
    });
  const settle = (pay: string) =>
    run("Generating UltraHonk proof and asking Stellar to settle", async () => {
      setSettlement(
        await ask({ step: "settle", quote: quote!.envelope, requestId: request!.requestId, pay }),
      );
      refreshBalances();
    });
  const openLedger = () =>
    run("Re-fetching the settled tx and decrypting with the auditor's key", async () => {
      setAudit(await ask({ step: "audit", hash: settlement!.hash }));
    });
  const cancel = () =>
    run("The seller is cancelling the quote on Stellar", async () => {
      await ask({ step: "cancel", offerId: quote!.offerId });
      setQuote(undefined);
    });
  const restart = () => {
    setRequest(undefined);
    setQuote(undefined);
    setSettlement(undefined);
    setAudit(undefined);
    setRefusal(undefined);
    setError(undefined);
  };

  const short =
    quote && Number(quote.amountB) > 1
      ? String(Math.min(Number(quote.amountB) - 1, Math.max(1, Math.floor(Number(quote.amountB) * 0.9))))
      : undefined;
  const fxRate = (a: string, b: string) => {
    const na = Number(a);
    const nb = Number(b);
    if (!na || !nb) return undefined;
    return `${(nb / na).toFixed(4)} cEURC / cUSDC (1 cEURC ≈ ${(na / nb).toFixed(3)} cUSDC)`;
  };
  const open = quote && !settlement;
  const activeStep: 1 | 2 | 3 | 4 | 5 = audit ? 5 : settlement ? 4 : quote ? 3 : request ? 2 : 1;
  const guide = GUIDE_STEPS[activeStep];

  useEffect(() => {
    if (showGuide) setPopupOpen(true);
  }, [activeStep, showGuide]);

  const ring = (on: boolean) =>
    showGuide && on
      ? "rounded-lg ring-2 ring-seal ring-offset-4 ring-offset-ground transition-shadow"
      : "";

  const steps = [
    { n: 1, title: "Ask", sub: "off-chain" },
    { n: 2, title: "Quote", sub: "real tx" },
    { n: 3, title: "Settle", sub: "real tx" },
    { n: 4, title: "Audit", sub: "read-only" },
  ];

  return (
    <div className="mx-auto max-w-5xl overflow-x-clip px-4 pb-40 pt-4 sm:px-8 sm:pb-44 sm:pt-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-2.5">
          <span className="text-lg font-semibold">ConfiTrade</span>
          <span className="text-xs font-medium uppercase tracking-wide text-quiet">Testnet demo</span>
        </div>
        <div className="flex items-center gap-4 text-sm sm:gap-5">
          <button
            onClick={() => {
              const next = !(showGuide && popupOpen);
              setShowGuide(next);
              setPopupOpen(next);
            }}
            className={`text-quiet ${linkClass}`}
          >
            {showGuide && popupOpen ? "Hide guide" : "Show guide"}
          </button>
          <button onClick={() => setDark(!dark)} className={linkClass}>
            {dark ? "Light" : "Dark"}
          </button>
        </div>
      </header>

      <main>
        <h1 className="mt-6 text-2xl font-semibold leading-[1.1] tracking-tight sm:mt-8 sm:text-4xl">
          Swap confidential tokens atomically, with amounts hidden
        </h1>
        <p className="mt-2.5 text-sm text-quiet sm:text-base">
          The buyer asks and the seller answers privately. Then both sides move in a single Stellar
          transaction, or neither does.
        </p>
        <p className="mt-3 border-l-2 border-line pl-3 text-xs text-quiet sm:text-sm">
          <strong className="font-semibold text-ink">Live Stellar Testnet · Zero-setup demo.</strong>{" "}
          You play both desks with test tokens (not Circle USDC/EURC) so no wallet is needed. The
          server signs and pays testnet fees. In production, each desk proves and signs on its own
          device.
        </p>

        <ol className="mt-5 grid grid-cols-2 gap-3 border-y border-line py-3 sm:grid-cols-4 sm:gap-4">
          {steps.map((s) => {
            const done = activeStep > s.n;
            const current = activeStep === s.n;
            return (
              <li
                key={s.n}
                className={
                  current
                    ? "border-b-2 border-seal pb-1.5 text-seal"
                    : done
                      ? "pb-1.5 text-ink"
                      : "pb-1.5 text-quiet"
                }
              >
                <span className="text-sm font-semibold tabular-nums">
                  {s.n}. {s.title} {done ? "✓" : ""}
                </span>
                <span className="block text-xs text-quiet sm:ml-2 sm:inline">({s.sub})</span>
              </li>
            );
          })}
        </ol>

        <div className="mt-6 grid gap-6 md:grid-cols-2 md:gap-8">
          <section className={`p-4 ${ring(activeStep === 1 || activeStep === 3)}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-xl font-semibold">Buyer (you)</h2>
              {deployment && (
                <a
                  href={`${EXPLORER}/account/${deployment.taker}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`font-mono text-xs text-quiet ${linkClass}`}
                  title={deployment.taker}
                >
                  {deployment.taker.slice(0, 6)}…{deployment.taker.slice(-4)} ↗
                </a>
              )}
            </div>
            {balances && (
              <p className="mt-1 text-xs text-quiet tabular-nums">
                Spendable: <strong className="text-ink">{money(balances.taker)} cEURC</strong>
              </p>
            )}
            <p className="mt-1 text-sm text-quiet">
              {!request
                ? "Enter how much cUSDC you want to buy and seal the request."
                : !quote
                  ? "Request sealed. Waiting for the seller's quote."
                  : !settlement
                    ? "Quote verified on Stellar. Test an underpayment or accept and pay."
                    : "Trade settled atomically on Stellar."}
            </p>
            <div className="mt-6">
              <Amount
                label="Wants to buy"
                currency="cUSDC"
                value={wanted}
                disabled={!!request}
                onChange={setWanted}
              />
            </div>
            {!request && (
              <div className="mt-6">
                <Button onClick={sendRequest} disabled={!deployment || !!busy || !+wanted}>
                  Ask for a quote
                </Button>
                <p className="mt-2 text-xs text-quiet">Creates an off-chain sealed envelope</p>
              </div>
            )}
            {request && !quote && (
              <p className="mt-6 text-sm text-quiet">Sealed and sent. Waiting for the seller.</p>
            )}
            {quote && (
              <>
                <p className="mt-6 text-sm text-quiet">The seller&rsquo;s quote</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">
                  {money(quote.amountA)} cUSDC for {money(quote.amountB)} cEURC
                </p>
                {fxRate(quote.amountA, quote.amountB) && (
                  <p className="mt-0.5 text-xs text-quiet tabular-nums">
                    Implied rate: {fxRate(quote.amountA, quote.amountB)}
                  </p>
                )}
                <p className="mt-1 text-sm text-quiet">
                  {settlement
                    ? "Locked on Stellar. Accepted and paid."
                    : `Locked on Stellar. Expires at ${new Date(quote.expiry * 1000).toLocaleTimeString()}.`}
                </p>
                {open && (
                  <div className="mt-6">
                    <div className="flex flex-wrap gap-3">
                      <Button onClick={() => settle(quote.amountB)} disabled={!!busy}>
                        Accept and pay
                      </Button>
                      {short && (
                        <Button quiet onClick={() => settle(short)} disabled={!!busy}>
                          Test underpay ({money(short)})
                        </Button>
                      )}
                    </div>
                    <p className="mt-2 text-xs text-quiet">
                      Accept sends a real atomic swap tx · Test underpay submits a valid proof for a smaller sum
                    </p>
                  </div>
                )}
              </>
            )}
          </section>

          <section
            className={`border-t border-line pt-8 p-4 md:border-t-0 md:border-l md:pt-4 md:pl-8 ${request ? "" : "opacity-60"} ${ring(activeStep === 2)}`}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-xl font-semibold">Seller (you)</h2>
              {deployment && (
                <a
                  href={`${EXPLORER}/account/${deployment.maker}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`font-mono text-xs text-quiet ${linkClass}`}
                  title={deployment.maker}
                >
                  {deployment.maker.slice(0, 6)}…{deployment.maker.slice(-4)} ↗
                </a>
              )}
            </div>
            {balances && (
              <p className="mt-1 text-xs text-quiet tabular-nums">
                Spendable: <strong className="text-ink">{money(balances.maker)} cUSDC</strong>
              </p>
            )}
            <p className="mt-1 text-sm text-quiet">
              Pulls sealed requests addressed to its viewing key, clicks once to post the offer and
              pre-authorize leg A, then can go offline.
            </p>
            {!request ? (
              <p className="mt-6 text-lg font-medium text-quiet">
                Inbox empty. Waiting for requests encrypted to this seller&rsquo;s viewing key.
              </p>
            ) : (
              <>
                <p className="mt-5 text-sm">
                  The buyer wants <strong>{money(request.amountA)} cUSDC</strong>.
                </p>
                <div className="mt-4 space-y-5">
                  <Amount label="Sells" currency="cUSDC" value={amountA} disabled={!!quote} onChange={setAmountA} />
                  <Amount label="For" currency="cEURC" value={amountB} disabled={!!quote} onChange={setAmountB} />
                </div>
                {fxRate(amountA, amountB) && (
                  <p className="mt-2 text-xs text-quiet tabular-nums">
                    Rate: {fxRate(amountA, amountB)}
                  </p>
                )}
                <div className="mt-6 flex flex-wrap items-center gap-4">
                  {quote ? (
                    <>
                      <span className="text-sm">
                        Quote {quote.offerId} signed ·{" "}
                        <a
                          className={linkClass}
                          href={`${EXPLORER}/tx/${quote.hash}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          View tx ↗
                        </a>
                      </span>
                      {open && (
                        <button onClick={cancel} disabled={!!busy} className={`text-sm text-quiet ${linkClass}`}>
                          Cancel quote
                        </button>
                      )}
                    </>
                  ) : (
                    <div>
                      <Button onClick={sendQuote} disabled={!!busy || !+amountA || !+amountB}>
                        Send quote
                      </Button>
                      <p className="mt-2 text-xs text-quiet">Posts real testnet tx</p>
                    </div>
                  )}
                </div>
                {quote && (
                  <p className="mt-3 text-xs font-medium text-seal">
                    Signed · Seller can go offline now
                  </p>
                )}
              </>
            )}
          </section>
        </div>

        {(busy || error || refusal) && (
          <div aria-live="polite" className="mt-8">
            {busy && (
              <p className="animate-pulse text-sm text-quiet motion-reduce:animate-none">
                {busy}&hellip; Usually a few seconds.
              </p>
            )}
            {refusal && (
              <div role="status" className="border-l-4 border-stop pl-4 py-1">
                <p className="text-sm font-semibold text-stop">Refused before settlement</p>
                <p className="mt-0.5 text-sm text-ink">{REFUSALS[refusal] ?? refusal}</p>
              </div>
            )}
            {error && (
              <p role="alert" className="border-l-4 border-stop pl-4 text-sm">
                Something broke before the contract was asked: {error}
              </p>
            )}
          </div>
        )}

        <section className="mt-7 border-t border-line pt-6">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4">
            <div>
              <h2 className="text-lg font-semibold">
                {settlement ? (
                  <>
                    On-chain record ·{" "}
                    <a
                      className={`font-mono text-base font-normal ${linkClass}`}
                      href={`${EXPLORER}/tx/${settlement.hash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      tx {settlement.hash.slice(0, 10)} ↗
                    </a>
                    <span className="ml-2 text-sm font-normal text-quiet">
                      · Proof took {(settlement.proofMs / 1000).toFixed(1)}s
                    </span>
                  </>
                ) : (
                  "Public & Auditor view"
                )}
              </h2>
            </div>
            {request && (
              <Button quiet onClick={restart} disabled={!!busy}>
                New trade
              </Button>
            )}
          </div>

          <div className="grid gap-6 md:grid-cols-2 md:gap-8">
            <div className={`p-3 ${ring(activeStep === 2 || activeStep === 5)}`}>
              <p className="text-sm font-semibold uppercase tracking-wide text-quiet">
                {settlement
                  ? "What everyone on Stellar sees (On-chain)"
                  : "What the relay sees (Off-chain)"}
              </p>
              {!request && (
                <p className="mt-3 text-sm text-quiet">Waiting for the buyer&rsquo;s sealed request.</p>
              )}
              {request && !settlement && (
                <div className="mt-3 space-y-4">
                  <div>
                    <p className="text-xs text-quiet">
                      Buyer&rsquo;s sealed request (encrypted to seller&rsquo;s viewing key)
                    </p>
                    <p className="mt-1 break-all font-mono text-xs">{excerpt(request.envelope)}</p>
                  </div>
                  {quote && (
                    <div>
                      <p className="text-xs text-quiet">
                        Seller&rsquo;s sealed quote (encrypted to buyer&rsquo;s viewing key)
                      </p>
                      <p className="mt-1 break-all font-mono text-xs">{excerpt(quote.envelope)}</p>
                    </div>
                  )}
                  <p className="text-xs text-quiet">
                    Carried by an untrusted off-chain relay (or optionally posted on-chain as
                    ciphertext if you want zero relay).
                  </p>
                </div>
              )}
              {settlement && (
                <div className="mt-3 space-y-4">
                  <div>
                    <p className="text-xs text-quiet">Seller → Buyer (cUSDC commitment)</p>
                    <p className="mt-1 font-mono text-xs break-all" title={settlement.commitmentA}>
                      {shortHex(settlement.commitmentA)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-quiet">Buyer → Seller (cEURC commitment)</p>
                    <p className="mt-1 font-mono text-xs break-all" title={settlement.commitmentB}>
                      {shortHex(settlement.commitmentB)}
                    </p>
                  </div>
                  <p className="text-xs text-quiet">
                    No plaintext amounts are written to Stellar, only opaque commitments and an
                    auditor-decryptable ciphertext.
                  </p>
                </div>
              )}
            </div>

            <div className={`border-t border-line pt-6 p-3 md:border-t-0 md:border-l md:pt-3 md:pl-8 ${ring(activeStep === 4 || activeStep === 5)}`}>
              <p className="text-sm font-semibold uppercase tracking-wide text-quiet">
                What the auditor sees (Same tx)
              </p>
              {!settlement && (
                <p className="mt-3 text-sm text-quiet">
                  {request
                    ? "Cannot open sealed request or quote envelopes, only settled ledger transactions."
                    : "Waiting for a settled transaction."}
                </p>
              )}
              {settlement && !audit && (
                <div className="mt-3">
                  <Button onClick={openLedger} disabled={!!busy}>
                    Open with auditor&rsquo;s key
                  </Button>
                  <p className="mt-2 text-xs text-quiet">
                    Re-fetches tx {settlement.hash.slice(0, 10)} from Stellar Testnet and decrypts it directly, without reading the form above.
                  </p>
                </div>
              )}
              {settlement && audit && (
                <div className="mt-3 space-y-4">
                  <div>
                    <p className="text-xs text-quiet">Seller → Buyer</p>
                    <p className="mt-0.5 text-2xl font-semibold tabular-nums text-seal">
                      {money(audit.amountA)} cUSDC
                    </p>
                    <p className="font-mono text-xs text-quiet">{shortHex(settlement.commitmentA)}</p>
                  </div>
                  <div>
                    <p className="text-xs text-quiet">Buyer → Seller</p>
                    <p className="mt-0.5 text-2xl font-semibold tabular-nums text-seal">
                      {money(audit.amountB)} cEURC
                    </p>
                    <p className="font-mono text-xs text-quiet">{shortHex(settlement.commitmentB)}</p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      </main>

      {deployment && (
        <footer className="mt-16 flex flex-wrap gap-x-6 gap-y-2 border-t border-line pt-5 text-xs text-quiet">
          <a className={linkClass} href={`${EXPLORER}/contract/${deployment.trade}`} target="_blank" rel="noopener noreferrer">
            ConfiTrade contract ↗
          </a>
          <a className={linkClass} href={`${EXPLORER}/contract/${deployment.tokenA}`} target="_blank" rel="noopener noreferrer">
            Confidential USDC ↗
          </a>
          <a className={linkClass} href={`${EXPLORER}/contract/${deployment.tokenB}`} target="_blank" rel="noopener noreferrer">
            Confidential EURC ↗
          </a>
          <span>Stellar Testnet only · Mock test tokens (not real Circle USDC/EURC) · Demo server pays testnet fees.</span>
        </footer>
      )}

      {showGuide && popupOpen && (
        <aside
          aria-live="polite"
          className="fixed inset-x-3 bottom-3 z-30 mx-auto max-w-3xl rounded-xl border-2 border-seal bg-ground px-4 py-3.5 shadow-xl sm:inset-x-6 sm:bottom-5 sm:px-5"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <span className="text-xs font-semibold uppercase tracking-wide text-seal">
                  {guide.badge}
                </span>
                <span className="text-sm font-semibold text-ink">{guide.title}</span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-quiet sm:text-sm">{guide.body}</p>
            </div>
            <button
              onClick={() => setPopupOpen(false)}
              aria-label="Close guide popup"
              className="shrink-0 rounded px-1.5 py-0.5 text-sm text-quiet hover:text-ink"
            >
              ✕
            </button>
          </div>

          {activeStep === 2 && request && (
            <div className="mt-2.5 border-t border-line pt-2 text-xs">
              <span className="text-quiet">Off-chain sealed request: </span>
              <span className="break-all font-mono text-ink">{excerpt(request.envelope)}</span>
            </div>
          )}

          {activeStep === 4 && settlement && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-2.5">
              <div className="font-mono text-xs text-quiet">
                <span>cUSDC: {shortHex(settlement.commitmentA)}</span>
                <span className="mx-2">·</span>
                <span>cEURC: {shortHex(settlement.commitmentB)}</span>
              </div>
              <Button onClick={openLedger} disabled={!!busy}>
                Open with auditor&rsquo;s key
              </Button>
            </div>
          )}

          {activeStep === 5 && settlement && audit && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-2.5 text-xs">
              <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <span className="font-semibold tabular-nums text-seal">
                  Auditor sees: {money(audit.amountA)} cUSDC ↔ {money(audit.amountB)} cEURC
                </span>
                <span className="font-mono text-quiet">
                  Public sees: {shortHex(settlement.commitmentA)} / {shortHex(settlement.commitmentB)}
                </span>
              </div>
              <button onClick={restart} disabled={!!busy} className={`text-quiet ${linkClass}`}>
                New trade
              </button>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
