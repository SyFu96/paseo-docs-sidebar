import type { PluginClientContext } from "@getpaseo/plugin/client";
import { translate, type DocsLanguage } from "./i18n";

type PaseoApi = PluginClientContext["paseo"];
type AgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;

/** A selection taken from a document preview, shaped for a prompt. */
export interface DocQuoteSource {
  /** Markdown when the selection sits in code, rendered text otherwise. */
  text: string;
  /** Set when the whole selection sits inside a code block or code span. */
  code: { language: string | null } | null;
}

export interface DocChatTurn {
  role: "user" | "assistant";
  text: string;
  /** The passage quoted for the opening question, shown above it. */
  quote?: string;
}

const CONTEXT_LIMIT = 20_000;
const SIDE_CHAT_TITLE_PREFIXES = ["文档提问 · ", "Doc chat · "];

/**
 * The snippet a quote becomes in a prompt or a message box. Multi-line code keeps a fence;
 * a single code line stays inline. Prose becomes a blockquote.
 */
export function formatDocQuote(source: DocQuoteSource): string {
  const code = source.code;
  // Code keeps its indentation; prose loses the stray spaces a drag picks up.
  const text = clip(code ? normalize(source.text) : normalize(source.text).trim(), 12_000);
  if (!text) return "";
  if (code && text.includes("\n")) {
    const fence = text.includes("```") ? "````" : "```";
    return `${fence}${code.language ?? ""}\n${text}\n${fence}`;
  }
  const body = code ? "`" + text.replace(/`/g, "\\`") + "`" : text;
  return body
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

/** Short, single-line title for the child agent created from a quote. */
export function docChatTitle(
  path: string,
  question: string,
  language: DocsLanguage,
): string {
  const name = fileName(path);
  const line = question.trim().split("\n")[0] ?? "";
  const short = line.length > 36 ? `${line.slice(0, 35)}…` : line;
  const prefix = translate(language, "docQuote.titlePrefix");
  return short ? `${prefix}${name} · ${short}` : `${prefix}${name}`;
}

export function fileName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/**
 * Instructions for the document side chat. It is a fresh child agent, so the document path and
 * the passage travel in the system prompt rather than a parent conversation.
 */
export function buildDocChatSystemPrompt(input: {
  path: string;
  quote: string;
  question: string;
  language: DocsLanguage;
}): string {
  const quote = clip(input.quote, CONTEXT_LIMIT);
  const question =
    input.question.trim() || translate(input.language, "docQuote.defaultQuestion");
  return [
    "You are a side chat opened from the Paseo docs panel while the user reads a document.",
    "The user highlighted a passage and asks about it here, so their main conversation stays focused.",
    "Answer the question about the passage. Be direct and concise, and quote details only when they help.",
    input.language === "zh"
      ? "Answer in Simplified Chinese."
      : "Answer in English.",
    "Do not modify files or run commands that change state unless the user explicitly asks for that in this side chat.",
    "",
    `Document: ${input.path}`,
    "Selected passage:",
    quote,
    "",
    `The user's question: ${clip(question, 2_000)}`,
  ].join("\n");
}

/**
 * Picks the mode for a selected quote model. An explicit saved mode wins when the provider
 * supports it; otherwise Auto prefers "auto-review" (auto-reviewer handles permission requests),
 * then "auto", and otherwise lets the provider choose its own default.
 */
