import React, { useCallback, useEffect, useMemo, useState, type ChangeEvent } from "react";
import { createPublicClient, createWalletClient, custom, formatUnits, http, keccak256, parseUnits, type Address, type Hash } from "viem";
import { hardhat, sepolia } from "viem/chains";
import { createRoot } from "react-dom/client";
import "./style.css";
import "./overrides.css";
import { addresses, poolAbi, registryWriteAbi, tokenAbi } from "./contracts";
import { isChain, isHardhatChain, normalizeChainId } from "./wallet";
import { evaluateLive, genlayerConfig, type LoanRequest, type RiskAssessment } from "./genlayer";
import { computePayloadHash, deriveDecisionId } from "./authorization";

type EthereumProvider = { request(args: { method: string; params?: unknown[] }): Promise<unknown>; on?: (event: string, listener: (...args: unknown[]) => void) => void; removeListener?: (event: string, listener: (...args: unknown[]) => void) => void };
declare global { interface Window { ethereum?: EthereumProvider } }
type Tx = { hash: Hash; label: string; state: "pending" | "confirmed" };
type Position = { supplied: bigint; collateral: bigint; debt: bigint; liquidity: bigint; factor: bigint; balance: bigint };
type Section = "Overview" | "Lending" | "Borrowing" | "Transactions" | "Decision history" | "Settings";

const localNetwork = import.meta.env.VITE_EVM_NETWORK === "local";
const activeChain = localNetwork ? hardhat : sepolia;
const activeNetworkName = localNetwork ? "Hardhat Local" : "Sepolia";
const publicClient = createPublicClient({ chain: activeChain, transport: http(import.meta.env.VITE_EVM_RPC_URL || (localNetwork ? "http://127.0.0.1:8545" : "https://ethereum-sepolia-rpc.publicnode.com")) });
const sections: Section[] = ["Overview", "Lending", "Borrowing", "Transactions", "Decision history", "Settings"];
const short = (value: string) => `${value.slice(0, 6)}…${value.slice(-4)}`;
const money = (value: bigint) => Number(formatUnits(value, 18)).toLocaleString(undefined, { maximumFractionDigits: 4 });
const messageOf = (error: unknown) => error instanceof Error ? error.message : "Wallet request failed.";

