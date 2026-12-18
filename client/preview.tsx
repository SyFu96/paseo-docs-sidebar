import { useRpc } from "@getpaseo/plugin/client";
import { DocumentFrame, Loading, Markdown } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import {
  createElement,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Image, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  docKind,
  mimeType,
  readBytesRpc,
  readDocxRpc,
  readTextRpc,
  resolveDocLink,
} from "../shared/docs";
import { useDocxFind, type DocFindResult } from "./docx-find";
import { translateError } from "./i18n";
import { useDocsI18n } from "./i18n-react";
import { useDocumentUrl, useHtmlPreviewUrl, useHtmlUrl } from "./hooks";
import { useMarkdownImages } from "./markdown-images";
import { useRenderedMath } from "./markdown-math";
import { useSafeMarkdown } from "./safe-markdown";
import {
  clearTextFind,
  containsHtmlScript,
  findTextInContainer,
  injectMath,
  interceptLinkClicks,
} from "./web";

interface DocPreviewProps {
  root: string;
  hostId: string;
  path: string;
  sourceMode: boolean;
  theme: PluginTheme;
  compact: boolean;
  findQuery: string;
  findActive: number;
  onFindResult(result: DocFindResult): void;
  onOpenDoc(path: string): void;
  /** Present while the panel is editing this document's source text. */
  editing?: {
    draft: string;
    saving: boolean;
    error: string;
    onChangeText(text: string): void;
  } | null;
}

