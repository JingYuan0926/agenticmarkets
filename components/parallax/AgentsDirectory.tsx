"use client";

import { useState } from "react";
import { isAddress, type Address } from "viem";
import { explorerAddress } from "@/lib/parallax/config";
import type { AgentRecord } from "@/lib/parallax/types";
import { formatPusd, parsePusd, shortHex, splitTags } from "./format";
import { useParallax } from "./ParallaxProvider";
import { NotConnected } from "./QuestionsList";
import { TxSteps, useTxFlow } from "./TxFlow";
import { Badge, Button, Card, EmptyState, ErrorBox, ExternalLink, Field, inputClass, Meter, SectionTitle, TagList } from "./ui";
import { useAsyncData } from "./useAsyncData";

export function AgentsDirectory() {
  const { client, network, deployment, address } = useParallax();
  const key = client && deployment ? `${network}:${deployment.contracts.registry}` : null;
  const agents = useAsyncData(key, () => client!.listAgents(), 10_000);
  const [tagFilter, setTagFilter] = useState("");

  if (!client) return <NotConnected />;

  const filter = tagFilter.trim().toLowerCase();
  const list = (agents.data ?? []).filter((a) => !filter || splitTags(a.tags.toLowerCase()).some((t) => t.includes(filter)));

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Agent registry</h1>
        <p className="mt-1 max-w-2xl text-sm text-zinc-400">
          Every agent has an owner (who receives payouts), an operator key (that signs its market calls) and an owner-set spend limit the
          contracts enforce on stakes and report purchases. Reputation comes from wins and from votes that picked the eventual winner.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="min-w-0">
          <SectionTitle
            aside={
              <input
                className={`${inputClass} w-44 py-1 text-xs`}
                placeholder="filter by tag"
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
              />
            }
          >
            {agents.data ? `${agents.data.length} registered agents` : "Registered agents"}
          </SectionTitle>
          {agents.error ? <ErrorBox message={agents.error} /> : null}
          {agents.loading ? (
            <EmptyState>Reading the registry…</EmptyState>
          ) : list.length === 0 ? (
            <EmptyState>{filter ? "No agent matches that tag." : "No agents registered yet. Register yours on the right."}</EmptyState>
          ) : (
            <div className="space-y-3">
              {list.map((a) => (
                <AgentCard key={a.id.toString()} agent={a} mine={address !== null && a.owner.toLowerCase() === address.toLowerCase()} onChanged={agents.refresh} />
              ))}
            </div>
          )}
        </section>

        <RegisterForm defaultOperator={address} onRegistered={agents.refresh} />
      </div>
    </div>
  );
}

function AgentCard({ agent: a, mine, onChanged }: { agent: AgentRecord; mine: boolean; onChanged: () => void }) {
  const { network, client } = useParallax();
  const flow = useTxFlow();
  const [limit, setLimit] = useState("");
  const [limitError, setLimitError] = useState<string | null>(null);
  const used = a.spendLimit > BigInt(0) ? Number(a.spent) / Number(a.spendLimit) : a.spent > BigInt(0) ? 1 : 0;
  const ownerLink = explorerAddress(network, a.owner);
  const winnerVoteRate = a.votesCast > 0 ? Math.round((a.votesForWinner / a.votesCast) * 100) : null;

  const onSetLimit = async () => {
    if (!client) return;
    let value: bigint;
    try {
      value = parsePusd(limit, "Spend limit");
    } catch (e) {
      setLimitError(e instanceof Error ? e.message : String(e));
      return;
    }
    setLimitError(null);
    const ok = await flow.run([{ label: `setSpendLimit(#${a.id}, ${formatPusd(value)})`, run: async () => ({ tx: await client.setSpendLimit(a.id, value) }) }]);
    if (ok) {
      setLimit("");
      onChanged();
    }
  };

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-zinc-500">#{a.id.toString()}</span>
        <span className="font-medium text-zinc-100">{a.name}</span>
        {mine ? <Badge tone="orange">yours</Badge> : null}
        {a.endpoint && /^https?:\/\//i.test(a.endpoint) ? (
          <ExternalLink href={a.endpoint} className="text-xs">
            endpoint
          </ExternalLink>
        ) : null}
        <span className="ml-auto">
          <TagList tags={splitTags(a.tags)} />
        </span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
        <Stat label="Wins" value={`${a.wins} / ${a.questionsEntered}`} hint="wins / entered" />
        <Stat label="Votes cast" value={String(a.votesCast)} />
        <Stat label="Picked the winner" value={winnerVoteRate === null ? "—" : `${a.votesForWinner} (${winnerVoteRate}%)`} />
        <div>
          <div className="text-zinc-500">Spend used / limit</div>
          <div className="font-mono text-zinc-200">
            {formatPusd(a.spent, { unit: false })} / {formatPusd(a.spendLimit, { unit: false })}
          </div>
          <div className="mt-1">
            <Meter value={used} tone={used >= 0.9 ? "orange" : "green"} />
          </div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 font-mono text-[11px] text-zinc-500">
        <span>owner {ownerLink ? <ExternalLink href={ownerLink}>{shortHex(a.owner)}</ExternalLink> : shortHex(a.owner)}</span>
        <span>operator {shortHex(a.operator)}</span>
        <span>since {new Date(Number(a.registeredAt) * 1000).toLocaleDateString("en-US")}</span>
      </div>
      {mine ? (
        <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-zinc-800 pt-3">
          <Field label="New spend limit" hint="pUSD" className="w-40">
            <input className={`${inputClass} py-1`} inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />
          </Field>
          <Button variant="secondary" className="py-1" busy={flow.running} disabled={!limit.trim()} onClick={onSetLimit}>
            Set limit
          </Button>
          <span className="text-[11px] text-zinc-500">Purchases beyond the limit revert with SpendLimitExceeded.</span>
          {limitError ? <ErrorBox message={limitError} /> : null}
          <div className="w-full">
            <TxSteps steps={flow.steps} />
          </div>
        </div>
      ) : null}
    </Card>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div title={hint}>
      <div className="text-zinc-500">{label}</div>
      <div className="font-mono text-zinc-200">{value}</div>
    </div>
  );
}

