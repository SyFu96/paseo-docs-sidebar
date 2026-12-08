import { z } from "zod";
import { docsLanguageSchema } from "./i18n";

/** A quote chat saved with the explorer tab, scoped by workspace. */
const quoteChatSchema = z.object({
  agentId: z.string().min(1),
  title: z.string().min(1),
  /** The first question; the child agent's timeline does not include the initial prompt. */
  question: z.string().max(4_000).optional().catch(undefined),
  /** The passage quoted for the first question, capped for display. */
  quote: z.string().max(4_000).optional().catch(undefined),
});

export type QuoteChat = z.infer<typeof quoteChatSchema>;

/** Returns a copy of `chats` with one workspace's quote chat set or removed. */
export function withQuoteChat(
  chats: Readonly<Record<string, QuoteChat>>,
  workspaceId: string,
  chat: QuoteChat | null,
): Record<string, QuoteChat> {
  const next = { ...chats };
  if (chat) next[workspaceId] = chat;
  else delete next[workspaceId];
  return next;
}

/** Persisted per explorer tab, so open documents and folders survive app reloads. */
export const docsPanelStateSchema = z.object({
  tabs: z.array(z.string()).max(30),
  active: z.string().nullable(),
  expanded: z.array(z.string()).max(300),
  showTree: z.boolean(),
  treeWidth: z.number().int().min(160).max(560).catch(236),
  source: z.boolean(),
  language: docsLanguageSchema.catch("zh"),
  /** Legacy single quote chat; migrated to `quoteChats` by the panel. */
  quoteChat: quoteChatSchema.nullable().catch(null),
  quoteChats: z.record(z.string(), quoteChatSchema).catch({}),
});

export type DocsPanelState = z.infer<typeof docsPanelStateSchema>;

export const DEFAULT_DOCS_PANEL_STATE: DocsPanelState = {
  tabs: [],
  active: null,
  expanded: [],
  showTree: true,
  treeWidth: 236,
  source: false,
  language: "zh",
  quoteChat: null,
  quoteChats: {},
};
