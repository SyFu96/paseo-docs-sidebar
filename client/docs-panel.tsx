import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import {
  usePaseo,
  useRpc,
  useSettings,
  useTabState,
  useWorkspace,
} from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, memo, type ComponentRef } from "react";
import { PanResponder, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  docKind,
  fileName,
  readQuoteImageRpc,
  readTextRpc,
  renderMathRpc,
  writeTextRpc,
} from "../shared/docs";
import { localImageMimeType } from "../shared/quote-image-source";
import { quoteSettings, type DefaultQuoteModel } from "../shared/quote-settings";
import { DocDrawer } from "./doc-drawer";
import { docIcon } from "./doc-icon";
import type { DocFindResult } from "./docx-find";
import {
  forgetDocsWorkspace,
  rememberDocsWorkspace,
  subscribeDocReveal,
  takeDocReveal,
} from "./doc-reveal";
import { FileTree } from "./file-tree";
import { DocPreview } from "./preview";
import type { WebContextEvent, WebContextNode } from "./dom-context";
import { ContextMenuItem } from "./context-menu-item";
import { translate, translateError, type DocsMessageKey } from "./i18n";
import { DocsI18nProvider, useDocsI18n } from "./i18n-react";
import { absolutePath } from "./path-utils";
import { DEFAULT_DOCS_PANEL_STATE, docsPanelStateSchema, withQuoteChat, type DocsPanelState } from "./state";
import { installDocQuote, interceptEscapeKey } from "./web";

const MIN_TREE_WIDTH = 160;
const MAX_TREE_WIDTH = 560;
const MIN_PREVIEW_WIDTH = 180;
const TAB_PATH_TESTID = "docs-tab-path:";
const TAB_MENU_WIDTH = 190;
const TAB_MENU_HEIGHT = 84;
const MAX_QUOTE_IMAGE_BYTES = 12 * 1024 * 1024;

const MemoFileTree = memo(FileTree);

interface DocFindState {
  path: string | null;
  query: string;
  active: number;
  count: number;
  limited: boolean;
  pending: boolean;
  error: boolean;
}

interface DocsEditState {
  path: string;
  draft: string;
  original: string;
  version: string;
  saving: boolean;
  error: string;
}

function isEditableDoc(path: string): boolean {
  const kind = docKind(path);
  return kind === "markdown" || kind === "text" || kind === "html";
}

const EMPTY_DOC_FIND: DocFindState = {
  path: null,
  query: "",
  active: 0,
  count: 0,
  limited: false,
  pending: false,
  error: false,
};

