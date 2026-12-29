import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Model a new quote chat uses when the user has not picked another one in the quote card. */
export const defaultQuoteModelSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  /** Thinking option for the model; null uses the model's own default. */
  thinkingOptionId: z.string().min(1).nullable().default(null),
  /**
   * Agent mode for new quote chats. null picks the provider's "auto" mode when it has one,
   * otherwise the provider default. Set an explicit mode ID to pin another mode.
   */
  modeId: z.string().min(1).nullable().default(null),
  modeLabel: z.string().min(1).optional(),
  providerLabel: z.string().min(1).optional(),
  modelLabel: z.string().min(1).optional(),
});

export type DefaultQuoteModel = z.infer<typeof defaultQuoteModelSchema>;

/** Host-scoped plugin settings shared by every client of the daemon. */
export const quoteSettings = defineSettings({
  id: "quote",
  scope: "host",
  version: 1,
  schema: z.object({
    defaultModel: defaultQuoteModelSchema.nullable().default(null),
  }),
});

export type QuoteSettingsValues = z.infer<typeof quoteSettings.schema>;
