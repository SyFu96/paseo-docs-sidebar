import { usePaseo, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSelect,
  SettingsSection,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { quoteSettings, type DefaultQuoteModel } from "../shared/quote-settings";

const MODEL_LOAD_TIMEOUT_MS = 12_000;
const MODEL_LOAD_RETRY_MS = 400;

interface QuoteProviderModel {
  id: string;
  label: string;
  thinking: ReadonlyArray<{ id: string; label: string }>;
  defaultThinking: string;
}

interface QuoteProviderMode {
  id: string;
  label: string;
  description?: string;
}

interface QuoteProviderOption {
  provider: string;
  label: string;
  models: readonly QuoteProviderModel[];
  modes: readonly QuoteProviderMode[];
}

const FOLLOW_MODEL = "";
const MODEL_DEFAULT_THINKING = "";
const AUTO_MODE = "";

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function snapshotLoading(snapshot: {
  entries: ReadonlyArray<{ enabled?: boolean; status?: string }>;
}): boolean {
  return snapshot.entries.some((entry) => entry.enabled !== false && entry.status === "loading");
}

/**
 * Settings screen for Docs sidebar, opened from Settings > Plugins or the Command Center.
 * Choosing a default quote model makes Quote & ask start with that model instead of following
 * the most recent agent in the workspace.
 */
export function QuoteSettingsScreen() {
  const paseo = usePaseo();
  const settings = useSettings(quoteSettings);
  const providers = useQuery({
    queryKey: ["docs-sidebar", "quote-settings", "providers"],
    queryFn: async (): Promise<QuoteProviderOption[]> => {
      const deadline = Date.now() + MODEL_LOAD_TIMEOUT_MS;
      let snapshot = await paseo.providers.snapshot();
      while (snapshotLoading(snapshot) && Date.now() < deadline) {
        await wait(MODEL_LOAD_RETRY_MS);
        snapshot = await paseo.providers.snapshot();
      }
      const results: QuoteProviderOption[] = [];
      for (const entry of snapshot.entries) {
        if (entry.enabled === false) continue;
        const models: QuoteProviderModel[] = [];
        for (const model of entry.models ?? []) {
          if (model.isSelectable === false) continue;
          const thinking = (model.thinkingOptions ?? []).map((option) => ({
            id: option.id,
            label: option.label,
          }));
          models.push({
            id: model.id,
            label: model.label || model.id,
            thinking,
            defaultThinking:
              model.defaultThinkingOptionId ??
              model.thinkingOptions?.find((option) => option.isDefault)?.id ??
              model.thinkingOptions?.[0]?.id ??
              "",
          });
        }
        if (models.length === 0) continue;
        results.push({
          provider: entry.provider,
          label: entry.label ?? entry.provider,
          models,
          modes: (entry.modes ?? []).map((mode) => ({
            id: mode.id,
            label: mode.label || mode.id,
            ...(mode.description ? { description: mode.description } : {}),
          })),
        });
      }
      return results;
    },
    staleTime: 60_000,
  });

  const saved = settings.status === "ready" ? settings.values.defaultModel : null;

  const providerOptions = useMemo(() => {
    const list = [...(providers.data ?? [])];
    if (saved && !list.some((item) => item.provider === saved.provider)) {
      list.push({
        provider: saved.provider,
        label: saved.providerLabel ?? saved.provider,
        models: [
          {
            id: saved.model,
            label: saved.modelLabel ?? saved.model,
            thinking: [],
            defaultThinking: "",
          },
        ],
        modes: saved.modeId
          ? [{ id: saved.modeId, label: saved.modeLabel ?? saved.modeId }]
          : [],
      });
    }
    return list;
  }, [providers.data, saved]);

  if (settings.status === "loading") {
    return (
      <SettingsSection title="引用提问">
        <SettingsCard>
          <SettingsRow label="正在读取设置…" />
        </SettingsCard>
      </SettingsSection>
    );
  }

  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <SettingsSection title="引用提问">
        <SettingsCard>
          <SettingsRow
            label={settings.status === "invalid" ? "设置内容无效" : "无法读取设置"}
            hint={settings.error}
          />
          <SettingsAction
            label="默认引用模型"
            actionLabel={settings.status === "invalid" ? "重置为默认" : "重试"}
            onPress={() => {
              if (settings.status === "invalid") void settings.reset();
              else void settings.reload();
            }}
          />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const selectedProvider = saved
    ? providerOptions.find((item) => item.provider === saved.provider)
    : undefined;
  const modelList = [...(selectedProvider?.models ?? [])];
  if (saved && !modelList.some((model) => model.id === saved.model)) {
    modelList.push({
      id: saved.model,
      label: saved.modelLabel ?? saved.model,
      thinking: [],
      defaultThinking: "",
    });
  }
  const selectedModel = saved
    ? modelList.find((model) => model.id === saved.model)
    : undefined;
  const thinkingList = selectedModel?.thinking ?? [];
  const allModes: QuoteProviderMode[] = [];
  for (const provider of providerOptions) {
    for (const mode of provider.modes) {
      if (!allModes.some((item) => item.id === mode.id)) allModes.push(mode);
    }
  }
  const modeList = [...allModes];
  const savedModeId = saved?.modeId ?? null;
  if (savedModeId && !modeList.some((mode) => mode.id === savedModeId)) {
    modeList.push({ id: savedModeId, label: saved?.modeLabel ?? savedModeId });
  }
  const selectedMode = savedModeId
    ? modeList.find((mode) => mode.id === savedModeId)
    : undefined;

  const saveDefault = (next: DefaultQuoteModel | null) => {
    if (settings.status !== "ready" || settings.saving) return;
    void settings.save({ defaultModel: next }, settings.revision);
  };

  const providerSelectOptions = [
    { label: "跟随最近 agent 的模型", value: FOLLOW_MODEL },
    ...providerOptions.map((item) => ({ label: item.label, value: item.provider })),
  ];

  const changeProvider = (provider: string) => {
    if (!provider) {
      saveDefault(null);
      return;
    }
    const info = providerOptions.find((item) => item.provider === provider);
    const first = info?.models[0];
    if (!info || !first) return;
    saveDefault({
      provider: info.provider,
      model: first.id,
      thinkingOptionId: null,
      modeId: saved?.modeId ?? null,
      ...(saved?.modeId && saved.modeLabel ? { modeLabel: saved.modeLabel } : {}),
      providerLabel: info.label,
      modelLabel: first.label,
    });
  };

  const changeModel = (modelId: string) => {
    if (!saved) return;
    const info = providerOptions.find((item) => item.provider === saved.provider);
    const model = info?.models.find((item) => item.id === modelId);
    if (!info || !model) return;
    saveDefault({
      ...saved,
      model: model.id,
      thinkingOptionId: null,
      providerLabel: info.label,
      modelLabel: model.label,
    });
  };

  const changeThinking = (thinkingId: string) => {
    if (!saved) return;
    saveDefault({
      ...saved,
      thinkingOptionId: thinkingId || null,
    });
  };

  const changeMode = (modeId: string) => {
    if (!saved) return;
    const next = modeId || null;
    const mode = next ? modeList.find((item) => item.id === next) : undefined;
    const { modeLabel: _oldModeLabel, ...rest } = saved;
    saveDefault({
      ...rest,
      modeId: next,
      ...(next ? { modeLabel: mode?.label ?? next } : {}),
    });
  };

  const modeHint = savedModeId
    ? `${selectedMode?.description ?? `新引用对话使用「${selectedMode?.label ?? savedModeId}」模式。`}当前选择的 provider 不支持该模式时，会自动回退到自动策略。`
    : "自动策略：优先 auto-review（自动审查），其次 auto，否则使用 provider 默认模式。Codex 引用对话因此默认走自动审查，减少确认弹窗；需要完全无确认可在上方选择 Full Access (full-access)。";

  const defaultSummary = saved
    ? `${saved.providerLabel ?? saved.provider} · ${saved.modelLabel ?? saved.model}${
        saved.thinkingOptionId ? ` · ${saved.thinkingOptionId}` : ""
      } · 模式：${
        saved.modeId ? (saved.modeLabel ?? saved.modeId) : "自动（优先 auto-review）"
      }`
    : "跟随最近 agent 的模型（未设置默认引用模型）";

  const modelsError = providers.isError
    ? `模型列表加载失败：${providers.error instanceof Error ? providers.error.message : String(providers.error)}`
    : null;

  return (
    <SettingsSection title="引用提问">
      <SettingsCard>
        <SettingsRow
          label="默认引用模型"
          hint="引用提问时默认使用这个模型，不再跟随当前会话的模型。选「跟随最近 agent 的模型」可恢复原行为；在引用卡片里仍可临时换模型。"
          error={settings.saveError}
        />
        <SettingsSelect
          label="Provider"
          value={saved?.provider ?? FOLLOW_MODEL}
          options={providerSelectOptions}
          disabled={settings.saving || providers.isPending}
          onValueChange={changeProvider}
        />
        <SettingsSelect
          label="模型"
          value={saved?.model ?? ""}
          options={
            modelList.length > 0
              ? modelList.map((model) => ({ label: model.label, value: model.id }))
              : [{ label: providers.isPending ? "正在加载模型…" : "没有可用模型", value: "" }]
          }
          disabled={!saved || settings.saving || modelList.length === 0}
          onValueChange={changeModel}
        />
        <SettingsSelect
          label="思考强度"
          hint="选「模型默认」时使用该模型自身的默认档位。"
          value={saved?.thinkingOptionId ?? MODEL_DEFAULT_THINKING}
          options={[
            { label: "模型默认", value: MODEL_DEFAULT_THINKING },
            ...thinkingList.map((option) => ({ label: option.label, value: option.id })),
          ]}
          disabled={!saved || settings.saving || thinkingList.length === 0}
          onValueChange={changeThinking}
        />
        <SettingsSelect
          label="模式"
          hint={modeHint}
          value={savedModeId ?? AUTO_MODE}
          options={[
            { label: "自动（优先 auto-review）", value: AUTO_MODE },
            ...modeList.map((mode) => ({
              label:
                mode.id === "auto"
                  ? `${mode.label} (auto)`
                  : `${mode.label} (${mode.id})`,
              value: mode.id,
            })),
          ]}
          disabled={!saved || settings.saving}
          onValueChange={changeMode}
        />
        <SettingsRow label="当前默认" hint={defaultSummary} />
        <SettingsAction
          label="恢复"
          actionLabel="跟随最近 agent 的模型"
          disabled={!saved || settings.saving}
          onPress={() => saveDefault(null)}
        />
        <SettingsAction
          label={modelsError ?? "模型列表"}
          actionLabel={providers.isFetching ? "正在刷新…" : "刷新模型列表"}
          disabled={providers.isFetching}
          onPress={() => void providers.refetch()}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
