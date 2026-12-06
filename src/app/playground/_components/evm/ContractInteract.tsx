"use client";

import type { EVMCallResult, EVMCodeResponse } from "@tachibtc/tachi-sdk-ts";
import { useMemo, useState } from "react";
import { isAddress, type Abi, type AbiFunction, type Hex } from "viem";
import {
  abiFunctions,
  encodeCall,
  functionKey,
  isReadOnly,
  parseAbiArgs,
  parseAbiJson,
  type SavedContract,
} from "../../_lib/evm";
import { errorMessage, shortHex } from "../../_lib/format";
import { explorerContractUrl, explorerTxUrl } from "../../_lib/networks";
import { usePlayground } from "../../_lib/store";
import { Badge, Button, Card, ErrorBox, ExternalLink, JsonView, Label, Notice, inputClass } from "../ui";
import { AbiInputs, ExecutionResult } from "./AbiView";
import { EvmTxSender } from "./EvmTxSender";

const CUSTOM = "";

/** Pick a saved contract (or any address + ABI) and call its functions. */
export function ContractInteract({
  contracts,
  selected,
  onSelect,
  onSave,
  onRemove,
}: {
  contracts: SavedContract[];
  selected: string;
  onSelect: (address: string) => void;
  onSave: (c: SavedContract) => void;
  onRemove: (address: string) => void;
}) {
  const { network, key } = usePlayground();
  const [customAddress, setCustomAddress] = useState("");
  const [customAbi, setCustomAbi] = useState("");
  const [customName, setCustomName] = useState("Imported");
  const [from, setFrom] = useState("");

  const saved = contracts.find((c) => c.address.toLowerCase() === selected.toLowerCase());

  const custom = useMemo<{ address: string; abi: Abi } | { error: string } | null>(() => {
    if (saved) return null;
    if (!customAddress.trim() && !customAbi.trim()) return { error: "Enter a contract address and its ABI" };
    if (!isAddress(customAddress.trim(), { strict: false })) return { error: "Address must be a 20-byte 0x address" };
    try {
      return { address: customAddress.trim(), abi: parseAbiJson(customAbi || "[]") };
    } catch (e) {
      return { error: errorMessage(e) };
    }
  }, [saved, customAddress, customAbi]);

  const target = saved ? { address: saved.address, abi: saved.abi } : custom && "address" in custom ? custom : null;
  const fromError = from.trim() && !isAddress(from.trim(), { strict: false }) ? "Not a 0x address" : null;
  const callFrom = from.trim() && !fromError ? from.trim() : key?.evmAddress;

  return (
    <Card className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <Label hint={`${contracts.length} saved on ${network.label}`}>Contract</Label>
          <select className={inputClass} value={saved ? saved.address : CUSTOM} onChange={(e) => onSelect(e.target.value)}>
            {contracts.map((c) => (
              <option key={c.address} value={c.address}>
                {c.name} · {shortHex(c.address, 8, 6)}
              </option>
            ))}
            <option value={CUSTOM}>Any address + ABI…</option>
          </select>
        </label>
        <label className="block">
          <Label hint={fromError ?? "msg.sender for reads & simulations"}>Call as (from)</Label>
          <input
            className={inputClass}
            value={from}
            spellCheck={false}
            placeholder={key ? `${key.evmAddress} (my key)` : "zero address"}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
      </div>

      {saved ? (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="font-mono text-zinc-200">{saved.address}</span>
          {explorerContractUrl(network, saved.address) ? (
            <ExternalLink href={explorerContractUrl(network, saved.address)!}>explorer</ExternalLink>
          ) : null}
          {saved.txHash && explorerTxUrl(network, saved.txHash) ? <ExternalLink href={explorerTxUrl(network, saved.txHash)!}>deploy tx</ExternalLink> : null}
          <Button variant="ghost" className="ml-auto px-2! py-0.5! text-xs" onClick={() => onRemove(saved.address)}>
            Forget
          </Button>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <Label>Address</Label>
            <input className={inputClass} value={customAddress} spellCheck={false} placeholder="0x…" onChange={(e) => setCustomAddress(e.target.value)} />
          </label>
          <label className="block">
            <Label>Name</Label>
            <input className={inputClass} value={customName} onChange={(e) => setCustomName(e.target.value)} />
          </label>
          <label className="block sm:col-span-2">
            <Label hint="JSON array, or an artifact with an abi field">ABI</Label>
            <textarea className={`${inputClass} min-h-24`} spellCheck={false} value={customAbi} onChange={(e) => setCustomAbi(e.target.value)} />
          </label>
          {custom && "error" in custom ? (
            <div className="sm:col-span-2">
              <Notice tone="warn">{custom.error}</Notice>
            </div>
          ) : custom ? (
            <div className="sm:col-span-2">
              <Button
                variant="secondary"
                onClick={() => {
                  onSave({ address: custom.address, name: customName.trim() || "Imported", abi: custom.abi, savedAt: Date.now() });
                  onSelect(custom.address);
                }}
              >
                Save to my contracts
              </Button>
            </div>
          ) : null}
        </div>
      )}

      {target ? <ContractFunctions key={target.address} address={target.address} abi={target.abi} from={callFrom} /> : null}
    </Card>
  );
}