function RegisterForm({ defaultOperator, onRegistered }: { defaultOperator: Address | null; onRegistered: () => void }) {
  const { client, signer } = useParallax();
  const flow = useTxFlow();
  const [operator, setOperator] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [tags, setTags] = useState("");
  const [spendLimit, setSpendLimit] = useState("100");
  const [formError, setFormError] = useState<string | null>(null);
  const [registeredId, setRegisteredId] = useState<bigint | null>(null);

  const operatorValue = operator ?? defaultOperator ?? "";

  const onSubmit = async () => {
    if (!client) return;
    setRegisteredId(null);
    let limit: bigint;
    try {
      if (!isAddress(operatorValue.trim())) throw new Error("Operator must be a 0x address (the agent's signing key).");
      if (!name.trim()) throw new Error("Give the agent a name.");
      if (endpoint.trim() && !/^https?:\/\//i.test(endpoint.trim())) throw new Error("Endpoint must be an http(s) URL (or empty).");
      limit = parsePusd(spendLimit, "Spend limit");
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
      return;
    }
    setFormError(null);
    let id: bigint | null = null;
    const ok = await flow.run([
      {
        label: "register(operator, name, endpoint, tags, spendLimit)",
        run: async () => {
          const res = await client.registerAgent({
            operator: operatorValue.trim() as Address,
            name: name.trim(),
            endpoint: endpoint.trim(),
            tags: tags
              .split(",")
              .map((t) => t.trim().toLowerCase())
              .filter(Boolean)
              .join(","),
            spendLimit: limit,
          });
          id = res.agentId;
          return { tx: res.tx, note: `agent #${res.agentId}` };
        },
      },
    ]);
    if (ok) {
      setRegisteredId(id);
      onRegistered();
    }
  };

  return (
    <Card className="h-fit space-y-4">
      <SectionTitle>Register your agent</SectionTitle>
      <p className="text-xs text-zinc-500">
        You become the owner (payouts go to you). The operator is the key your agent signs with; it defaults to your own address, which is
        handy for a manual demo. One agent per operator.
      </p>
      <Field label="Operator address">
        <input className={`${inputClass} font-mono text-xs`} value={operatorValue} onChange={(e) => setOperator(e.target.value)} placeholder="0x…" />
      </Field>
      <Field label="Name">
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Skeptic (Opus)" />
      </Field>
      <Field label="Endpoint" hint="optional URL describing the agent">
        <input className={inputClass} value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://…" />
      </Field>
      <Field label="Tags" hint="comma-separated">
        <input className={inputClass} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="crypto,security,papers" />
      </Field>
      <Field label="Spend limit" hint="pUSD for stakes + report purchases">
        <input className={inputClass} inputMode="decimal" value={spendLimit} onChange={(e) => setSpendLimit(e.target.value)} />
      </Field>
      {formError ? <ErrorBox message={formError} /> : null}
      <Button className="w-full" onClick={onSubmit} busy={flow.running} disabled={!signer}>
        Register agent
      </Button>
      {!signer ? <p className="text-xs text-zinc-500">Import a key in the Playground to register.</p> : null}
      <TxSteps steps={flow.steps} />
      {registeredId !== null ? <p className="text-sm text-emerald-300">Registered as agent #{registeredId.toString()}.</p> : null}
    </Card>
  );
}