export function DocsPanel({ theme, layout, workspaceId, host, tab, navigation }: PluginWorkspacePanelProps) {
  const [state, setState] = useTabState(tab, docsPanelStateSchema, DEFAULT_DOCS_PANEL_STATE);
  const paseo = usePaseo();
  const renderMath = useRpc(renderMathRpc);
  const fetchQuoteImage = useRpc(readQuoteImageRpc);
  const readText = useRpc(readTextRpc);
  const writeText = useRpc(writeTextRpc);
  const settings = useSettings(quoteSettings);
  const defaultQuoteModel: DefaultQuoteModel | null =
    settings.status === "ready" ? settings.values.defaultModel : null;
  const defaultQuoteModelKey = defaultQuoteModel
    ? [
        defaultQuoteModel.provider,
        defaultQuoteModel.model,
        defaultQuoteModel.thinkingOptionId ?? "",
        defaultQuoteModel.modeId ?? "",
        defaultQuoteModel.modeLabel ?? "",
        defaultQuoteModel.providerLabel ?? "",
        defaultQuoteModel.modelLabel ?? "",
      ].join("\u001F")
    : "";
  const [editing, setEditing] = useState<DocsEditState | null>(null);
  const [panelNode, setPanelNode] = useState<unknown>(null);
  const [quoteSurface, setQuoteSurface] = useState<unknown>(null);
  const [quoteInitVersion, setQuoteInitVersion] = useState(0);
  const paseoRef = useRef(paseo);
  const renderMathRef = useRef(renderMath);
  const fetchQuoteImageRef = useRef(fetchQuoteImage);
  const navigationRef = useRef(navigation);
  paseoRef.current = paseo;
  renderMathRef.current = renderMath;
  fetchQuoteImageRef.current = fetchQuoteImage;
  navigationRef.current = navigation;
  const workspace = useWorkspace(workspaceId, (item) => ({
    directory: item.directory,
    name: item.name,
  }));
  const queryClient = useQueryClient();
  const root = workspace?.directory ?? null;
  const language = state.language;
  const t = useMemo(
    () =>
      (key: DocsMessageKey, vars?: Record<string, string | number>) =>
        translate(language, key, vars),
    [language],
  );
  const active = state.active;
  const editable = active ? isEditableDoc(active) : false;
  const sourceAvailable = active
    ? docKind(active) === "markdown" || docKind(active) === "html"
    : false;
  const findAvailable =
    Platform.OS === "web" && active
      ? docKind(active) === "markdown" || docKind(active) === "docx"
      : false;
  const [find, setFind] = useState<DocFindState>(EMPTY_DOC_FIND);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [treeMounted, setTreeMounted] = useState(state.showTree);

  const update = (patch: Partial<DocsPanelState>) => setState({ ...state, ...patch });

  const editTextQuery = useQuery({
    queryKey: ["docs", "text", host.id, root, active],
    queryFn: () => readText({ root: root ?? "", path: active ?? "" }),
    enabled: Boolean(root && active && editable),
    staleTime: 2_000,
  });

  const resetFind = () => setFind(EMPTY_DOC_FIND);
  const findQuery = useDebouncedFindQuery(active, find.query);
  const findActive = find.count > 0 ? find.active % find.count : 0;

  const changeFindQuery = (value: string) => {
    setFind({ ...EMPTY_DOC_FIND, path: active, query: value });
  };

  const reportFind = useCallback(
    (result: DocFindResult) => {
      setFind((previous) => {
        // A late result from the document that was open before this one must not replace the
        // current document's search state.
        if (previous.path !== active || previous.query !== result.query) return previous;
        if (
          previous.count === result.count &&
          previous.limited === result.limited &&
          previous.pending === result.pending &&
          previous.error === result.error
        ) {
          return previous;
        }
        const nextActive =
          result.count > 0 && previous.active < result.count ? previous.active : 0;
        return { ...previous, ...result, active: nextActive };
      });
    },
    [active],
  );

  const stepFind = (delta: number) => {
    setFind((previous) => {
      if (previous.path !== active || previous.count === 0) return previous;
      return {
        ...previous,
        active: (previous.active + delta + previous.count) % previous.count,
      };
    });
  };

  const [contentWidth, setContentWidth] = useState(0);
  const contentWidthRef = useRef(0);
  const updateRef = useRef(update);
  const compactRef = useRef(layout.compact);
  const treeWidthRef = useRef(state.treeWidth);
  const dragStartRef = useRef(state.treeWidth);
  const dragWidthRef = useRef<number | null>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const openDocRef = useRef<(path: string) => void>(() => {});
  const stateRef = useRef(state);
  const quoteChatsRef = useRef(state.quoteChats);
  updateRef.current = update;
  compactRef.current = layout.compact;
  stateRef.current = state;
  quoteChatsRef.current = state.quoteChats;

  const activeEdit = editing && editing.path === active ? editing : null;
  const canEdit =
    Boolean(active && editable && editTextQuery.data && !editTextQuery.data.truncated) &&
    !activeEdit;

  const startEdit = () => {
    if (!active || !editable || !editTextQuery.data || editTextQuery.data.truncated) return;
    setFind(EMPTY_DOC_FIND);
    setEditing({
      path: active,
      draft: editTextQuery.data.text,
      original: editTextQuery.data.text,
      version: editTextQuery.data.version,
      saving: false,
      error: "",
    });
    if (!stateRef.current.source) updateRef.current({ source: true });
  };

  const cancelEdit = () => setEditing(null);

  const changeEditDraft = useCallback((text: string) => {
    setEditing((current) => (current ? { ...current, draft: text, error: "" } : current));
  }, []);

  const saveEdit = async () => {
    const current = editing;
    if (!current || current.saving || !root) return;
    if (current.draft === current.original) {
      setEditing(null);
      return;
    }
    setEditing({ ...current, saving: true, error: "" });
    try {
      const saved = await writeText({
        root,
        path: current.path,
        text: current.draft,
        expectedVersion: current.version,
      });
      queryClient.setQueryData(["docs", "text", host.id, root, current.path], {
        text: current.draft,
        truncated: false,
        version: saved.version,
      });
      setEditing(null);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setEditing((latest) =>
        latest && latest.path === current.path
          ? { ...latest, saving: false, error: translateError(language, message) }
          : latest,
      );
    }
  };

  useEffect(() => {
    setEditing((current) =>
      current && (current.path !== active || !editable) ? null : current,
    );
  }, [active, editable]);

  // Replies often end with a local image. The daemon resolves it inside the workspace or Paseo's
  // own attachment folders, so a reply cannot pick an arbitrary directory to read from.
  const readQuoteImage = async (source: string) => {
    if (!root) return null;
    const mime = localImageMimeType(source);
    if (!mime) return null;
    const bytes = await fetchQuoteImageRef.current({
      root,
      basePath: stateRef.current.active,
      source,
    });
    if (bytes.length === 0 || bytes.length > MAX_QUOTE_IMAGE_BYTES) return null;
    return { bytes, mimeType: mime };
  };

  // The selection bar is installed once per mounted preview. The callbacks read refs, so the
  // active document and host navigation stay current without reinstalling the overlay. Editing
  // removes the bar so selecting text in the editor stays native.
  useEffect(() => {
    if (!panelNode || !quoteSurface || activeEdit) return;
    return installDocQuote({
      container: panelNode,
      surface: quoteSurface,
      workspaceId,
      workspaceRoot: root ?? undefined,
      language,
      getPaseo: () => paseoRef.current,
      renderMath: (text) => renderMathRef.current({ text }),
      resolveImage: readQuoteImage,
      documentPath: () => stateRef.current.active,
      initialChat: quoteChatsRef.current[workspaceId] ?? null,
      onChatChange: (chat) => {
        const current = stateRef.current.quoteChats ?? {};
        updateRef.current({
          quoteChats: withQuoteChat(current, workspaceId, chat),
          quoteChat: null,
        });
      },
      openAgent: navigation
        ? (agentId) => navigationRef.current?.openAgent({ agentId })
        : undefined,
      defaultModel: defaultQuoteModel,
    });
  }, [
    panelNode,
    quoteSurface,
    workspaceId,
    root,
    language,
    Boolean(navigation),
    quoteInitVersion,
    Boolean(activeEdit),
    defaultQuoteModelKey,
  ]);

  // v1.6.6 and earlier stored one quote chat without its workspace. Resolve the child agent's
  // workspace once and move it into the per-workspace map, so switching workspaces cannot show
  // another workspace's pill.
  const legacyQuoteMigrated = useRef(false);
  useEffect(() => {
    if (legacyQuoteMigrated.current) return;
    legacyQuoteMigrated.current = true;
    const legacy = stateRef.current.quoteChat;
    if (!legacy) return;
    void paseoRef.current.agents
      .ref(legacy.agentId)
      .refresh()
      .then((result) => {
        const ownerWorkspace = result?.agent.workspaceId;
        if (!ownerWorkspace) {
          updateRef.current({ quoteChat: null });
          return;
        }
        const current = stateRef.current.quoteChats ?? {};
        if (current[ownerWorkspace]) {
          updateRef.current({ quoteChat: null });
          return;
        }
        updateRef.current({
          quoteChats: withQuoteChat(current, ownerWorkspace, legacy),
          quoteChat: null,
        });
        setQuoteInitVersion((value) => value + 1);
      })
      .catch(() => {
        updateRef.current({ quoteChat: null });
      });
  }, []);

  const maxTreeWidth =
    contentWidth > 0
      ? Math.max(MIN_TREE_WIDTH, Math.min(MAX_TREE_WIDTH, contentWidth - MIN_PREVIEW_WIDTH))
      : MAX_TREE_WIDTH;
  const treeWidth = Math.min(dragWidth ?? state.treeWidth, maxTreeWidth);
  treeWidthRef.current = treeWidth;

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !compactRef.current,
        onMoveShouldSetPanResponder: () => !compactRef.current,
        onPanResponderGrant: () => {
          dragStartRef.current = treeWidthRef.current;
        },
        onPanResponderMove: (_event, gesture) => {
          const max =
            contentWidthRef.current > 0
              ? Math.max(
                  MIN_TREE_WIDTH,
                  Math.min(MAX_TREE_WIDTH, contentWidthRef.current - MIN_PREVIEW_WIDTH),
                )
              : MAX_TREE_WIDTH;
          const next = Math.max(
            MIN_TREE_WIDTH,
            Math.min(max, dragStartRef.current + gesture.dx),
          );
          dragWidthRef.current = next;
          setDragWidth(next);
        },
        onPanResponderRelease: () => {
          const width = dragWidthRef.current;
          dragWidthRef.current = null;
          setDragWidth(null);
          if (width !== null) updateRef.current({ treeWidth: width });
        },
        onPanResponderTerminate: () => {
          dragWidthRef.current = null;
          setDragWidth(null);
        },
        onPanResponderTerminationRequest: () => false,
      }),
    [],
  );

  const openDoc = (path: string) => {
    if (path !== active) resetFind();
    setDrawerOpen(false);
    const tabs = state.tabs.includes(path)
      ? state.tabs
      : [...state.tabs, path].slice(-24);
    update({ tabs, active: path, source: false });
  };

  const closeDoc = (path: string) => {
    if (state.active === path) resetFind();
    const index = state.tabs.indexOf(path);
    const tabs = state.tabs.filter((item) => item !== path);
    const nextActive =
      state.active === path ? (tabs[index] ?? tabs[index - 1] ?? null) : state.active;
    if (tabs.length === 0) setDrawerOpen(false);
    update({ tabs, active: nextActive });
  };

  const selectDoc = (path: string) => {
    if (path !== active) resetFind();
    update({ active: path });
    setDrawerOpen(false);
  };

  const closeOtherDocs = () => {
    update({ tabs: active ? [active] : [], active });
    setDrawerOpen(false);
  };

  const closeAllDocs = () => {
    resetFind();
    update({ tabs: [], active: null });
    setDrawerOpen(false);
  };

  openDocRef.current = openDoc;
  const openTreeDoc = useCallback((path: string) => {
    openDocRef.current(path);
  }, []);

  useEffect(() => {
    if (state.showTree) setTreeMounted(true);
  }, [state.showTree]);

  // The client-level link interceptor sends chat document links here. Keeping the queue in the
  // panel scopes a reveal to its workspace and lets the panel open the tab once it is mounted.
  useEffect(() => {
    if (!root) return;
    rememberDocsWorkspace(workspaceId, root);
    const pending = takeDocReveal(workspaceId);
    if (pending) openDocRef.current(pending.path);
    const unsubscribe = subscribeDocReveal((reveal) => {
      if (reveal.workspaceId !== workspaceId) return;
      const next = takeDocReveal(workspaceId);
      if (next) openDocRef.current(next.path);
    });
    return () => {
      unsubscribe();
      forgetDocsWorkspace(workspaceId);
    };
  }, [workspaceId, root]);

  const toggleFolder = useCallback((path: string) => {
    const expanded = stateRef.current.expanded;
    updateRef.current({
      expanded: expanded.includes(path)
        ? expanded.filter((item) => item !== path)
        : [...expanded, path],
    });
  }, []);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["docs"] });
  };

  if (!workspace || !root) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.surface0 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {t("panel.workspaceUnavailable")}
        </Text>
      </View>
    );
  }

  return (
    <DocsI18nProvider language={language}>
    <View
      ref={setPanelNode}
      nativeID="docs-sidebar-panel"
      style={{ flex: 1, minWidth: 0, backgroundColor: theme.colors.surface0 }}
    >
      <DocTabs
        root={root}
        tabs={state.tabs}
        active={active}
        theme={theme}
        onSelect={selectDoc}
        onClose={closeDoc}
        onOpenDrawer={() => setDrawerOpen((open) => !open)}
        drawerOpen={drawerOpen}
      />
      <View
        style={{
          height: 34,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 8,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        }}
      >
        {state.showTree ? null : (
          <IconButton
            theme={theme}
            icon="PanelLeftOpen"
            label={t("panel.showTree")}
            onPress={() => {
              setTreeMounted(true);
              update({ showTree: true });
            }}
          />
        )}
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            style={{ flex: 1, minWidth: 0, color: theme.colors.foregroundMuted, fontSize: 12 }}
          >
            {workspace.name}
          </Text>
          {findAvailable && !activeEdit ? (
            <DocFindField
              theme={theme}
              compact={layout.compact}
              query={find.query}
              active={findActive}
              count={find.count}
              limited={find.limited}
              pending={find.pending}
              error={find.error}
              onChangeQuery={changeFindQuery}
              onPrevious={() => stepFind(-1)}
              onNext={() => stepFind(1)}
            />
          ) : null}
        </View>
        {sourceAvailable && !activeEdit ? (
          <IconButton
            theme={theme}
            icon={state.source ? "Eye" : "Code2"}
            label={t(state.source ? "panel.showRendered" : "panel.showSource")}
            onPress={() => update({ source: !state.source })}
          />
        ) : null}
        {activeEdit ? (
          <>
            <IconButton
              theme={theme}
              icon="Check"
              label={t("panel.save")}
              disabled={activeEdit.saving || activeEdit.draft === activeEdit.original}
              onPress={() => void saveEdit()}
            />
            <IconButton
              theme={theme}
              icon="X"
              label={t("panel.cancel")}
              disabled={activeEdit.saving}
              onPress={cancelEdit}
            />
          </>
        ) : (
          <>
            {canEdit ? (
              <IconButton
                theme={theme}
                icon="Pencil"
                label={t("panel.edit")}
                onPress={startEdit}
              />
            ) : null}
            <IconButton
              theme={theme}
              icon="RefreshCw"
              label={t("panel.refresh")}
              onPress={refresh}
            />
          </>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(
            language === "zh" ? "language.switchToEnglish" : "language.switchToChinese",
          )}
          onPress={() => update({ language: language === "zh" ? "en" : "zh" })}
          style={({ pressed }) => ({
            height: 26,
            minWidth: 30,
            paddingHorizontal: 6,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 6,
            backgroundColor: pressed ? theme.colors.surface2 : "transparent",
          })}
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
            {language === "zh" ? "EN" : "中"}
          </Text>
        </Pressable>
      </View>
      <View
        onLayout={(event) => {
          const width = event.nativeEvent.layout.width;
          contentWidthRef.current = width;
          setContentWidth(width);
        }}
        style={{
          flex: 1,
          minHeight: 0,
          flexDirection: layout.compact ? "column" : "row",
        }}
      >
        {treeMounted ? (
          <View
            style={{
              width: layout.compact ? "100%" : treeWidth,
              flex: layout.compact ? 1 : undefined,
              minHeight: 0,
              backgroundColor: theme.colors.surface1,
              display: state.showTree ? "flex" : "none",
            }}
          >
            <View
              style={{
                height: 30,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                paddingHorizontal: 10,
                borderBottomWidth: 1,
                borderColor: theme.colors.border,
              }}
            >
              <Icon name="FolderOpen" size={13} color={theme.colors.foregroundMuted} />
              <View style={{ flex: 1 }} />
              <IconButton
                theme={theme}
                icon="PanelLeftClose"
                label={t("panel.hideTree")}
                onPress={() => update({ showTree: false })}
              />
            </View>
            <MemoFileTree
              root={root}
              hostId={host.id}
              active={active}
              expanded={state.expanded}
              theme={theme}
              onToggle={toggleFolder}
              onOpen={openTreeDoc}
            />
          </View>
        ) : null}
        {state.showTree && !layout.compact ? (
          <View
            {...panResponder.panHandlers}
            accessibilityRole="adjustable"
            accessibilityLabel={t("panel.resizeTree")}
            style={{
              width: 8,
              marginHorizontal: -4,
              alignSelf: "stretch",
              alignItems: "center",
              justifyContent: "center",
              // react-native-web supports the CSS resize cursor; RN's type only lists auto/pointer.
              cursor: "col-resize" as "pointer",
              zIndex: 1,
            }}
          >
            <View
              style={{
                width: 1,
                alignSelf: "stretch",
                backgroundColor:
                  dragWidth !== null ? theme.colors.foregroundMuted : theme.colors.border,
              }}
            />
          </View>
        ) : null}
        {layout.compact && state.showTree ? null : active ? (
          <View ref={setQuoteSurface} style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            <DocPreview
              root={root}
              hostId={host.id}
              path={active}
              sourceMode={state.source}
              theme={theme}
              compact={layout.compact}
              findQuery={findQuery}
              findActive={findActive}
              onFindResult={reportFind}
              onOpenDoc={openDoc}
              editing={
                activeEdit
                  ? {
                      draft: activeEdit.draft,
                      saving: activeEdit.saving,
                      error: activeEdit.error,
                      onChangeText: changeEditDraft,
                    }
                  : null
              }
            />
          </View>
        ) : (
          <View
            style={{
              flex: 1,
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              backgroundColor: theme.colors.surface2,
            }}
          >
            <Icon name="BookOpen" size={28} color={theme.colors.foregroundMuted} />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              {t("panel.chooseFile")}
            </Text>
          </View>
        )}
      </View>
      {drawerOpen ? (
        <DocDrawer
          tabs={state.tabs}
          active={active}
          theme={theme}
          compact={layout.compact}
          onClose={() => setDrawerOpen(false)}
          onSelect={selectDoc}
          onCloseDoc={closeDoc}
          onCloseOthers={closeOtherDocs}
          onCloseAll={closeAllDocs}
        />
      ) : null}
    </View>
    </DocsI18nProvider>
  );
}