function ContractFunctions({ address, abi, from }: { address: string; abi: Abi; from?: string }) {
  const { client, track } = usePlayground();
  const [code, setCode] = useState<EVMCodeResponse | { error: string } | null>(null);
  const fns = abiFunctions(abi);
  const reads = fns.filter(isReadOnly);
  const writes = fns.filter((f) => !isReadOnly(f));

  async function loadCode() {
    try {
      setCode(await track("evm", "getEvmCode", { address }, () => client.getEvmCode(address)));
    } catch (e) {
      setCode({ error: errorMessage(e) });
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" onClick={loadCode}>
          getEvmCode
        </Button>
        {code && "code" in code ? (
          <span className="text-xs text-zinc-400">
            {code.code === "0x" ? (
              <span className="text-yellow-200">No contract code at this address on this network.</span>
            ) : (
              <>
                Runtime code: <span className="font-mono text-zinc-200">{((code.code.length - 2) / 2).toLocaleString("en-US")} bytes</span>
              </>
            )}
          </span>
        ) : null}
      </div>
      {code && "error" in code ? <ErrorBox message={code.error} /> : null}
      {code && "code" in code && code.code !== "0x" ? (
        <details>
          <summary className="cursor-pointer text-xs text-zinc-500 hover:text-zinc-300">Runtime bytecode</summary>
          <div className="mt-2">
            <JsonView value={code.code} maxHeight="10rem" />
          </div>
        </details>
      ) : null}

      {fns.length === 0 ? <Notice tone="warn">This ABI has no functions.</Notice> : null}

      {reads.length > 0 ? (
        <div>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-500">Read (evmCall, free)</h4>
          <div className="grid gap-3 xl:grid-cols-2">
            {reads.map((fn) => (
              <FunctionCard key={functionKey(fn)} address={address} abi={abi} fn={fn} from={from} />
            ))}
          </div>
        </div>
      ) : null}
      {writes.length > 0 ? (
        <div>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-500">Write (TxCall, costs gas)</h4>
          <div className="flex flex-col gap-3">
            {writes.map((fn) => (
              <FunctionCard key={functionKey(fn)} address={address} abi={abi} fn={fn} from={from} />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function FunctionCard({ address, abi, fn, from }: { address: string; abi: Abi; fn: AbiFunction; from?: string }) {
  const { client, track } = usePlayground();
  const [args, setArgs] = useState<string[]>(() => fn.inputs.map(() => ""));
  const [result, setResult] = useState<{ ok: true; value: EVMCallResult } | { ok: false; error: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const readOnly = isReadOnly(fn);

  const encoded = useMemo<{ data: Hex } | { error: string }>(() => {
    try {
      return { data: encodeCall(fn, parseAbiArgs(fn.inputs, args)) };
    } catch (e) {
      return { error: errorMessage(e) };
    }
  }, [fn, args]);

  async function call() {
    if (!("data" in encoded)) {
      setResult({ ok: false, error: encoded.error });
      return;
    }
    setBusy(true);
    const request = { from, to: address, data: encoded.data };
    try {
      setResult({ ok: true, value: await track("evm", `evmCall ${fn.name}`, request, () => client.evmCall(request)) });
    } catch (e) {
      setResult({ ok: false, error: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-zinc-800 bg-zinc-950/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <code className="font-mono text-sm font-semibold text-zinc-50">{fn.name}</code>
        <span className="font-mono text-[11px] text-zinc-500">
          ({fn.inputs.map((i) => `${i.type}${i.name ? ` ${i.name}` : ""}`).join(", ")})
          {fn.outputs.length ? ` → (${fn.outputs.map((o) => o.type).join(", ")})` : ""}
        </span>
        <Badge tone={readOnly ? "blue" : fn.stateMutability === "payable" ? "red" : "yellow"}>{fn.stateMutability}</Badge>
        <div className="ml-auto flex gap-2">
          <Button variant={readOnly ? "primary" : "secondary"} onClick={call} busy={busy}>
            {readOnly ? "Call" : "Simulate"}
          </Button>
          {!readOnly ? (
            <Button variant={sending ? "ghost" : "primary"} onClick={() => setSending((s) => !s)}>
              {sending ? "Hide tx" : "Send tx…"}
            </Button>
          ) : null}
        </div>
      </div>
      {fn.stateMutability === "payable" ? (
        <Notice tone="warn">Payable, but Tachi contracts cannot receive native BTC: the tx is sent with zero value.</Notice>
      ) : null}
      <AbiInputs params={fn.inputs} values={args} onChange={setArgs} />
      {result ? result.ok ? <ExecutionResult result={result.value} abi={abi} fn={fn} /> : <ErrorBox message={result.error} /> : null}
      {sending ? (
        <div className="border-t border-zinc-800 pt-3">
          <EvmTxSender
            kind="call"
            to={address}
            data={"data" in encoded ? encoded.data : null}
            dataError={"error" in encoded ? encoded.error : null}
            abi={abi}
            fn={fn}
          />
        </div>
      ) : null}
    </div>
  );
}