function App() {
  const [account, setAccount] = useState<Address>();
  const [chainId, setChainId] = useState<number>();
  const [active, setActive] = useState<Section>("Overview");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [amount, setAmount] = useState("");
  const [borrowAmount, setBorrowAmount] = useState("");
  const [requestId, setRequestId] = useState("");
  const [decision, setDecision] = useState<"idle" | "pending" | "review" | "approved" | "rejected" | "failed">("idle");
  const [assessment, setAssessment] = useState<RiskAssessment>();
  const [data, setData] = useState<Position>({ supplied: 0n, collateral: 0n, debt: 0n, liquidity: 0n, factor: 7500n, balance: 0n });
  const configured = Boolean(addresses.pool && addresses.token && addresses.registry);
  const wallet = useMemo(() => window.ethereum && account ? createWalletClient({ chain: activeChain, account, transport: custom(window.ethereum) }) : undefined, [account]);

  const setWalletState = useCallback((nextAccount?: string, nextChain?: unknown) => {
    setAccount(nextAccount ? nextAccount as Address : undefined);
    if (nextChain !== undefined) {
      const normalized = normalizeChainId(nextChain);
      setChainId(normalized);
      console.debug("[NexusFi wallet] chain state", { raw: nextChain, normalized });
    }
  }, []);

  const connect = useCallback(async () => {
    if (!window.ethereum) { setNotice("MetaMask was not detected. Install or unlock MetaMask, then reload this page."); return; }
    try {
      console.debug("[NexusFi wallet] requesting account access");
      const accounts = await window.ethereum.request({ method: "eth_requestAccounts" }) as string[];
      const currentChain = await window.ethereum.request({ method: "eth_chainId" });
      console.debug("[NexusFi wallet] connection response", { accountCount: accounts.length, accounts, rawChainId: currentChain, chainId: normalizeChainId(currentChain) });
      if (accounts.length === 0) { setWalletState(); setNotice("MetaMask returned no accounts. Unlock it and select an account."); return; }
      setWalletState(accounts[0], currentChain); setNotice(isChain(currentChain, activeChain.id) ? `Wallet connected to ${activeNetworkName}.` : `Wallet connected, but switch to ${activeNetworkName} (chain ${activeChain.id}). Current chain: ${normalizeChainId(currentChain) ?? "unknown"}.`);
    } catch (error) { setNotice(messageOf(error).includes("4001") ? "Connection was rejected in MetaMask." : messageOf(error)); }
  }, [setWalletState]);

  useEffect(() => {
    const provider = window.ethereum;
    if (!provider) { setNotice("MetaMask is not available. You can inspect the dashboard, but wallet actions are disabled."); return; }
    const initialize = async () => {
      try {
        const [accounts, currentChain] = await Promise.all([provider.request({ method: "eth_accounts" }) as Promise<string[]>, provider.request({ method: "eth_chainId" })]);
        console.debug("[NexusFi wallet] initial provider state", { providerDetected: true, accountCount: accounts.length, accounts, rawChainId: currentChain, chainId: normalizeChainId(currentChain) });
        setWalletState(accounts[0], currentChain);
      } catch (error) { setNotice(`Unable to read MetaMask state: ${messageOf(error)}`); }
    };
    const accountsChanged = (...args: unknown[]) => { const accounts = Array.isArray(args[0]) ? args[0] as string[] : []; console.debug("[NexusFi wallet] accountsChanged", { accountCount: accounts.length, accounts }); setAccount(accounts[0] as Address | undefined); setNotice(accounts[0] ? "Active MetaMask account changed." : "MetaMask is disconnected from this site. Click Connect Wallet after selecting an account."); };
    const chainChanged = (...args: unknown[]) => { const nextChain = args[0]; const normalized = normalizeChainId(nextChain); console.debug("[NexusFi wallet] chainChanged", { rawChainId: nextChain, chainId: normalized }); setChainId(normalized); setNotice(isChain(nextChain, activeChain.id) ? `Connected to ${activeNetworkName}.` : `Wrong network. Current chain is ${normalized ?? "unknown"}; expected ${activeNetworkName} (${activeChain.id}).`); };
    void initialize(); provider.on?.("accountsChanged", accountsChanged); provider.on?.("chainChanged", chainChanged);
    return () => { provider.removeListener?.("accountsChanged", accountsChanged); provider.removeListener?.("chainChanged", chainChanged); };
  }, [setWalletState]);

  const readState = useCallback(async () => {
    if (!account || !configured) return;
    const [supplied, collateral, debt, totalSupplied, totalBorrowed, factor, balance] = await Promise.all([
      publicClient.readContract({ address: addresses.pool, abi: poolAbi, functionName: "supplied", args: [account] }), publicClient.readContract({ address: addresses.pool, abi: poolAbi, functionName: "collateral", args: [account] }), publicClient.readContract({ address: addresses.pool, abi: poolAbi, functionName: "debt", args: [account] }), publicClient.readContract({ address: addresses.pool, abi: poolAbi, functionName: "totalSupplied" }), publicClient.readContract({ address: addresses.pool, abi: poolAbi, functionName: "totalBorrowed" }), publicClient.readContract({ address: addresses.pool, abi: poolAbi, functionName: "collateralFactorBps" }), publicClient.readContract({ address: addresses.token, abi: tokenAbi, functionName: "balanceOf", args: [account] })
    ]);
    console.debug("[NexusFi token] balanceOf", { account, token: addresses.token, balance: (balance as bigint).toString() });
    setData({ supplied: supplied as bigint, collateral: collateral as bigint, debt: debt as bigint, liquidity: (totalSupplied as bigint) - (totalBorrowed as bigint), factor: factor as bigint, balance: balance as bigint });
  }, [account, configured]);
  useEffect(() => { readState().catch((error: unknown) => setNotice(`Unable to read protocol state: ${messageOf(error)}`)); }, [readState, refresh]);

  const send = async (label: string, fn: () => Promise<Hash>) => {
    if (!wallet) { setNotice("Connect MetaMask before submitting a transaction."); return; }
    if (chainId !== activeChain.id) { setNotice(`Switch MetaMask to ${activeNetworkName} (chain ${activeChain.id}) before submitting a transaction.`); return; }
    try { setNotice(`${label} awaiting MetaMask confirmation…`); const hash = await fn(); setTxs((items: Tx[]) => [{ hash, label, state: "pending" }, ...items]); setNotice(`${label} submitted. Waiting for confirmation…`); await publicClient.waitForTransactionReceipt({ hash }); setTxs((items: Tx[]) => items.map((item: Tx) => item.hash === hash ? { ...item, state: "confirmed" } : item)); setNotice(`${label} confirmed.`); setRefresh((value: number) => value + 1); } catch (error) { setNotice(`${label} failed: ${messageOf(error)}`); }
  };
  const writeWithEstimate = async (request: { address: Address; abi: typeof poolAbi | typeof tokenAbi | typeof registryWriteAbi; functionName: string; args: readonly unknown[] }) => {
    if (!wallet || !account) throw new Error("Connect MetaMask before submitting a transaction.");
    const estimated = await publicClient.estimateContractGas({ ...request, account } as never);
    // Use the node's estimate plus a proportional buffer. This avoids the
    // 21,000,000 default that exceeds Hardhat's 16,777,216 transaction cap.
    const gas = estimated + estimated / 5n;
    console.debug("[NexusFi tx] gas estimate", { functionName: request.functionName, estimated: estimated.toString(), gas: gas.toString() });
    return wallet.writeContract({ ...request, account, gas } as never);
  };
  const action = (name: "supply" | "withdraw" | "addCollateral" | "withdrawCollateral" | "repay" | "borrow", value: bigint) => send(name, () => writeWithEstimate({ address: addresses.pool, abi: poolAbi, functionName: name, args: name === "borrow" ? [requestId as `0x${string}`, value] : [value] }));
  const approve = (value: bigint) => send("approve", () => writeWithEstimate({ address: addresses.token, abi: tokenAbi, functionName: "approve", args: [addresses.pool, value] }));
  const localFaucet = () => { if (chainId !== 31337 || import.meta.env.VITE_ENABLE_LOCAL_FAUCET !== "true" || !account) { setNotice("The test-token faucet is disabled outside local Hardhat development."); return; } void send("local test-token faucet", () => writeWithEstimate({ address: addresses.token, abi: tokenAbi, functionName: "mint", args: [account, parseUnits("1000", 18)] })); };
  const evaluate = async () => { try {
    if (!account || !wallet || chainId !== activeChain.id) throw new Error(`Connect an account to ${activeNetworkName} (chain ${activeChain.id}) before requesting an authorization.`);
    const requested = parseUnits(borrowAmount || "0", 18); const id = keccak256(new TextEncoder().encode(`${account}:${borrowAmount}:${Date.now()}`) as Uint8Array); setRequestId(id); setDecision("pending");
    if (requested === 0n) { setDecision("rejected"); setNotice("A positive borrowing amount is required."); return; }
    if (genlayerConfig.mode === "live") {
      const request: LoanRequest = { request_id: id, borrower: account, asset: addresses.token, pool: addresses.pool, collateral_value: data.collateral, requested_amount: requested, liquidity: data.liquidity, policy_version: 2n, max_ltv_bps: data.factor, expires_at: BigInt(Math.floor(Date.now() / 1000) + 3600) };
      setNotice("Submitting to the server-side Studionet evaluator and EVM relayer…");
      const live = await evaluateLive(request);
      setAssessment(live.decision.assessment);
      setTxs((items: Tx[]) => [{ hash: live.registryTransactionHash, label: "DecisionRegistry relayer registration", state: "confirmed" }, ...items]);
      if (live.decision.status !== "APPROVED") { setDecision(live.decision.status === "REQUIRES_REVIEW" ? "review" : "rejected"); setNotice(`GenLayer ${live.decision.status} recorded on DecisionRegistry: ${live.decision.reason}`); return; }
      setDecision("approved"); setNotice(`GenLayer approval finalized and registered on EVM (${live.registryTransactionHash}). Borrow is now enabled.`); return;
    }
    if (!localNetwork) throw new Error("Local test authorization requires VITE_EVM_NETWORK=local and Hardhat Local.");
    if (data.collateral === 0n || requested * 10000n > data.collateral * data.factor) { setDecision("rejected"); setNotice("Local evaluation rejected: amount exceeds the deterministic collateral policy."); return; }
    setNotice("LOCAL TEST MODE: confirming the bounded local authorization…");
    const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 3600); const base = { requestId: id, borrower: account, asset: addresses.token, lendingPool: addresses.pool, policyVersion: 1n, maxAmount: requested, maxLtvBps: data.factor, expiresAt, status: 1 }; const decisionId = deriveDecisionId(base); const payloadHash = computePayloadHash({ ...base, decisionId });
    const hash = await writeWithEstimate({ address: addresses.registry, abi: registryWriteAbi, functionName: "record", args: [{ borrower: account, asset: addresses.token, lendingPool: addresses.pool, requestId: id, decisionId, policyVersion: 1n, maxAmount: requested, maxLtvBps: data.factor, expiresAt, payloadHash, status: 1 }] });
    setTxs((items: Tx[]) => [{ hash, label: "local decision authorization", state: "pending" }, ...items]); await publicClient.waitForTransactionReceipt({ hash }); setTxs((items: Tx[]) => items.map((item: Tx) => item.hash === hash ? { ...item, state: "confirmed" } : item)); setDecision("approved"); setNotice("Local authorization confirmed on DecisionRegistry. Borrow is now enabled.");
  } catch (error) { setDecision("failed"); setNotice(`${genlayerConfig.mode === "live" ? "GenLayer evaluation/registration" : "Local evaluation/authorization"} failed: ${messageOf(error)}`); } };
  const ltvBps = data.collateral > 0n ? (data.debt * 10000n) / data.collateral : 0n; const ltv = Number(ltvBps) * 0.01; const maxDebt = (data.collateral * data.factor) / 10000n; const capacity = maxDebt > data.debt ? maxDebt - data.debt : 0n;

  return <div className="shell"><Sidebar active={active} account={account} chainId={chainId} onNavigate={setActive}/><main><header><div><p className="eyebrow">PROTOCOL OVERVIEW</p><h1>{account ? `Welcome back, ${short(account)}` : "Your financial position"}</h1><p className="muted">Single-asset lending on NexusFi</p></div>{account ? <button className="wallet" onClick={() => { setAccount(undefined); setNotice("Wallet disconnected from the application. MetaMask remains unchanged."); }}>{short(account)} <b>Disconnect</b></button> : <button className="wallet primary" onClick={connect}>Connect wallet</button>}</header>{chainId && chainId !== activeChain.id && <div className="warning">Wrong network — switch MetaMask to {activeNetworkName}, chain {activeChain.id}.</div>}{notice && <div className="notice">{notice}</div>}<section className="hero"><div><p className="eyebrow">WALLET TOKEN BALANCE</p><strong>{money(data.balance)} nUSD</strong><p className="positive">Read from {addresses.token || "unconfigured token"}</p></div><div className="decision"><span className="dot"/> GenLayer decision layer <b>{genlayerConfig.mode === "live" ? (genlayerConfig.evaluator ? "Configured" : "Server-managed Studionet") : "Local adapter only"}</b></div></section>{import.meta.env.VITE_ASSESSMENT_DEMO === "true" && <AssessmentDemo account={account}/>}{active === "Overview" && <Overview data={data} ltv={ltv} capacity={capacity} faucet={localFaucet}/>} {active === "Lending" && <Lending amount={amount} setAmount={setAmount} approve={approve} action={action}/>} {active === "Borrowing" && <Borrowing account={account} amount={borrowAmount} setAmount={setBorrowAmount} requestId={requestId} decision={decision} assessment={assessment} evaluate={evaluate} action={action}/>} {active === "Transactions" && <Transactions txs={txs}/>} {active === "Decision history" && <DecisionHistory requestId={requestId} decision={decision} assessment={assessment}/>} {active === "Settings" && <Settings configured={configured} chainId={chainId}/>}</main></div>;
}

