"use client";

import { EVM_CHAIN_ID, MAX_GAS_PER_EVM_CALL } from "@tachibtc/tachi-sdk-ts";
import { useState } from "react";
import { ContractInteract } from "../_components/evm/ContractInteract";
import { ContractStudio } from "../_components/evm/ContractStudio";
import { EVM_CLIENT_SPECS, EVM_HELPER_SPECS } from "../_components/evm/lowLevelSpecs";
import { SpendableVtxosProvider, useSavedContracts } from "../_components/evm/state";
import { MethodList } from "../_components/MethodRunner";
import { ExternalLink, Group, KeyValue, Notice, SectionHeader } from "../_components/ui";
import { usePlayground } from "../_lib/store";

export default function EvmSection() {
  return (
    <SpendableVtxosProvider>
      <EvmSectionBody />
    </SpendableVtxosProvider>
  );
}

function EvmSectionBody() {
  const { key, network } = usePlayground();
  const { contracts, save, remove } = useSavedContracts();
  const [picked, setPicked] = useState<string | null>(null);
  // The user's pick ("" = any address + ABI) while it is still saved on this
  // network; otherwise the most recently saved contract.
  const pickedIsValid = picked === "" || (picked !== null && contracts.some((c) => c.address.toLowerCase() === picked.toLowerCase()));
  const selected = pickedIsValid ? picked : (contracts[0]?.address ?? "");

  return (
    <div>
      <SectionHeader
        title="SatVM / EVM"
        description={
          <>
            Deploy and call Solidity contracts on Tachi with your playground key. A TxDeploy / TxCall spends your VTXOs to pay for gas
            (gas price in millisats per gas); unused gas comes back as a refund VTXO. The tx is signed with BIP-340 Schnorr, and the
            same key&apos;s EVM address is <code className="text-zinc-200">msg.sender</code>.
          </>
        }
      >
        <div className="text-xs">
          <KeyValue
            rows={[
              ["msg.sender", key ? key.evmAddress : "no key"],
              ["Chain ID", `${EVM_CHAIN_ID} (0x${EVM_CHAIN_ID.toString(16)})`],
              ["Max gas / tx", MAX_GAS_PER_EVM_CALL.toLocaleString("en-US")],
            ]}
          />
        </div>
      </SectionHeader>

      <Group
        title="1 · Deploy a contract"
        description={
          <>
            Pick a sample or paste a Remix build, simulate the deploy to size gas, choose input VTXOs, then build → sign → broadcast and
            wait for the receipt. Deployed contracts are remembered per network in this browser.
          </>
        }
      >
        <div className="xl:col-span-2">
          <ContractStudio
            onDeployed={(c) => {
              save(c);
              setPicked(c.address);
            }}
          />
        </div>
      </Group>

      <Group
        title="2 · Interact"
        description={
          <>
            Reads go through <code>evmCall</code> and cost nothing. Writes can be simulated for free (a revert is decoded with the
            ABI&apos;s custom errors) and then sent as a TxCall. Guarded-agent demo with AgentSpendingGuard: as the owner call{" "}
            <code>setAgentLimit(agent, 100)</code> and <code>setAllowedTarget(agent, target, true)</code>; then{" "}
            <code>execute(target, 40)</code> emits ActionExecuted while <code>execute(target, 500)</code> or an unlisted target reverts
            with SpendLimitExceeded / TargetNotAllowed. Txs are always sent as your key, so to send both execute() calls make your
            own EVM address the agent; &quot;Call as&quot; only changes msg.sender for reads and simulations.
          </>
        }
      >
        <div className="xl:col-span-2">
          <ContractInteract contracts={contracts} selected={selected} onSelect={setPicked} onSave={save} onRemove={remove} />
        </div>
      </Group>

      <Group
        title="3 · EVM client methods"
        description="TachiClient's EVM endpoints, one card each."
      >
        <MethodList specs={EVM_CLIENT_SPECS} source="evm" />
      </Group>

      <Group
        title="4 · SDK helpers (offline)"
        description={
          <>
            Every EVM helper tachi-sdk-ts exports. They run locally, nothing is sent. Chain them by copying a result: buildDeployTx →
            signEVMTx → evmTxHex / evmTxHash / refundVtxoId, then sendEvmTx above.
          </>
        }
      >
        <MethodList specs={EVM_HELPER_SPECS} source="evm" />
      </Group>

      {network.explorerUrl ? (
        <Notice>
          Contracts and EVM txs show up on the <ExternalLink href={network.explorerUrl}>explorer</ExternalLink>. Write and compile
          contracts in <ExternalLink href="https://remix.tachibtc.com/">Remix on Tachi</ExternalLink>.
        </Notice>
      ) : null}
    </div>
  );
}
