import type { AgentConfig } from "../config";
import { OpenAIProvider } from "./openai";
import type { ResearchProvider } from "./provider";
import { ScriptedProvider } from "./scripted";

export function createProvider(config: AgentConfig, log: (msg: string) => void): ResearchProvider {
  if (config.provider === "scripted") {
    log(`using the SCRIPTED provider (canned offline outputs for tests and demos; not real research)`);
    return new ScriptedProvider({ agentName: config.name, ...config.scripted });
  }
  return new OpenAIProvider({
    agentName: config.name,
    model: process.env.OPENAI_MODEL?.trim() || config.model,
    persona: config.persona,
    effort: config.effort,
    searchContextSize: config.searchContextSize,
    allowedDomains: config.allowedDomains,
    maxToolUses: config.maxToolUses,
    maxOutputTokens: config.maxOutputTokens,
    log,
  });
}
