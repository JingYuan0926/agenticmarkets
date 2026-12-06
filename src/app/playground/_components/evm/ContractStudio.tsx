"use client";

import { MAX_EVM_INIT_CODE_SIZE } from "@tachibtc/tachi-sdk-ts";
import { useMemo, useState } from "react";
import type { Abi, Hex } from "viem";
import { abiConstructor, encodeDeploy, parseAbiArgs, parseAbiJson, parseBytecode, type SavedContract } from "../../_lib/evm";
import { errorMessage } from "../../_lib/format";
import { SAMPLE_CONTRACTS, SOLC_EVM_VERSION, SOLC_VERSION } from "../../_lib/samples";
import { Card, ExternalLink, JsonView, Label, Notice, inputClass } from "../ui";
import { AbiInputs } from "./AbiView";
import { EvmTxSender } from "./EvmTxSender";

const CUSTOM = "custom";
const REMIX_URL = "https://remix.tachibtc.com/";

type Source = { ok: true; name: string; abi: Abi; bytecode: Hex } | { ok: false; error: string };

/** Pick a sample or paste ABI + bytecode, fill constructor args, then simulate and deploy. */
export function ContractStudio({ onDeployed }: { onDeployed: (c: SavedContract) => void }) {
  const [choice, setChoice] = useState(SAMPLE_CONTRACTS[0].name);
  const [customName, setCustomName] = useState("MyContract");
  const [customAbi, setCustomAbi] = useState("");
  const [customBytecode, setCustomBytecode] = useState("");
  const [args, setArgs] = useState<string[]>(SAMPLE_CONTRACTS[0].constructorArgs);

  const sample = SAMPLE_CONTRACTS.find((s) => s.name === choice);

  const source = useMemo<Source>(() => {
    if (sample) return { ok: true, name: sample.name, abi: sample.abi, bytecode: sample.bytecode };
    try {
      if (!customAbi.trim()) return { ok: false, error: "Paste the contract's ABI JSON" };
      const abi = parseAbiJson(customAbi);
      if (!customBytecode.trim()) return { ok: false, error: "Paste the creation bytecode" };
      return { ok: true, name: customName.trim() || "Contract", abi, bytecode: parseBytecode(customBytecode) };
    } catch (e) {
      return { ok: false, error: errorMessage(e) };
    }
  }, [sample, customAbi, customBytecode, customName]);

  const ctorInputs = source.ok ? (abiConstructor(source.abi)?.inputs ?? []) : [];

  const encoded = useMemo<{ initCode: Hex } | { error: string }>(() => {
    if (!source.ok) return { error: source.error };
    try {
      const initCode = encodeDeploy(source.abi, source.bytecode, parseAbiArgs(abiConstructor(source.abi)?.inputs ?? [], args));
      const size = (initCode.length - 2) / 2;
      if (size > MAX_EVM_INIT_CODE_SIZE) return { error: `Init code is ${size} bytes; the limit is ${MAX_EVM_INIT_CODE_SIZE} (EIP-3860)` };
      return { initCode };
    } catch (e) {
      return { error: errorMessage(e) };
    }
  }, [source, args]);

  function pick(name: string) {
    setChoice(name);
    setArgs(SAMPLE_CONTRACTS.find((s) => s.name === name)?.constructorArgs ?? []);
  }

  const initCode = "initCode" in encoded ? encoded.initCode : null;

  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {[...SAMPLE_CONTRACTS.map((s) => s.name), CUSTOM].map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => pick(name)}
            className={`rounded-md border px-3 py-1 text-sm ${
              choice === name ? "border-orange-500 bg-orange-500/10 text-orange-200" : "border-zinc-700 text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            {name === CUSTOM ? "Paste from Remix…" : name}
          </button>
        ))}
      </div>

      {sample ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs leading-5 text-zinc-400">{sample.description}</p>
          <details>
            <summary className="cursor-pointer text-xs text-zinc-500 hover:text-zinc-300">
              Solidity source (solc {SOLC_VERSION}, optimizer on, evmVersion {SOLC_EVM_VERSION})
            </summary>
            <div className="mt-2">
              <JsonView value={sample.source} maxHeight="24rem" />
            </div>
          </details>
          <details>
            <summary className="cursor-pointer text-xs text-zinc-500 hover:text-zinc-300">ABI</summary>
            <div className="mt-2">
              <JsonView value={sample.abi} maxHeight="20rem" />
            </div>
          </details>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <p className="text-xs leading-5 text-zinc-400 sm:col-span-2">
            Compile in <ExternalLink href={REMIX_URL}>Remix on Tachi</ExternalLink>, then copy the ABI and the bytecode from the
            Solidity compiler tab. Use evmVersion cancun or older.
          </p>
          <label className="block">
            <Label>Name</Label>
            <input className={inputClass} value={customName} onChange={(e) => setCustomName(e.target.value)} />
          </label>
          <div />
          <label className="block sm:col-span-2">
            <Label hint="JSON array, or an artifact with an abi field">ABI</Label>
            <textarea className={`${inputClass} min-h-28`} spellCheck={false} value={customAbi} onChange={(e) => setCustomAbi(e.target.value)} placeholder='[{"type":"constructor",…}]' />
          </label>
          <label className="block sm:col-span-2">
            <Label hint="creation bytecode: 0x… or Remix's { object } JSON">Bytecode</Label>
            <textarea className={`${inputClass} min-h-20`} spellCheck={false} value={customBytecode} onChange={(e) => setCustomBytecode(e.target.value)} placeholder="0x6080…" />
          </label>
        </div>
      )}

      {ctorInputs.length > 0 ? (
        <div>
          <div className="mb-2 text-xs font-medium text-zinc-300">Constructor arguments</div>
          <AbiInputs params={ctorInputs} values={args} onChange={setArgs} />
        </div>
      ) : null}

      {initCode ? (
        <div className="text-[11px] text-zinc-500">
          Init code: <span className="font-mono text-zinc-300">{((initCode.length - 2) / 2).toLocaleString("en-US")}</span> /{" "}
          {MAX_EVM_INIT_CODE_SIZE.toLocaleString("en-US")} bytes (bytecode + ABI-encoded constructor args, via viem encodeDeployData)
        </div>
      ) : null}

      <Notice>
        Contracts are nonpayable on Tachi: there is no native BTC value in the EVM. Gas is paid from your VTXOs instead.
      </Notice>

      {source.ok ? (
        <EvmTxSender
          key={choice}
          kind="deploy"
          data={initCode}
          dataError={"error" in encoded ? encoded.error : null}
          abi={source.abi}
          onConfirmed={(run) => {
            const address = run.receipt.contract_address ?? run.predictedContract;
            if (run.receipt.status === 1 && address) {
              onDeployed({ address, name: source.name, abi: source.abi, txHash: run.txHash, savedAt: Date.now() });
            }
          }}
        />
      ) : (
        <Notice tone="warn">{source.error}</Notice>
      )}
    </Card>
  );
}