export function DocPreview({
  root,
  hostId,
  path,
  sourceMode,
  theme,
  compact,
  findQuery,
  findActive,
  onFindResult,
  onOpenDoc,
  editing,
}: DocPreviewProps) {
  const { t, language } = useDocsI18n();
  const kind = docKind(path);
  const readText = useRpc(readTextRpc);
  const readBytes = useRpc(readBytesRpc);
  const readDocx = useRpc(readDocxRpc);
  const wantsText = kind === "markdown" || kind === "text" || (kind === "html" && sourceMode);
  const wantsBytes = kind === "pdf" || kind === "image" || (kind === "html" && !sourceMode);

  const textQuery = useQuery({
    queryKey: ["docs", "text", hostId, root, path],
    queryFn: () => readText({ root, path }),
    enabled: wantsText,
    staleTime: 2_000,
  });
  const bytesQuery = useQuery({
    queryKey: ["docs", "bytes", hostId, root, path],
    queryFn: () => readBytes({ root, path }),
    enabled: wantsBytes,
    staleTime: 2_000,
  });
  const docxQuery = useQuery({
    queryKey: ["docs", "docx", hostId, root, path],
    queryFn: () => readDocx({ root, path }),
    enabled: kind === "docx",
    staleTime: 2_000,
  });
  const documentUrl = useDocumentUrl(
    kind === "html" && !sourceMode ? undefined : bytesQuery.data,
    mimeType(path),
  );
  const [runScripts, setRunScripts] = useState(true);
  useEffect(() => {
    setRunScripts(true);
  }, [path]);
  const htmlHasScripts = useMemo(
    () => (kind === "html" && bytesQuery.data ? containsHtmlScript(bytesQuery.data) : false),
    [kind, bytesQuery.data],
  );
  const htmlPreviewUrl = useHtmlPreviewUrl(
    kind === "html" && !sourceMode ? bytesQuery.data : undefined,
    runScripts && htmlHasScripts,
  );
  const docxUrl = useHtmlUrl(docxQuery.data?.html);
  const renderedMath = useRenderedMath({
    hostId,
    root,
    path,
    text: textQuery.data?.text ?? "",
    enabled: kind === "markdown" && !sourceMode,
  });
  const safeMarkdown = useSafeMarkdown({
    hostId,
    root,
    path,
    text: renderedMath.text,
    // Math placeholders must exist before sanitizing; otherwise this query would parse the raw
    // TeX text and the later math result would not replace already-cached sanitized text.
    enabled: kind === "markdown" && !sourceMode && !renderedMath.pending,
  });
  const markdownImages = useMarkdownImages({
    root,
    hostId,
    path,
    text: safeMarkdown.text,
    enabled:
      kind === "markdown" &&
      !sourceMode &&
      Boolean(textQuery.data) &&
      !safeMarkdown.pending &&
      !safeMarkdown.error,
  });

  const [linkContainer, setLinkContainer] = useState<unknown>(null);
  const [sourceRoot, setSourceRoot] = useState<unknown>(null);
  const [markdownFind, setMarkdownFind] = useState<{ count: number; limited: boolean }>({
    count: 0,
    limited: false,
  });
  const scrollView = useRef<ScrollView>(null);

  const docxFind = useDocxFind({
    hostId,
    root,
    path,
    query: findQuery,
    enabled: kind === "docx",
  });
  const docxFindUrl = useHtmlUrl(
    kind === "docx" && findQuery.trim() ? docxFind.html : undefined,
  );
  const searchable = kind === "markdown" || kind === "docx";
  const docxSearching = searchable && kind === "docx" && findQuery.trim().length > 0;
  const findCount = !searchable ? 0 : kind === "docx" ? (docxSearching ? docxFind.count : 0) : markdownFind.count;
  const findLimited = !searchable
    ? false
    : kind === "docx"
      ? docxSearching && docxFind.limited
      : markdownFind.limited;
  const findPending = docxSearching ? docxFind.pending : false;
  const findError = docxSearching ? docxFind.error : false;
  const docxDisplayUrl =
    findQuery.trim().length > 0 && docxFind.count > 0 && docxFindUrl
      ? `${docxFindUrl}#match-${Math.min(findActive, docxFind.count - 1)}`
      : docxUrl;

  useEffect(() => {
    scrollView.current?.scrollTo({ y: 0, animated: false });
  }, [path]);

  useEffect(() => {
    onFindResult({
      query: findQuery,
      count: findCount,
      limited: findLimited,
      pending: findPending,
      error: findError,
    });
  }, [onFindResult, findQuery, findCount, findLimited, findPending, findError]);

  useLayoutEffect(() => {
    return injectMath(linkContainer, renderedMath.formulas);
  }, [linkContainer, renderedMath.formulas]);

  // Paseo's Markdown opens document links in the workspace. Keep relative document links inside
  // this panel instead: resolve them against the current file and open a document tab.
  useEffect(() => {
    return interceptLinkClicks(linkContainer, (href) => {
      const target = resolveDocLink(path, href);
      if (!target || docKind(target) === "binary") return false;
      onOpenDoc(target);
      return true;
    });
  }, [linkContainer, path, sourceMode, onOpenDoc]);

  // This effect is declared after injectMath so it scans the final MathML DOM.
  useLayoutEffect(() => {
    if (kind !== "markdown") return;
    const result = findTextInContainer(
      sourceMode ? sourceRoot : linkContainer,
      findQuery,
      findActive,
    );
    setMarkdownFind((previous) =>
      previous.count === result.count && previous.limited === result.limited ? previous : result,
    );
    return () => clearTextFind();
  }, [
    kind,
    sourceMode,
    sourceRoot,
    linkContainer,
    findQuery,
    findActive,
    markdownImages.markdown,
    renderedMath.formulas,
  ]);

  const pane = (body: ReactNode) => <View style={{ flex: 1, minHeight: 0 }}>{body}</View>;

  if (kind === "binary") {
    return pane(<Notice theme={theme} text={t("preview.unsupported")} />);
  }

  if (wantsText) {
    if (textQuery.isPending) {
      return pane(<Centered><Loading /></Centered>);
    }
    if (textQuery.isError) {
      return pane(<Notice theme={theme} text={t("preview.readFailed", { path })} />);
    }
    if (editing) {
      return pane(
        <SourceEditor
          theme={theme}
          compact={compact}
          draft={editing.draft}
          saving={editing.saving}
          error={editing.error}
          onChangeText={editing.onChangeText}
        />,
      );
    }
    const { text, truncated } = textQuery.data;
    if (kind === "markdown" && !sourceMode) {
      if (renderedMath.pending || safeMarkdown.pending) {
        return pane(<Centered><Loading /></Centered>);
      }
      if (safeMarkdown.error) {
        return pane(<Notice theme={theme} text={t("preview.securityFailed")} />);
      }
      return pane(
        <ScrollView
          ref={scrollView}
          style={{ flex: 1, backgroundColor: theme.colors.surface2 }}
          contentContainerStyle={{ padding: compact ? 10 : 24 }}
        >
          {truncated ? <Notice theme={theme} text={t("preview.truncated")} /> : null}
          {!renderedMath.pending && renderedMath.warnings.length > 0 ? (
            <Notice theme={theme} text={renderedMath.warnings.join("；")} />
          ) : null}
          {!markdownImages.pending && markdownImages.failed > 0 ? (
            <Notice
              theme={theme}
              text={t("preview.imagesFailed", { count: markdownImages.failed })}
            />
          ) : null}
          <View
            ref={setLinkContainer}
            style={{
              width: "100%",
              maxWidth: 860,
              alignSelf: "center",
              backgroundColor: theme.colors.surface0,
              borderWidth: 1,
              borderColor: theme.colors.border,
              borderRadius: 12,
              paddingHorizontal: compact ? 18 : 44,
              paddingVertical: compact ? 18 : 40,
            }}
          >
            <Markdown>{markdownImages.markdown}</Markdown>
          </View>
        </ScrollView>,
      );
    }
    return pane(
      <SourceView
        text={text}
        theme={theme}
        compact={compact}
        truncated={truncated}
        containerRef={setSourceRoot}
      />,
    );
  }

  if (kind === "docx") {
    if (docxQuery.isPending) {
      return pane(<Centered><Loading /></Centered>);
    }
    if (docxQuery.isError) {
      return pane(
        <Notice
          theme={theme}
          text={
            translateError(language, docxQuery.error?.message ?? "") || t("preview.wordFailed")
          }
        />,
      );
    }
    const data = docxQuery.data;
    if (!data) return pane(<Notice theme={theme} text={t("preview.wordFailed")} />);
    if (!docxDisplayUrl) {
      return pane(<Notice theme={theme} text={t("preview.wordDesktopOnly")} />);
    }
    return pane(
      <View style={{ flex: 1, backgroundColor: "#ffffff" }}>
        {data.warnings.length > 0 ? (
          <Notice
            theme={theme}
            text={data.warnings.map((warning) => translateError(language, warning)).join("；")}
          />
        ) : null}
        <View style={{ flex: 1, minHeight: 0 }}>
          <DocumentFrame url={docxDisplayUrl} />
        </View>
      </View>,
    );
  }

  if (bytesQuery.isPending) {
    return pane(<Centered><Loading /></Centered>);
  }
  if (bytesQuery.isError) {
    return pane(<Notice theme={theme} text={t("preview.readFailed", { path })} />);
  }

  if (kind === "html" || kind === "pdf") {
    const previewUrl = kind === "html" ? htmlPreviewUrl : documentUrl;
    if (!previewUrl) {
      return pane(<Notice theme={theme} text={t("preview.desktopOnly")} />);
    }
    if (kind === "html" && htmlHasScripts) {
      return pane(
        <View style={{ flex: 1, backgroundColor: "#ffffff" }}>
          <ScriptToggleBar
            runScripts={runScripts}
            theme={theme}
            onToggle={() => setRunScripts((value) => !value)}
          />
          <View style={{ flex: 1, position: "relative" }}>
            {runScripts ? <ScriptFrame url={previewUrl} /> : <DocumentFrame url={previewUrl} />}
            {runScripts ? null : (
              <ScriptEnableOverlay onEnable={() => setRunScripts(true)} />
            )}
          </View>
        </View>,
      );
    }
    return pane(
      <View style={{ flex: 1, backgroundColor: "#ffffff" }}>
        <DocumentFrame url={previewUrl} />
      </View>,
    );
  }

  if (!documentUrl) {
    return pane(<Notice theme={theme} text={t("preview.imageDesktopOnly")} />);
  }
  return pane(
    <View style={{ flex: 1, padding: 16, backgroundColor: theme.colors.surface2 }}>
      <Image
        source={{ uri: documentUrl }}
        resizeMode="contain"
        style={{ flex: 1, width: "100%" }}
      />
    </View>,
  );
}

