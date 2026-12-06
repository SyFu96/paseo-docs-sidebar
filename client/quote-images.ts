import { docKind, resolveDocLink } from "../shared/docs";

export interface QuoteImageFile {
  root: string;
  path: string;
}

const ATTACHMENT_SEGMENT = /\/(?:paseo-attachments-[^/]+|paseo-attachments|desktop-attachments)\//i;

function normalize(value: string): string {
  const trimmed = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return trimmed || (value.startsWith("/") ? "/" : "");
}

/** Decodes a file: URL or a plain path into a slash-separated absolute path. */
function absoluteSource(source: string): string | null {
  let value = source.trim();
  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1).trim();
  if (!value) return null;
  const suffix = value.search(/[?#]/);
  if (suffix >= 0) value = value.slice(0, suffix);
  if (/^file:/i.test(value)) {
    value = value.replace(/^file:\/\//i, "").replace(/^file:/i, "");
    if (/^\/[A-Za-z]:\//.test(value)) value = value.slice(1);
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep the raw text when the path is not valid percent-encoding.
    }
  }
  value = value.replace(/\\/g, "/");
  return value || null;
}

/**
 * Maps an image source in an agent reply to a root + relative path that the docs read RPC can
 * open. Relative images resolve against the open document, absolute images are allowed only inside
 * that workspace or in a Paseo attachment directory under the host temp folder.
 */
export function quoteImageFile(
  source: string,
  root: string,
  basePath: string | null,
): QuoteImageFile | null {
  const value = absoluteSource(source);
  if (!value || /^(?:https?|data|blob):/i.test(value)) return null;
  const workspace = normalize(root);
  const lower = value.toLowerCase();
  const lowerWorkspace = workspace.toLowerCase();

  if (workspace && (lower === lowerWorkspace || lower.startsWith(`${lowerWorkspace}/`))) {
    if (lower === lowerWorkspace) return null;
    const path = value.slice(workspace.length + 1);
    return docKind(path) === "image" ? { root, path } : null;
  }
  if (workspace === "/") {
    const path = value.replace(/^\/+/, "");
    return docKind(path) === "image" ? { root, path } : null;
  }

  const absolute = /^[A-Za-z]:\//.test(value) || value.startsWith("/") || value.startsWith("//");
  if (absolute) {
    if (ATTACHMENT_SEGMENT.test(`/${value.replace(/^\/+/, "")}/`) && docKind(value) === "image") {
      const slash = value.lastIndexOf("/");
      if (slash > 0 && slash < value.length - 1) {
        return { root: value.slice(0, slash), path: value.slice(slash + 1) };
      }
    }
    if (value.startsWith("/") && !value.startsWith("//") && workspace) {
      const path = value.replace(/^\/+/, "");
      return docKind(path) === "image" ? { root: workspace, path } : null;
    }
    return null;
  }

  if (!workspace) return null;
  const path = resolveDocLink(basePath ?? "", value);
  return path && docKind(path) === "image" ? { root: workspace, path } : null;
}
