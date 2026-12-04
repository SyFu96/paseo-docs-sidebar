import { useRpc } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  docKind,
  listDirectoryRpc,
  searchFilesRpc,
  type FileEntry,
} from "../shared/docs";
import { useDebouncedValue } from "./hooks";
import { useDocsI18n } from "./i18n-react";
import { interceptEscapeKey } from "./web";

const ROW_HEIGHT = 28;
const INDENT = 14;
const TREE_PATH_TESTID = "docs-tree-path:";
const CONTEXT_MENU_WIDTH = 190;
const CONTEXT_MENU_HEIGHT = 84;

interface TreeContextEvent {
  preventDefault(): void;
  clientX: number;
  clientY: number;
  target:
    | {
        closest(selector: string): { getAttribute(name: string): string | null } | null;
      }
    | null;
}

interface TreeContextNode {
  addEventListener(type: "contextmenu", listener: (event: TreeContextEvent) => void): void;
  removeEventListener(type: "contextmenu", listener: (event: TreeContextEvent) => void): void;
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
}

interface FileTreeProps {
  root: string;
  hostId: string;
  active: string | null;
  expanded: readonly string[];
  theme: PluginTheme;
  onToggle(path: string): void;
  onOpen(path: string): void;
}

export function FileTree({ root, hostId, active, expanded, theme, onToggle, onOpen }: FileTreeProps) {
  const { t } = useDocsI18n();
  const toast = useToast();
  const [filter, setFilter] = useState("");
  const [menu, setMenu] = useState<{ path: string; x: number; y: number } | null>(null);
  const treeRef = useRef<ComponentRef<typeof View>>(null);
  const query = useDebouncedValue(filter.trim(), 200);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const node = treeRef.current as unknown as TreeContextNode | null;
    if (!node?.addEventListener) return;
    const handleContextMenu = (event: TreeContextEvent) => {
      const target = event.target?.closest?.(`[data-testid^="${TREE_PATH_TESTID}"]`);
      const testID = target?.getAttribute("data-testid");
      const path = testID?.slice(TREE_PATH_TESTID.length);
      if (!path) return;
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      setMenu({
        path,
        x: Math.max(
          6,
          Math.min(event.clientX - rect.left, rect.width - CONTEXT_MENU_WIDTH - 6),
        ),
        y: Math.max(
          6,
          Math.min(event.clientY - rect.top, rect.height - CONTEXT_MENU_HEIGHT - 6),
        ),
      });
    };
    node.addEventListener("contextmenu", handleContextMenu);
    return () => node.removeEventListener("contextmenu", handleContextMenu);
  }, []);

  useEffect(() => {
    if (!menu) return;
    return interceptEscapeKey(() => setMenu(null));
  }, [menu]);

  const copyPath = (relative: string, absolute: boolean) => {
    const value = absolute ? absolutePath(root, relative) : relative;
    setMenu(null);
    void copyText(value)
      .then(() => toast.show(t("tree.copied"), { variant: "success", durationMs: 1600 }))
      .catch(() => toast.error(t("tree.copyFailed")));
  };

  return (
    <View ref={treeRef} style={{ flex: 1, minWidth: 0, position: "relative" }}>
      <View style={{ paddingHorizontal: 8, paddingBottom: 6 }}>
        <TextInput
          value={filter}
          onChangeText={setFilter}
          placeholder={t("tree.filter")}
          placeholderTextColor={theme.colors.foregroundMuted}
          style={{
            height: 28,
            paddingHorizontal: 8,
            borderRadius: 6,
            backgroundColor: theme.colors.surface2,
            color: theme.colors.foreground,
            fontSize: 12,
          }}
        />
      </View>
      {query.length > 0 ? (
        <SearchResults
          root={root}
          hostId={hostId}
          query={query}
          active={active}
          theme={theme}
          onOpen={onOpen}
          onScrollStart={() => setMenu(null)}
        />
      ) : (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingBottom: 12 }}
          onScrollBeginDrag={() => setMenu(null)}
        >
          <DirectoryChildren
            root={root}
            hostId={hostId}
            dirPath=""
            depth={0}
            active={active}
            expanded={expanded}
            theme={theme}
            onToggle={onToggle}
            onOpen={onOpen}
          />
        </ScrollView>
      )}
      {menu ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("tree.closeMenu")}
            onPress={() => setMenu(null)}
            style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 70 }}
          />
          <View
            style={{
              position: "absolute",
              left: menu.x,
              top: menu.y,
              zIndex: 80,
              minWidth: CONTEXT_MENU_WIDTH,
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

interface DirectoryChildrenProps {
  root: string;
  hostId: string;
  dirPath: string;
  depth: number;
  active: string | null;
  expanded: readonly string[];
  theme: PluginTheme;
  onToggle(path: string): void;
  onOpen(path: string): void;
}

function DirectoryChildren({
  root,
  hostId,
  dirPath,
  depth,
  active,
  expanded,
  theme,
  onToggle,
  onOpen,
}: DirectoryChildrenProps) {
  const { t } = useDocsI18n();
  const listDirectory = useRpc(listDirectoryRpc);
  const listing = useQuery({
    queryKey: ["docs", "list", hostId, root, dirPath],
    queryFn: () => listDirectory({ root, path: dirPath }),
    staleTime: 10_000,
  });
  if (listing.isPending) {
    return <MutedRow depth={depth} theme={theme} label={t("tree.loading")} />;
  }
  if (listing.isError) {
    return <MutedRow depth={depth} theme={theme} label={t("tree.loadFailed")} />;
  }
  return (
    <>
      {listing.data.entries.map((entry) =>
        entry.kind === "directory" ? (
          <View key={entry.path}>
            <TreeRow
              depth={depth}
              theme={theme}
              icon={expanded.includes(entry.path) ? "ChevronDown" : "ChevronRight"}
              folder
              label={entry.name}
              active={false}
              onPress={() => onToggle(entry.path)}
            />
            {expanded.includes(entry.path) ? (
              <DirectoryChildren
                root={root}
                hostId={hostId}
                dirPath={entry.path}
                depth={depth + 1}
                active={active}
                expanded={expanded}
                theme={theme}
                onToggle={onToggle}
                onOpen={onOpen}
              />
            ) : null}
          </View>
        ) : (
          <FileRow
            key={entry.path}
            depth={depth}
            theme={theme}
            entry={entry}
            active={active === entry.path}
            onPress={() => onOpen(entry.path)}
          />
        ),
      )}
    </>
  );
}

function SearchResults({
  root,
  hostId,
  query,
  active,
  theme,
  onOpen,
  onScrollStart,
}: {
  root: string;
  hostId: string;
  query: string;
  active: string | null;
  theme: PluginTheme;
  onOpen(path: string): void;
  onScrollStart(): void;
}) {
  const { t } = useDocsI18n();
  const searchFiles = useRpc(searchFilesRpc);
  const results = useQuery({
    queryKey: ["docs", "search", hostId, root, query],
    queryFn: () => searchFiles({ root, query, limit: 200 }),
    staleTime: 5_000,
  });
  if (results.isPending) return <MutedRow depth={0} theme={theme} label={t("tree.searching")} />;
  if (results.isError) return <MutedRow depth={0} theme={theme} label={t("tree.searchFailed")} />;
  if (results.data.entries.length === 0) {
    return <MutedRow depth={0} theme={theme} label={t("tree.noMatches")} />;
  }
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingBottom: 12 }}
      onScrollBeginDrag={onScrollStart}
    >
      {results.data.entries.map((entry) => (
        <FileRow
          key={entry.path}
          depth={0}
          theme={theme}
          entry={{ ...entry, name: entry.path }}
          active={active === entry.path}
          onPress={() => onOpen(entry.path)}
        />
      ))}
    </ScrollView>
  );
}