function DocTabs({
  root,
  tabs,
  active,
  theme,
  onSelect,
  onClose,
  onOpenDrawer,
  drawerOpen,
}: {
  root: string;
  tabs: readonly string[];
  active: string | null;
  theme: PluginTheme;
  onSelect(path: string): void;
  onClose(path: string): void;
  onOpenDrawer(): void;
  drawerOpen: boolean;
}) {
  const { t } = useDocsI18n();
  const toast = useToast();
  const [menu, setMenu] = useState<{ path: string; x: number; y: number } | null>(null);
  const stripRef = useRef<ComponentRef<typeof View>>(null);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const node = stripRef.current as unknown as WebContextNode | null;
    if (!node?.addEventListener) return;
    const handleContextMenu = (event: WebContextEvent) => {
      const target = event.target?.closest?.(`[data-testid^="${TAB_PATH_TESTID}"]`);
      const testID = target?.getAttribute("data-testid");
      const path = testID?.slice(TAB_PATH_TESTID.length);
      if (!path) return;
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      setMenu({
        path,
        x: Math.max(6, Math.min(event.clientX - rect.left, rect.width - TAB_MENU_WIDTH - 6)),
        y: rect.height,
      });
    };
    node.addEventListener("contextmenu", handleContextMenu);
    return () => node.removeEventListener("contextmenu", handleContextMenu);
  }, []);

  useEffect(() => {
    if (!menu) return;
    return interceptEscapeKey(() => setMenu(null));
  }, [menu]);

  const copyPath = (path: string, absolute: boolean) => {
    setMenu(null);
    const value = absolute ? absolutePath(root, path) : path;
    void copyText(value)
      .then(() => toast.show(t("tree.copied"), { variant: "success", durationMs: 1600 }))
      .catch(() => toast.error(t("tree.copyFailed")));
  };

  const scroll = useRef<ScrollView>(null);
  const positions = useRef(new Map<string, { x: number; width: number }>());

  const revealActive = () => {
    if (!active) return;
    const position = positions.current.get(active);
    if (!position) return;
    scroll.current?.scrollTo({ x: Math.max(0, position.x - 12), animated: true });
  };

  useEffect(() => {
    revealActive();
  }, [active, tabs]);

  return (
    <View
      ref={stripRef}
      style={{
        height: 36,
        position: "relative",
        zIndex: 10,
        flexDirection: "row",
        borderBottomWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <ScrollView
        ref={scroll}
        horizontal
        showsHorizontalScrollIndicator={false}
        onScrollBeginDrag={() => setMenu(null)}
        style={{ flex: 1, minWidth: 0 }}
        contentContainerStyle={{ flexGrow: 1 }}
      >
        {tabs.map((path) => {
          const selected = active === path;
          return (
            <View
              key={path}
              testID={`${TAB_PATH_TESTID}${path}`}
              onLayout={(event) => {
                const { x, width } = event.nativeEvent.layout;
                positions.current.set(path, { x, width });
                if (path === active) revealActive();
              }}
              style={{
                height: 36,
                flexDirection: "row",
                alignItems: "center",
                borderRightWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: selected ? theme.colors.surface0 : "transparent",
              }}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={path}
                accessibilityHint={selected ? t("tabs.clickActiveToCopy") : undefined}
                onPress={() => {
                  if (selected) {
                    copyPath(path, false);
                    return;
                  }
                  setMenu(null);
                  onSelect(path);
                }}
                style={{ height: 36, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 10 }}
              >
                <Icon
                  name={docIcon(path)}
                  size={12}
                  color={selected ? theme.colors.foreground : theme.colors.foregroundMuted}
                />
                <Text
                  numberOfLines={1}
                  style={{
                    maxWidth: 170,
                    color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
                    fontSize: 12,
                  }}
                >
                  {fileName(path)}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("panel.closeDoc", { name: fileName(path) })}
                onPress={() => onClose(path)}
                style={{ width: 24, height: 28, alignItems: "center", justifyContent: "center" }}
              >
                <Icon name="X" size={12} color={theme.colors.foregroundMuted} />
              </Pressable>
            </View>
          );
        })}
      </ScrollView>
      {tabs.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("panel.allDocs", { count: tabs.length })}
          onPress={onOpenDrawer}
          style={({ pressed }) => ({
            height: 36,
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 8,
            borderLeftWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: drawerOpen
              ? theme.colors.surface2
              : pressed
                ? theme.colors.surface1
                : "transparent",
          })}
        >
          <Icon name="List" size={13} color={theme.colors.foregroundMuted} />
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {t("panel.allTabs", { count: tabs.length })}
          </Text>
        </Pressable>
      ) : null}
      {menu ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("tree.closeMenu")}
            onPress={() => setMenu(null)}
            style={{
              position: "absolute",
              top: 0,
              right: 0,
              bottom: -TAB_MENU_HEIGHT - 8,
              left: 0,
              zIndex: 70,
            }}
          />
          <View
            style={{
              position: "absolute",
              left: menu.x,
              top: menu.y,
              zIndex: 80,
              minWidth: TAB_MENU_WIDTH,
              paddingVertical: 4,
              borderWidth: 1,
              borderColor: theme.colors.border,
              borderRadius: 8,
              backgroundColor: theme.colors.surface0,
              shadowColor: "#000000",
              shadowOpacity: 0.18,
              shadowRadius: 12,
              shadowOffset: { width: 0, height: 4 },
              elevation: 8,
            }}
          >
            <ContextMenuItem
              theme={theme}
              label={t("tree.copyRelative")}
              onPress={() => copyPath(menu.path, false)}
            />
            <ContextMenuItem
              theme={theme}
              label={t("tree.copyAbsolute")}
              onPress={() => copyPath(menu.path, true)}
            />
          </View>
        </>
      ) : null}
    </View>
  );
}