async function resolveQuoteModeId(
  paseo: PaseoApi,
  provider: string,
  selectedModeId: string | null | undefined,
): Promise<string | undefined> {
  try {
    const snapshot = await paseo.providers.snapshot();
    const modes = snapshot.entries.find((item) => item.provider === provider)?.modes ?? [];
    if (modes.length === 0) return undefined;
    if (selectedModeId && modes.some((mode) => mode.id === selectedModeId)) {
      return selectedModeId;
    }
    for (const fallback of ["auto-review", "auto"]) {
      if (modes.some((mode) => mode.id === fallback)) return fallback;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Starts a child agent in the same workspace, using the configured quote model or the most recent
 * agent's provider, model, mode, and thinking level. The child answers only about the quoted
 * passage.
 */
export async function startDocSideChat(
  paseo: PaseoApi,
  input: {
    workspaceId: string;
    path: string;
    quote: string;
    question: string;
    language: DocsLanguage;
    selection?: {
      provider: string;
      model: string;
      thinkingOptionId?: string;
      modeId?: string | null;
    } | null;
  },
): Promise<{ agentId: string; workspaceId: string }> {
  const target = await findRecentAgent(paseo, input.workspaceId);
  const selection = input.selection ?? null;
  if (!target && !selection) {
    throw new Error(translate(input.language, "docQuote.noAgent"));
  }

  const provider = selection?.provider ?? target?.provider ?? null;
  if (!provider) {
    throw new Error(translate(input.language, "docQuote.noModel"));
  }
  const model = selection?.model ?? target?.model ?? target?.runtimeInfo?.model ?? null;
  const question =
    input.question.trim() || translate(input.language, "docQuote.defaultQuestion");
  const quote = input.quote.trim();
  if (!quote) throw new Error(translate(input.language, "docQuote.emptyQuote"));
  const selectedModeId = selection
    ? await resolveQuoteModeId(paseo, provider, selection.modeId)
    : undefined;

  const child = await paseo.workspaces.ref(input.workspaceId).agents.create({
    config: {
      provider: model ? `${provider}/${model}` : provider,
      // An explicit model may belong to another provider; its modes and thinking options differ.
      modeId: selection ? selectedModeId : (target?.currentModeId ?? undefined),
      thinkingOptionId: selection
        ? (selection.thinkingOptionId ?? undefined)
        : (target?.thinkingOptionId ?? undefined),
      systemPrompt: buildDocChatSystemPrompt({
        path: input.path,
        quote,
        question,
        language: input.language,
      }),
    },
    parent: target?.id,
    // Side chats stay out of the workspace's default agent lists, tabs and subagent track until
    // the user chooses Open in the quote window.
    background: true,
    title: docChatTitle(input.path, question, input.language),
    prompt: `${quote}\n\n${question}`,
  });
  return { agentId: child.id, workspaceId: input.workspaceId };
}

/** Sends a follow-up the way the composer's Enter would while a turn runs. */
export async function sendDocChatMessage(
  paseo: PaseoApi,
  agentId: string,
  text: string,
): Promise<void> {
  await paseo.agents.ref(agentId).send(text, { activeTurnBehavior: "steer" });
}

/**
 * The conversation as user and assistant turns. The projected timeline merges streamed chunks;
 * text split by tool calls is joined back into one turn.
 */
export async function readDocChatTurns(
  agent: AgentHandle,
  limit: number,
): Promise<DocChatTurn[]> {
  const page = await agent.timeline.refetch({
    direction: "tail",
    limit,
    projection: "projected",
  });
  const turns: DocChatTurn[] = [];
  for (const entry of page.entries) {
    const item = entry.item;
    if (item.type !== "user_message" && item.type !== "assistant_message") continue;
    const role = item.type === "user_message" ? "user" : "assistant";
    const last = turns[turns.length - 1];
    if (last && last.role === role) {
      last.text = `${last.text}\n\n${item.text}`;
    } else {
      turns.push({ role, text: item.text });
    }
  }
  return turns;
}

type AgentSnapshot = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number]["agent"];

/**
 * The most recently used agent of the workspace. Child agents are skipped so a side chat does
 * not become the parent of the next one.
 */
async function findRecentAgent(
  paseo: PaseoApi,
  workspaceId: string,
): Promise<AgentSnapshot | null> {
  const result = await paseo.agents.list({
    scope: "active",
    includeBackground: false,
    page: { limit: 200 },
  });
  const candidates = result.entries
    .map((entry) => entry.agent)
    .filter(
      (agent) =>
        agent.workspaceId === workspaceId &&
        !agent.archivedAt &&
        !agent.background &&
        !agent.internal &&
        !agent.providerUnavailable &&
        agent.status !== "closed" &&
        !SIDE_CHAT_TITLE_PREFIXES.some((prefix) => agent.title?.startsWith(prefix) === true),
    );

  candidates.sort((left, right) => activity(right) - activity(left));
  return candidates[0] ?? null;
}

function activity(agent: {
  lastUserMessageAt?: string | null;
  updatedAt?: string | null;
}): number {
  const value = agent.lastUserMessageAt ?? agent.updatedAt ?? "";
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

function normalize(text: string): string {
  return text
    .replace(/\u00a0/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+|\n+$/g, "");
}

function clip(text: string, limit: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  const head = Math.floor(limit * 0.6);
  const tail = limit - head;
  return `${trimmed.slice(0, head)}\n[…]\n${trimmed.slice(-tail)}`;
}