function FileRow({
  depth,
  theme,
  entry,
  active,
  onPress,
}: {
  depth: number;
  theme: PluginTheme;
  entry: FileEntry;
  active: boolean;
  onPress(): void;
}) {
  return (
    <TreeRow
      depth={depth}
      theme={theme}
      icon={iconForPath(entry.path)}
      label={entry.name}
      active={active}
      dataPath={entry.path}
      onPress={onPress}
    />
  );
}

function TreeRow({
  depth,
  theme,
  icon,
  label,
  active,
  folder,
  dataPath,
  onPress,
}: {
  depth: number;
  theme: PluginTheme;
  icon: string;
  label: string;
  active: boolean;
  folder?: boolean;
  dataPath?: string;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={dataPath ? `${TREE_PATH_TESTID}${dataPath}` : undefined}
      onPress={onPress}
      style={({ pressed }) => ({
        height: ROW_HEIGHT,
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingLeft: 10 + depth * INDENT,
        paddingRight: 8,
        backgroundColor: active
          ? theme.colors.surface2
          : pressed
            ? theme.colors.surface1
            : "transparent",
      })}
    >
      <Icon name={icon} size={13} color={theme.colors.foregroundMuted} />
      <Text
        numberOfLines={1}
        ellipsizeMode="middle"
        style={{
          flex: 1,
          minWidth: 0,
          fontSize: 12,
          lineHeight: 16,
          color: active ? theme.colors.foreground : folder ? theme.colors.foreground : theme.colors.foregroundMuted,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function ContextMenuItem({
  theme,
  label,
  onPress,
}: {
  theme: PluginTheme;
  label: string;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 10,
        paddingVertical: 8,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{label}</Text>
    </Pressable>
  );
}

function absolutePath(root: string, relative: string): string {
  const separator = root.includes("\\") || /^[A-Za-z]:/.test(root) ? "\\" : "/";
  const base = root.replace(/[\\/]+$/, "");
  return `${base}${separator}${relative.split("/").join(separator)}`;
}

function MutedRow({ depth, theme, label }: { depth: number; theme: PluginTheme; label: string }) {
  return (
    <View style={{ height: ROW_HEIGHT, justifyContent: "center", paddingLeft: 10 + depth * INDENT }}>
      <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.foregroundMuted }}>{label}</Text>
    </View>
  );
}

function iconForPath(path: string): string {
  switch (docKind(path)) {
    case "markdown":
      return "FileText";
    case "html":
      return "FileCode";
    case "pdf":
      return "FileType";
    case "image":
      return "Image";
    case "binary":
      return "File";
    default:
      return "FileCode";
  }
}