function IconButton({
  theme,
  icon,
  label,
  onPress,
  disabled = false,
}: {
  theme: PluginTheme;
  icon: string;
  label: string;
  onPress(): void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        width: 26,
        height: 26,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 6,
        opacity: disabled ? 0.35 : 1,
        backgroundColor: pressed && !disabled ? theme.colors.surface2 : "transparent",
      })}
    >
      <Icon name={icon} size={14} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}

/**
 * The search field is kept in the document toolbar instead of relying on Ctrl/Cmd+F, because
 * Paseo handles that shortcut before panel content sees it. Debouncing is keyed by document so a
 * new tab never receives the previous document's query.
 */
function useDebouncedFindQuery(path: string | null, query: string): string {
  const [debounced, setDebounced] = useState({ path, query });
  useEffect(() => {
    if (query.length === 0) {
      setDebounced({ path, query });
      return;
    }
    const timer = setTimeout(() => setDebounced({ path, query }), 150);
    return () => clearTimeout(timer);
  }, [path, query]);
  return debounced.path === path ? debounced.query : "";
}

function DocFindField({
  theme,
  compact,
  query,
  active,
  count,
  limited,
  pending,
  error,
  onChangeQuery,
  onPrevious,
  onNext,
}: {
  theme: PluginTheme;
  compact: boolean;
  query: string;
  active: number;
  count: number;
  limited: boolean;
  pending: boolean;
  error: boolean;
  onChangeQuery(value: string): void;
  onPrevious(): void;
  onNext(): void;
}) {
  const { t } = useDocsI18n();
  const status = pending
    ? "…"
    : error
      ? t("panel.findFailed")
      : query.trim()
        ? `${count > 0 ? active + 1 : 0} / ${count}${limited ? "+" : ""}`
        : "";
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const focusInput = () => {
    // Keep typing and Enter-to-next available after clicking one of the field buttons.
    input.current?.focus();
  };
  return (
    <View
      style={{
        height: 26,
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
        flexGrow: 0,
        flexShrink: 1,
        flexBasis: compact ? 160 : 300,
        maxWidth: 420,
        minWidth: 120,
        paddingLeft: 6,
        paddingRight: 2,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
      }}
    >
      <Icon name="Search" size={12} color={theme.colors.foregroundMuted} />
      <TextInput
        ref={input}
        value={query}
        onChangeText={onChangeQuery}
        placeholder={t("panel.findPlaceholder")}
        placeholderTextColor={theme.colors.foregroundMuted}
        accessibilityLabel={t("panel.findPlaceholder")}
        maxLength={200}
        autoCapitalize="none"
        autoCorrect={false}
        blurOnSubmit={false}
        returnKeyType="search"
        onSubmitEditing={onNext}
        onKeyPress={(event) => {
          if (event.nativeEvent.key === "Escape") onChangeQuery("");
        }}
        style={{
          flex: 1,
          minWidth: 0,
          height: 24,
          paddingHorizontal: 4,
          paddingVertical: 0,
          color: theme.colors.foreground,
          fontSize: 12,
          backgroundColor: "transparent",
        }}
      />
      {status ? (
        <Text
          numberOfLines={1}
          style={{
            minWidth: 34,
            color: theme.colors.foregroundMuted,
            fontSize: 10,
            textAlign: "right",
          }}
        >
          {status}
        </Text>
      ) : null}
      <FindStepButton
        theme={theme}
        icon="ChevronUp"
        label={t("panel.previousMatch")}
        disabled={count === 0}
        onPress={() => {
          onPrevious();
          focusInput();
        }}
      />
      <FindStepButton
        theme={theme}
        icon="ChevronDown"
        label={t("panel.nextMatch")}
        disabled={count === 0}
        onPress={() => {
          onNext();
          focusInput();
        }}
      />
      {query.length > 0 ? (
        <FindStepButton
          theme={theme}
          icon="X"
          label={t("panel.clearFind")}
          onPress={() => {
            onChangeQuery("");
            focusInput();
          }}
        />
      ) : null}
    </View>
  );
}

function FindStepButton({
  theme,
  icon,
  label,
  disabled,
  onPress,
}: {
  theme: PluginTheme;
  icon: string;
  label: string;
  disabled?: boolean;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        width: 18,
        height: 22,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 4,
        opacity: disabled ? 0.35 : 1,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <Icon name={icon} size={11} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}