function ScriptFrame({ url }: { url: string }) {
  if (Platform.OS !== "web") return <DocumentFrame url={url} />;
  // Paseo's DocumentFrame uses sandbox="" (no scripts). Inline scripts need allow-scripts, while
  // the CSP still blocks network access and the missing allow-same-origin keeps the frame opaque.
  return createElement("iframe", {
    src: url,
    sandbox: "allow-scripts",
    referrerPolicy: "no-referrer",
    style: {
      display: "block",
      flex: 1,
      width: "100%",
      height: "100%",
      minHeight: 0,
      border: "none",
      backgroundColor: "#ffffff",
    },
  });
}

function ScriptToggleBar({
  runScripts,
  theme,
  onToggle,
}: {
  runScripts: boolean;
  theme: PluginTheme;
  onToggle(): void;
}) {
  const { t } = useDocsI18n();
  const label = runScripts ? t("preview.stopScripts") : t("preview.runScripts");
  const text = runScripts ? t("preview.scriptsEnabled") : t("preview.scriptsStopped");

  if (Platform.OS === "web") {
    // A native button avoids React Native Web's Pressable gesture layer swallowing clicks that sit
    // directly above an HTML iframe.
    return createElement(
      "button",
      {
        type: "button",
        onClick: onToggle,
        style: {
          display: "flex",
          alignItems: "center",
          gap: 8,
          width: "100%",
          padding: "6px 12px",
          border: "none",
          borderBottom: `1px solid ${theme.colors.border}`,
          background: theme.colors.surface1,
          color: theme.colors.foregroundMuted,
          font: "inherit",
          fontSize: 11,
          textAlign: "left",
          cursor: "pointer",
        },
      },
      [
        createElement("span", { key: "text", style: { flex: 1, minWidth: 0 } }, text),
        createElement(
          "span",
          {
            key: "action",
            style: {
              padding: "4px 8px",
              borderRadius: 4,
              background: theme.colors.surface2,
              color: theme.colors.foreground,
              whiteSpace: "nowrap",
            },
          },
          label,
        ),
      ],
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onToggle}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 6,
        backgroundColor: theme.colors.surface1,
        borderBottomWidth: 1,
        borderColor: theme.colors.border,
      }}
    >
      <Text
        numberOfLines={2}
        style={{ flex: 1, minWidth: 0, color: theme.colors.foregroundMuted, fontSize: 11 }}
      >
        {text}
      </Text>
      <Text
        style={{
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: 4,
          backgroundColor: theme.colors.surface2,
          color: theme.colors.foreground,
          fontSize: 11,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function ScriptEnableOverlay({ onEnable }: { onEnable(): void }) {
  const { t } = useDocsI18n();
  if (Platform.OS !== "web") return null;
  // The static preview is sandboxed without scripts, so its controls cannot react. This Web-only
  // click layer doubles as the opt-in: a click on the preview enables inline scripts.
  return createElement(
    "div",
    {
      onClick: onEnable,
      style: {
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        paddingTop: 12,
        cursor: "pointer",
        background: "transparent",
      },
    },
    createElement(
      "span",
      {
        style: {
          padding: "6px 10px",
          borderRadius: 999,
          background: "rgba(17, 24, 39, 0.82)",
          color: "#ffffff",
          fontSize: 11,
          fontFamily: "sans-serif",
          pointerEvents: "none",
        },
      },
      t("preview.enableChart"),
    ),
  );
}

function SourceEditor({
  theme,
  compact,
  draft,
  saving,
  error,
  onChangeText,
}: {
  theme: PluginTheme;
  compact: boolean;
  draft: string;
  saving: boolean;
  error: string;
  onChangeText(text: string): void;
}) {
  const { t } = useDocsI18n();
  const status = error || (saving ? t("panel.saving") : "");
  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View
        style={{
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        }}
      >
        <Text
          selectable
          style={{
            color: error ? theme.colors.foreground : theme.colors.foregroundMuted,
            fontSize: 11,
            lineHeight: 15,
            fontWeight: error ? "600" : "400",
          }}
        >
          {status || t("panel.editing")}
        </Text>
      </View>
      <TextInput
        multiline
        value={draft}
        onChangeText={onChangeText}
        editable={!saving}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        accessibilityLabel={t("panel.edit")}
        style={{
          flex: 1,
          minHeight: 0,
          margin: compact ? 8 : 12,
          padding: 12,
          color: theme.colors.foreground,
          backgroundColor: theme.colors.surface2,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 8,
          fontFamily: "monospace",
          fontSize: 12,
          lineHeight: 18,
          textAlignVertical: "top",
        }}
      />
    </View>
  );
}

function SourceView({
  text,
  theme,
  compact,
  truncated,
  containerRef,
}: {
  text: string;
  theme: PluginTheme;
  compact: boolean;
  truncated: boolean;
  containerRef: (node: unknown) => void;
}) {
  const { t } = useDocsI18n();
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: compact ? 12 : 20 }}
    >
      {truncated ? <Notice theme={theme} text={t("preview.truncated")} /> : null}
      <View ref={containerRef}>
        <Text
          selectable
          style={{
            color: theme.colors.foreground,
            fontFamily: "monospace",
            fontSize: 12,
            lineHeight: 18,
          }}
        >
          {text}
        </Text>
      </View>
    </ScrollView>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>{children}</View>;
}

function Notice({ theme, text }: { theme: PluginTheme; text: string }) {
  return (
    <View style={{ paddingHorizontal: 12, paddingVertical: 8 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{text}</Text>
    </View>
  );
}
