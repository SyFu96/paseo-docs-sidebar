import { docKind, mimeType } from "./docs";

/** A local image path parsed from Markdown or plain text in a quote reply. */
export interface LocalImageSource {
  kind: "relative" | "absolute";
  /** Forward-slash path without query, fragment, angle brackets or file URL prefix. */
  path: string;
}

/**
 * Parses a local image source written in a quote reply. Relative paths stay relative to the open
 * document; file: URLs and absolute paths become host paths. Remote URLs and data URIs return
 * null. The daemon decides whether the resulting path is inside a root it trusts.
 */
export function parseLocalImageSource(source: string): LocalImageSource | null {
  let value = source.trim();
  if (!value) return null;
  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1).trim();
  if (!value) return null;
  if (/^(?:https?|data|blob):/i.test(value)) return null;
  const suffix = value.search(/[?#]/);
  if (suffix >= 0) value = value.slice(0, suffix);
  if (!value) return null;

  if (/^file:/i.test(value)) {
    value = value.replace(/^file:\/\//i, "").replace(/^file:/i, "");
    if (/^\/[A-Za-z]:\//.test(value)) value = value.slice(1);
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep the raw text when the path is not valid percent-encoding.
    }
    value = value.replace(/\\/g, "/");
    if (!value) return null;
  }

  if (/^[A-Za-z]:\\/.test(value) || value.startsWith("\\\\")) value = value.replace(/\\/g, "/");
  if (value.startsWith("/") || /^[A-Za-z]:\//.test(value)) {
    return { kind: "absolute", path: value };
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return null;
  return { kind: "relative", path: value };
}

/** MIME type for a local image source in a quote reply, or null when it is not a local image. */
export function localImageMimeType(source: string): string | null {
  const parsed = parseLocalImageSource(source);
  return parsed && docKind(parsed.path) === "image" ? mimeType(parsed.path) : null;
}