function Sidebar({ active, account, chainId, onNavigate }: { active: Section; account?: Address; chainId?: number; onNavigate: (section: Section) => void }) { return <aside><div className="brand"><span>N</span><div>NexusFi<small>GENLAYER PROTOCOL</small></div></div><nav>{sections.map((section) => <button className={active === section ? "active" : ""} onClick={() => onNavigate(section)} key={section}>{section}{section === "Decision history" && <em>3</em>}</button>)}</nav><div className="network"><i className={account && chainId === activeChain.id ? "online" : ""}/>{account ? short(account) : "Wallet disconnected"}<small>{chainId === activeChain.id ? `${activeNetworkName} · ${activeChain.id}` : chainId ? `Wrong network · ${chainId}` : "Connect to continue"}</small></div></aside>; }
function Card({ title, value, note }: { title: string; value: string; note: string }) { return <div className="card"><p>{title}</p><h2>{value}</h2><small>{note}</small></div>; }
function Overview({ data, ltv, capacity, faucet }: { data: Position; ltv: number; capacity: bigint; faucet: () => void }) { return <><div className="grid"><Card title="Wallet balance" value={`${money(data.balance)} nUSD`} note="MockERC20 balanceOf"/><Card title="Supplied" value={`$${money(data.supplied)}`} note="Wallet-connected state"/><Card title="Collateral" value={`$${money(data.collateral)}`} note={`Current LTV ${ltv.toFixed(2)}%`}/><Card title="Outstanding debt" value={`$${money(data.debt)}`} note={`Capacity $${money(capacity)}`}/><Card title="Pool liquidity" value={`$${money(data.liquidity)}`} note="Supplied minus borrowed"/></div><section className="panel"><div className="panelHead"><div><p className="eyebrow">OVERVIEW</p><h2>Protocol position</h2></div><span className="pill">Live contract reads</span></div><p className="muted">Use Lending to manage deposits and collateral, or Borrowing to request a bounded evaluation.</p>{import.meta.env.VITE_ENABLE_LOCAL_FAUCET === "true" && <button className="outline" onClick={faucet}>Get 1,000 local nUSD</button>}</section></>; }
function Lending({ amount, setAmount, approve, action }: { amount: string; setAmount: (value: string) => void; approve: (value: bigint) => void; action: (name: "supply" | "withdraw" | "addCollateral" | "withdrawCollateral" | "repay" | "borrow", value: bigint) => void }) { const value = () => parseUnits(amount || "0", 18); return <section className="panel"><div className="panelHead"><div><p className="eyebrow">LENDING DESK</p><h2>Manage your position</h2></div><span className="pill">Single-asset MVP</span></div><div className="forms"><Form title="Supply" value={amount} setValue={setAmount} approve={() => approve(value())} action={() => action("supply", value())}/><Form title="Collateral" value={amount} setValue={setAmount} approve={() => approve(value())} action={() => action("addCollateral", value())}/><Form title="Withdraw" value={amount} setValue={setAmount} action={() => action("withdraw", value())}/><Form title="Withdraw collateral" value={amount} setValue={setAmount} action={() => action("withdrawCollateral", value())}/><Form title="Repay" value={amount} setValue={setAmount} action={() => action("repay", value())}/></div></section>; }
function Form({ title, value, setValue, approve, action }: { title: string; value: string; setValue: (value: string) => void; approve?: () => void; action: () => void }) { return <div className="actionCard"><b>{title}</b><input value={value} onChange={(event: ChangeEvent<HTMLInputElement>) => setValue(event.target.value)} placeholder="0.00"/>{approve && <button className="outline" onClick={approve}>Approve</button>}<button className="action" onClick={action}>{title}</button></div>; }
function Borrowing({ account, amount, setAmount, requestId, decision, assessment, evaluate, action }: { account?: Address; amount: string; setAmount: (value: string) => void; requestId: string; decision: string; assessment?: RiskAssessment; evaluate: () => void; action: (name: "borrow", value: bigint) => void }) { const live = genlayerConfig.mode === "live"; return <section className="panel"><div className="panelHead"><div><p className="eyebrow">BORROW REQUEST</p><h2>Request a bounded evaluation</h2></div><span className={`status ${decision}`}>{decision}</span></div><div className="borrowRow"><input value={amount} onChange={(event: ChangeEvent<HTMLInputElement>) => setAmount(event.target.value)} placeholder="Amount in nUSD"/><button className="outline" onClick={evaluate} disabled={!account}>{live ? "Submit to GenLayer" : "Evaluate locally"}</button>{decision === "approved" && <button className="action" onClick={() => action("borrow", parseUnits(amount || "0", 18))}>Borrow approved amount</button>}</div>{requestId && <small className="muted">Request {short(requestId)} · {live ? `${genlayerConfig.network} consensus + EVM registry` : "LOCAL TEST MODE"}</small>}{assessment && <AssessmentDetails assessment={assessment}/>}<p className="muted">{live ? "The server validates finalization and hashes, records the decision, and responds only after the EVM receipt succeeds." : "Local adapter only. This is not GenLayer consensus."}</p></section>; }
function AssessmentDetails({ assessment }: { assessment: RiskAssessment }) {
  return <div className="panel assessment-details" data-testid="assessment-details">
    <p className="eyebrow">VALIDATED RISK ASSESSMENT</p>
    <p><b data-testid="assessment-risk">{assessment.riskClassification}</b> · market evidence <span data-testid="assessment-market-status">{assessment.marketEvidenceStatus.toLowerCase()}</span></p>
    <p className="muted" data-testid="assessment-rationale">{assessment.assessmentRationale}</p>
    <dl className="assessment-facts">
      <div><dt>Market findings</dt><dd data-testid="assessment-market-findings">{assessment.marketRiskFindings}</dd></div>
      <div><dt>Liquidity findings</dt><dd data-testid="assessment-liquidity-findings">{assessment.liquidityRiskFindings}</dd></div>
      <div><dt>Verified collateral</dt><dd data-testid="assessment-collateral">{assessment.verifiedCollateralAmount.toString()}</dd></div>
      <div><dt>Verified liquidity</dt><dd data-testid="assessment-liquidity">{assessment.verifiedLiquidity.toString()}</dd></div>
      <div><dt>Evidence sources</dt><dd data-testid="assessment-sources">{assessment.evidenceSources.join(", ")}</dd></div>
      <div><dt>Evidence freshness</dt><dd>{assessment.evidenceFresh ? "Fresh" : "Unavailable or stale"}</dd></div>
    </dl>
  </div>;
}

function AssessmentDemo({ account }: { account?: Address }) {
  const live = import.meta.env.VITE_ASSESSMENT_DEMO_MODE !== "fixture";
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof evaluateLive>>>();
  const [error, setError] = useState("");
  const run = async () => {
    setLoading(true); setError(""); setResult(undefined);
    try {
      if (!addresses.pool || !addresses.token || !addresses.registry) throw new Error("The demo server must configure the pool, token and registry addresses.");
      const borrower = (account || import.meta.env.VITE_DEMO_BORROWER || (live ? "" : "0x2222222222222222222222222222222222222222")) as Address;
      if (!borrower) throw new Error("Set ASSESSMENT_BORROWER on the server or connect a wallet to choose the live borrower.");
      const request: LoanRequest = {
        request_id: keccak256(new TextEncoder().encode(`assessment-example:${Date.now()}:${Math.random()}`)),
        borrower, asset: addresses.token, pool: addresses.pool, collateral_value: 1_000n, requested_amount: 100n,
        liquidity: 500n, policy_version: 2n, max_ltv_bps: 7_500n,
        expires_at: BigInt(Math.floor(Date.now() / 1000) + 3_600),
      };
      setResult(await evaluateLive(request));
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setLoading(false);
    }
  };
  return <section className="panel" data-testid="assessment-demo">
    <div className="panelHead"><div><p className="eyebrow">REGISTERED ASSESSMENT EXAMPLE</p><h2>From GenLayer to the browser</h2></div><span className="pill">{live ? "Real Studionet" : "Offline fixture"}</span></div>
    <p className="muted">{live ? "This submits a real GenLayer Studionet evaluation and registers the result on Sepolia. The server signs with configured testnet accounts; testnet fees apply." : "Offline fixture only: GenLayer finalization is simulated and the registry is local Hardhat. No wallet, signing keys or public transactions are needed."}</p>
    <button className="outline" onClick={run} disabled={loading}>{loading ? "Submitting assessment…" : live ? "Run live Studionet assessment" : "Run fixture assessment"}</button>
    {error && <p className="warning" role="alert">{error}</p>}
    {result && <div data-testid="assessment-demo-result">
      <p className="notice">GenLayer <b data-testid="demo-status">{result.decision.status}</b> recorded on the {live ? "Sepolia" : "local"} DecisionRegistry; the assessment was received by the browser.</p>
      <dl className="assessment-facts">
        <div><dt>{live ? "Studionet transaction" : "GenLayer transaction (fixture)"}</dt><dd data-testid="demo-genlayer-tx">{result.genlayerTxId}</dd></div>
        <div><dt>{live ? "Sepolia registry transaction" : "Local registry transaction"}</dt><dd data-testid="demo-registry-tx">{live ? <a href={`${sepolia.blockExplorers.default.url}/tx/${result.registryTransactionHash}`} target="_blank" rel="noreferrer">{result.registryTransactionHash}</a> : result.registryTransactionHash}</dd></div>
        <div><dt>{live ? "Sepolia registry block" : "Local registry block"}</dt><dd data-testid="demo-registry-block">{result.registryBlockNumber.toString()}</dd></div>
      </dl>
      <AssessmentDetails assessment={result.decision.assessment}/>
    </div>}
  </section>;
}
function Transactions({ txs }: { txs: Tx[] }) { return <section className="panel"><p className="eyebrow">TRANSACTION HISTORY</p><h2>Confirmed activity</h2>{txs.length ? txs.map((tx: Tx) => <div className="tx" key={tx.hash}><i className={`txdot ${tx.state}`}/><b>{tx.label}</b><small>{short(tx.hash)} · {tx.state}</small></div>) : <p className="muted">Confirmed wallet activity will appear here.</p>}</section>; }
function DecisionHistory({ requestId, decision, assessment }: { requestId: string; decision: string; assessment?: RiskAssessment }) { return <section className="panel"><p className="eyebrow">DECISION HISTORY</p><h2>GenLayer evaluations</h2>{requestId ? <div className="tx"><i className={`txdot ${decision === "approved" ? "confirmed" : ""}`}/><b>{decision}</b><small>{short(requestId)} · {genlayerConfig.mode === "live" ? `${genlayerConfig.network} result` : "LOCAL TEST MODE"}</small></div> : <p className="muted">No evaluation requests in this session.</p>}{assessment && <AssessmentDetails assessment={assessment}/>}</section>; }
function Settings({ configured, chainId }: { configured: boolean; chainId?: number }) { return <section className="panel"><p className="eyebrow">PROTOCOL SETTINGS</p><h2>Connection settings</h2><div className="settings"><p><b>Contract configuration</b><span>{configured ? "Configured" : "Missing VITE contract addresses"}</span></p><p><b>Network</b><span>{chainId === activeChain.id ? `${activeNetworkName} · ${activeChain.id}` : `Connect to ${activeNetworkName}`}</span></p><p><b>Collateral model</b><span>Single asset, equal-value testnet demonstration</span></p></div></section>; }
createRoot(document.getElementById("root")!).render(<App/>);
