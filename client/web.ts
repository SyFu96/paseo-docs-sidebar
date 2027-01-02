import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { Platform } from "react-native";
import {
  fileName,
  formatDocQuote,
  readDocChatTurns,
  sendDocChatMessage,
  startDocSideChat,
  type DocChatTurn,
  type DocQuoteSource,
} from "./doc-quote";
import {
  translate,
  translateError,
  type DocsLanguage,
  type DocsMessageKey,
} from "./i18n";

// The plugin typechecks without the DOM library, so declare only what this module uses.
declare const Blob: {
  new (parts: readonly (Uint8Array | string)[], options: { type: string }): unknown;
};
declare const URL: {
  createObjectURL(blob: unknown): string;
  revokeObjectURL(url: string): void;
};

/** A local blob URL for DocumentFrame and images. Desktop web only; null elsewhere. */
export function createDocumentUrl(bytes: Uint8Array, mimeType: string): string | null {
  if (Platform.OS !== "web") return null;
  if (typeof Blob === "undefined" || typeof URL === "undefined") return null;
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}

/** A local blob URL for converted document HTML. Desktop web only; null elsewhere. */
export function createHtmlUrl(html: string): string | null {
  if (Platform.OS !== "web") return null;
  if (typeof Blob === "undefined" || typeof URL === "undefined") return null;
  return URL.createObjectURL(new Blob([html], { type: "text/html" }));
}

function htmlPreviewCsp(allowScripts: boolean): string {
  const script = allowScripts ? "'unsafe-inline' 'unsafe-eval'" : "'none'";
  const policy =
    `default-src 'none'; script-src ${script}; style-src 'unsafe-inline'; ` +
    "img-src data: blob:; font-src data:; media-src data: blob:; " +
    "connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
  return `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
}

/** True when the HTML bytes contain a script tag; used to offer the opt-in script mode. */
export function containsHtmlScript(bytes: Uint8Array): boolean {
  return findAscii(bytes, "<script", 0, bytes.length) >= 0;
}

/**
 * A blob URL for an HTML preview with a CSP that blocks network resources. Scripts stay blocked
 * unless the caller explicitly allows inline scripts; even then, network access remains blocked.
 * The policy is prepended before any document content (after an optional UTF-8 BOM), so it applies
 * even to malformed documents with content before their head element.
 */
export function createHtmlPreviewUrl(bytes: Uint8Array, allowScripts = false): string | null {
  if (Platform.OS !== "web") return null;
  if (typeof Blob === "undefined" || typeof URL === "undefined") return null;
  // Re-encoding UTF-16 would corrupt the document; refuse the preview rather than render it
  // without the network block.
  if (
    (bytes[0] === 0xff && bytes[1] === 0xfe) ||
    (bytes[0] === 0xfe && bytes[1] === 0xff)
  ) {
    return createHtmlUrl(`<!doctype html>${htmlPreviewCsp(allowScripts)}<p>HTML preview is unavailable for this file encoding.</p>`);
  }

  const source = stripMetaRefresh(bytes);
  const bom = source[0] === 0xef && source[1] === 0xbb && source[2] === 0xbf ? 3 : 0;
  const prefix = asciiBytes(`<!doctype html>${htmlPreviewCsp(allowScripts)}`);
  const combined = new Uint8Array(prefix.length + source.length);
  combined.set(source.subarray(0, bom), 0);
  combined.set(prefix, bom);
  combined.set(source.subarray(bom), bom + prefix.length);
  return URL.createObjectURL(new Blob([combined], { type: "text/html" }));
}

function asciiBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) {
    bytes[index] = value.charCodeAt(index) & 0xff;
  }
  return bytes;
}

/** Case-insensitive ASCII search; HTML tags in UTF-8 and other ASCII-compatible encodings match. */
function findAscii(bytes: Uint8Array, needle: string, start: number, end: number): number {
  const lower = needle.toLowerCase();
  const limit = Math.min(end, bytes.length) - lower.length;
  for (let index = Math.max(0, start); index <= limit; index += 1) {
    let matches = true;
    for (let offset = 0; offset < lower.length; offset += 1) {
      const byte = bytes[index + offset];
      const value = byte >= 65 && byte <= 90 ? byte + 32 : byte;
      if (value !== lower.charCodeAt(offset)) {
        matches = false;
        break;
      }
    }
    if (matches) return index;
  }
  return -1;
}


/** Removes automatic meta refresh navigation; links still require a click. */
function stripMetaRefresh(bytes: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [];
  let cursor = 0;
  let index = findAscii(bytes, "<meta", 0, bytes.length);
  while (index >= 0) {
    const end = findAscii(bytes, ">", index, bytes.length);
    if (end < 0) break;
    const tag = asciiLower(bytes.subarray(index, end + 1));
    if (tag.includes("http-equiv") && tag.includes("refresh")) {
      chunks.push(bytes.subarray(cursor, index));
      cursor = end + 1;
    }
    index = findAscii(bytes, "<meta", end + 1, bytes.length);
  }
  if (chunks.length === 0) return bytes;
  chunks.push(bytes.subarray(cursor));
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

function asciiLower(bytes: Uint8Array): string {
  let text = "";
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = bytes[index];
    text += String.fromCharCode(byte >= 65 && byte <= 90 ? byte + 32 : byte);
  }
  return text;
}

export function releaseDocumentUrl(url: string): void {
  if (Platform.OS !== "web") return;
  if (typeof URL !== "undefined") URL.revokeObjectURL(url);
}

// Minimal DOM shapes: the plugin typechecks without the DOM library.
interface WebTarget {
  closest?(selector: string): WebTarget | null;
  getAttribute?(name: string): string | null;
  parentElement?: WebTarget | null;
}

interface WebClickEvent {
  target: unknown;
  button?: number;
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

interface WebNode {
  addEventListener(type: string, listener: (event: WebClickEvent) => void, capture?: boolean): void;
  removeEventListener(
    type: string,
    listener: (event: WebClickEvent) => void,
    capture?: boolean,
  ): void;
}

/**
 * Intercepts clicks on links inside a rendered Markdown container. `handle` receives the raw
 * href and returns true when the panel took the click. Desktop web only.
 */
export function interceptLinkClicks(
  node: unknown,
  handle: (href: string) => boolean,
): (() => void) | undefined {
  if (Platform.OS !== "web") return undefined;
  const element = node as WebNode | null;
  if (!element || typeof element.addEventListener !== "function") return undefined;

  const onClick = (event: WebClickEvent) => {
    if (event.button !== undefined && event.button !== 0) return;
    let target = event.target as WebTarget | null;
    while (target && typeof target.closest !== "function") {
      target = target.parentElement ?? null;
    }
    const anchor = target?.closest?.("a[href]") ?? null;
    const href = anchor?.getAttribute?.("href");
    if (!href || !handle(href)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  element.addEventListener("click", onClick, true);
  return () => element.removeEventListener("click", onClick, true);
}

// Minimal DOM shapes for the MathML injector.
interface WebMathSegment {
  placeholder: string;
  mathml: string;
  display: boolean;
}

interface WebDomNode {
  nodeType: number;
  nodeValue?: string | null;
  parentNode?: WebDomContainer | null;
  parentElement?: WebDomContainer | null;
}

interface WebDomContainer extends WebDomNode {
  tagName?: string;
  insertBefore(newChild: WebDomNode, reference: WebDomNode): WebDomNode;
  removeChild(child: WebDomNode): WebDomNode;
  contains?(node: unknown): boolean;
  scrollIntoView?(options?: { block?: string; inline?: string }): void;
  scrollTop?: number;
  scrollHeight?: number;
  clientHeight?: number;
  getBoundingClientRect?(): WebRect;
}

interface WebDomElement extends WebDomContainer {
  innerHTML: string;
  setAttribute(name: string, value: string): void;
  appendChild(child: WebDomNode): WebDomNode;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

export interface ElementScrollPosition {
  top: number;
  max: number;
}

function elementScrollPosition(node: WebDomContainer): ElementScrollPosition {
  const top = node.scrollTop ?? 0;
  const max = Math.max(0, (node.scrollHeight ?? 0) - (node.clientHeight ?? 0));
  return { top, max };
}

/** Reads the scroll offset and scrollable range of a DOM element by id. Web only. */
export function getElementScroll(id: string): ElementScrollPosition | null {
  if (Platform.OS !== "web" || typeof document === "undefined") return null;
  const node = document.getElementById?.(id) ?? null;
  return node ? elementScrollPosition(node) : null;
}

/** Sets the scroll offset of a DOM element by id, clamped to its scrollable range. Web only. */
export function setElementScroll(id: string, top: number): number | null {
  if (Platform.OS !== "web" || typeof document === "undefined") return null;
  const node = document.getElementById?.(id) ?? null;
  if (!node) return null;
  const { max } = elementScrollPosition(node);
  const target = Math.max(0, Math.min(max, top));
  node.scrollTop = target;
  return target;
}

/** Observes scroll events of a DOM element by id. Web only; returns an unsubscribe function. */
export function observeElementScroll(
  id: string,
  listener: (position: ElementScrollPosition) => void,
): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined") return () => {};
  const node = document.getElementById?.(id) ?? null;
  if (!node || typeof node.addEventListener !== "function") return () => {};
  const onScroll = () => listener(elementScrollPosition(node));
  node.addEventListener("scroll", onScroll);
  return () => node.removeEventListener?.("scroll", onScroll);
}

interface WebRect {
  top: number;
  left: number;
  right: number;
  bottom: number;
  height: number;
}

interface WebRange {
  setStart(node: WebDomNode, offset: number): void;
  setEnd(node: WebDomNode, offset: number): void;
  startContainer: WebDomNode;
  getBoundingClientRect(): WebRect;
}

interface WebHighlightRegistry {
  set(name: string, value: unknown): void;
  delete(name: string): void;
}

interface WebDomDocument {
  createElement(tag: string): WebDomElement;
  createTextNode(text: string): WebDomNode;
  createTreeWalker(root: WebDomNode, whatToShow: number): { nextNode(): WebDomNode | null };
  createRange(): WebRange;
  head?: WebDomElement;
  getElementById?(id: string): WebDomElement | null;
  addEventListener(
    type: string,
    listener: (event: WebClickEvent) => void,
    capture?: boolean,
  ): void;
  removeEventListener(
    type: string,
    listener: (event: WebClickEvent) => void,
    capture?: boolean,
  ): void;
}

interface WebDomObserver {
  observe(target: WebDomNode, options: { childList: boolean; subtree: boolean }): void;
  disconnect(): void;
}

declare const document: WebDomDocument | undefined;
declare const window: { location: { pathname: string; hash: string } } | undefined;
declare const MutationObserver: { new (callback: () => void): WebDomObserver } | undefined;
declare const CSS: { highlights?: WebHighlightRegistry } | undefined;
declare const Highlight: { new (...ranges: WebRange[]): unknown } | undefined;
declare function getComputedStyle(element: WebDomContainer): { overflowY?: string };

const SHOW_TEXT = 4;
const MAX_FIND_MATCHES = 2000;
const FIND_HIGHLIGHT_CSS = `::highlight(docs-find) { background-color: #fff3a3; color: #1f2328; }
::highlight(docs-find-active) { background-color: #ffb347; color: #1f2328; }`;

export interface TextFindResult {
  count: number;
  limited: boolean;
}

/**
 * Scrolls the active match to the middle of its scroll container. `scrollIntoView` on the text
 * node's parent would jump to the top of a source view that holds the whole file in one node.
 */
function scrollRangeIntoView(range: WebRange): void {
  const rect = range.getBoundingClientRect();
  let node = range.startContainer.parentElement ?? null;
  while (node) {
    const overflow = getComputedStyle(node).overflowY;
    const scrollable =
      (overflow === "auto" || overflow === "scroll" || overflow === "overlay") &&
      (node.scrollHeight ?? 0) > (node.clientHeight ?? 0) + 1;
    if (scrollable && node.getBoundingClientRect) {
      const box = node.getBoundingClientRect();
      const offset = rect.top - box.top - (node.clientHeight ?? 0) / 2 + rect.height / 2;
      node.scrollTop = Math.max(0, (node.scrollTop ?? 0) + offset);
      return;
    }
    node = node.parentElement ?? null;
  }
  range.startContainer.parentElement?.scrollIntoView?.({ block: "center", inline: "nearest" });
}

/** Clears the CSS highlight registries used by the in-document find bar. */
export function clearTextFind(): void {
  if (Platform.OS !== "web") return;
  if (typeof CSS === "undefined" || !CSS.highlights) return;
  CSS.highlights.delete("docs-find");
  CSS.highlights.delete("docs-find-active");
}

/**
 * Highlights query matches in a rendered Markdown or source container without mutating its DOM.
 * Returns the number of matches and scrolls the active one into view. Desktop web only.
 */
export function findTextInContainer(
  node: unknown,
  query: string,
  active: number,
): TextFindResult {
  clearTextFind();
  if (Platform.OS !== "web" || typeof document === "undefined") {
    return { count: 0, limited: false };
  }
  const needle = query.trim().toLowerCase();
  const root = node as WebDomContainer | null;
  if (!needle || !root) return { count: 0, limited: false };

  const dom = document;
  let style = dom.getElementById?.("docs-find-style") ?? null;
  if (!style && dom.head) {
    style = dom.createElement("style");
    style.setAttribute("id", "docs-find-style");
    style.innerHTML = FIND_HIGHLIGHT_CSS;
    dom.head.appendChild(style);
  }

  const ranges: WebRange[] = [];
  let limited = false;
  const walker = dom.createTreeWalker(root, SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    const parentTag = current.parentElement?.tagName?.toUpperCase();
    if (parentTag !== "SCRIPT" && parentTag !== "STYLE" && parentTag !== "NOSCRIPT") {
      const value = current.nodeValue ?? "";
      const lower = value.toLowerCase();
      let from = 0;
      let index = lower.indexOf(needle, from);
      while (index >= 0) {
        if (ranges.length >= MAX_FIND_MATCHES) {
          limited = true;
          break;
        }
        const range = dom.createRange();
        range.setStart(current, index);
        range.setEnd(current, index + needle.length);
        ranges.push(range);
        from = index + needle.length;
        index = lower.indexOf(needle, from);
      }
    }
    if (limited) break;
    current = walker.nextNode();
  }

  const registry = typeof CSS === "undefined" ? undefined : CSS.highlights;
  const HighlightCtor = typeof Highlight === "undefined" ? undefined : Highlight;
  if (registry && HighlightCtor && ranges.length > 0) {
    registry.set("docs-find", new HighlightCtor(...ranges));
    const activeRange = ranges[Math.max(0, Math.min(active, ranges.length - 1))];
    if (activeRange) registry.set("docs-find-active", new HighlightCtor(activeRange));
  }

  const activeRange = ranges[Math.max(0, Math.min(active, ranges.length - 1))];
  if (activeRange) scrollRangeIntoView(activeRange);
  return { count: ranges.length, limited };
}

/** Reads the workspace ID from Paseo's `/h/:server/workspace/:workspaceId` route. */
export function currentWorkspaceIdFromLocation(): string | null {
  if (Platform.OS !== "web" || typeof window === "undefined") return null;
  const route = `${window.location.pathname}${window.location.hash}`;
  const match = route.match(/\/workspace\/([^/?#]+)/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** Closes an overlay with Escape while it is open. Desktop web only. */
export function interceptEscapeKey(handler: () => void): (() => void) | undefined {
  if (Platform.OS !== "web" || typeof document === "undefined") return undefined;
  const dom = document;
  const onKeyDown = (event: WebClickEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    handler();
  };
  dom.addEventListener("keydown", onKeyDown, true);
  return () => dom.removeEventListener("keydown", onKeyDown, true);
}

/**
 * Intercepts plain clicks on document links inside agent chat. Paseo's markdown anchors carry the
 * raw href and handle clicks with React, so a capture listener can hand the path to the Docs panel
 * before the host opens the center file tab. Desktop web only; other hosts keep the default.
 *
 * Paseo has no public file-link hook. The chat selector is a compatibility contract: when the host
 * markup changes, this handler finds nothing and the click falls through to Paseo instead of
 * breaking the app.
 */
export function interceptAgentDocLinks(
  handle: (href: string) => boolean,
): (() => void) | undefined {
  if (Platform.OS !== "web" || typeof document === "undefined") return undefined;
  const dom = document;

  const onClick = (event: WebClickEvent) => {
    if (event.button !== undefined && event.button !== 0) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;

    let target = event.target as WebTarget | null;
    while (target && typeof target.closest !== "function") {
      target = target.parentElement ?? null;
    }
    if (!target) return;
    if (target.closest?.("#docs-sidebar-panel")) return;
    if (!target.closest?.('[data-testid="agent-chat-scroll"]')) return;

    const anchor = target.closest("a[href]");
    const href = anchor?.getAttribute?.("href");
    if (!href) return;

    let handled = false;
    try {
      handled = handle(href);
    } catch {
      handled = false;
    }
    if (!handled) return;
    event.preventDefault();
    event.stopPropagation();
  };

  dom.addEventListener("click", onClick, true);
  return () => dom.removeEventListener("click", onClick, true);
}

/**
 * Replaces MathML placeholders inside the rendered Markdown with real MathML elements. Paseo's
 * plugin Markdown has no latexMath option and strips raw HTML, so this runs after rendering.
 */
export function injectMath(
  node: unknown,
  formulas: readonly WebMathSegment[],
): (() => void) | undefined {
  if (Platform.OS !== "web" || formulas.length === 0) return undefined;
  if (typeof document === "undefined") return undefined;
  const dom = document;
  const root = node as WebDomContainer | null;
  if (!root || typeof root.insertBefore !== "function") return undefined;

  const byPlaceholder = new Map(formulas.map((formula) => [formula.placeholder, formula]));
  const Observer = typeof MutationObserver === "undefined" ? null : MutationObserver;
  let observer: WebDomObserver | null = null;
  let applying = false;
  // Never remove or move Paseo's text nodes: React still owns them and later removes them by
  // reference. Keep the original value so a re-render can be restored before injecting again.
  const injected: WebDomNode[] = [];
  const originals = new Map<WebDomNode, { original: string; suffix: string }>();

  const reset = () => {
    for (const [textNode, state] of originals) {
      if (textNode.parentNode && textNode.nodeValue === state.suffix) {
        textNode.nodeValue = state.original;
      }
    }
    originals.clear();
    for (let index = injected.length - 1; index >= 0; index -= 1) {
      const node = injected[index];
      const parent = node.parentNode;
      if (parent) parent.removeChild(node);
    }
    injected.length = 0;
  };

  const insideCode = (textNode: WebDomNode): boolean => {
    let parent = textNode.parentElement ?? null;
    while (parent) {
      const tag = parent.tagName?.toUpperCase();
      if (tag === "CODE" || tag === "PRE") return true;
      parent = parent.parentElement ?? null;
    }
    return false;
  };

  const replacePlaceholders = (textNode: WebDomNode) => {
    if (insideCode(textNode)) return;
    const parent = textNode.parentNode;
    if (!parent) return;
    const value = textNode.nodeValue ?? "";
    const pattern = /\uE000(\d+)\uE001/g;
    let last = 0;
    let replaced = false;
    for (let match = pattern.exec(value); match; match = pattern.exec(value)) {
      const formula = byPlaceholder.get(match[0]);
      if (!formula) continue;
      if (!/^<math\b/i.test(formula.mathml) || /<script|on[a-z]+\s*=/i.test(formula.mathml)) {
        continue;
      }
      if (match.index > last) {
        const prefix = dom.createTextNode(value.slice(last, match.index));
        parent.insertBefore(prefix, textNode);
        injected.push(prefix);
      }
      const wrapper = dom.createElement("span");
      wrapper.setAttribute("data-paseo-math", formula.display ? "display" : "inline");
      wrapper.setAttribute(
        "style",
        formula.display
          ? "display:block;text-align:center;margin:14px 0;"
          : "display:inline-block;vertical-align:middle;font-size:1.05em;",
      );
      wrapper.innerHTML = formula.mathml;
      parent.insertBefore(wrapper, textNode);
      injected.push(wrapper);
      last = match.index + match[0].length;
      replaced = true;
    }
    if (!replaced) return;
    // Keep the React-owned text node attached and hold only the tail. React can keep updating or
    // removing it without a DOM ownership conflict.
    const suffix = value.slice(last);
    originals.set(textNode, { original: value, suffix });
    textNode.nodeValue = suffix;
  };

  const apply = () => {
    if (applying) return;
    applying = true;
    observer?.disconnect();
    reset();
    const walker = dom.createTreeWalker(root, SHOW_TEXT);
    const targets: WebDomNode[] = [];
    let current = walker.nextNode();
    while (current) {
      const value = current.nodeValue;
      if (value && value.includes("\uE000")) targets.push(current);
      current = walker.nextNode();
    }
    for (const target of targets) replacePlaceholders(target);
    observer?.observe(root, { childList: true, subtree: true });
    applying = false;
  };

  if (Observer) observer = new Observer(apply);
  apply();
  return () => {
    observer?.disconnect();
    reset();
  };
}

// ---------------------------------------------------------------------------
// Document quote: a selection bar and a small side-chat window.
//
// Web and desktop only. Like the zoom/find helpers above, this touches the host DOM directly;
// the typecheck has no DOM library, so it declares only the shapes this feature uses.

interface QuoteWindow {
  readonly innerWidth: number;
  readonly innerHeight: number;
  getSelection(): QuoteSelection | null;
  getComputedStyle(element: QuoteElement): QuoteStyle;
  addEventListener(type: string, listener: (event: QuoteEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: QuoteEvent) => void, capture?: boolean): void;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(handle: number): void;
}

interface QuoteEvent {
  readonly target: QuoteNode | null;
  readonly button?: number;
  readonly key?: string;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly isComposing?: boolean;
  readonly pointerId?: number;
  readonly clientX?: number;
  readonly clientY?: number;
  preventDefault(): void;
  stopPropagation(): void;
  composedPath?(): QuoteNode[];
}

interface QuoteStyle {
  color?: string;
  backgroundColor?: string;
  fontFamily?: string;
  display?: string;
  visibility?: string;
}

interface QuoteNode {
  readonly nodeType: number;
  readonly nodeValue?: string | null;
  readonly parentElement: QuoteElement | null;
  readonly parentNode: QuoteNode | null;
  readonly isConnected: boolean;
  addEventListener(type: string, listener: (event: QuoteEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: QuoteEvent) => void, capture?: boolean): void;
  contains(node: QuoteNode | null): boolean;
}

interface QuoteElement extends QuoteNode {
  readonly tagName?: string;
  readonly style: { setProperty(name: string, value: string, priority?: string): void };
  innerHTML: string;
  textContent: string | null;
  hidden: boolean;
  readonly offsetWidth: number;
  readonly offsetHeight: number;
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  closest(selector: string): QuoteElement | null;
  querySelector(selector: string): QuoteElement | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getAttribute(name: string): string | null;
  setPointerCapture?(pointerId: number): void;
  releasePointerCapture?(pointerId: number): void;
  appendChild<Child extends QuoteNode>(child: Child): Child;
  remove(): void;
  focus(options?: { preventScroll?: boolean }): void;
  getClientRects(): ArrayLike<QuoteRect>;
  getBoundingClientRect(): QuoteRect;
  attachShadow(init: { mode: "open" }): QuoteShadow;
}

interface QuoteButton extends QuoteElement {
  disabled: boolean;
}

interface QuoteInput extends QuoteElement {
  value: string;
  placeholder: string;
  disabled: boolean;
}

interface QuoteShadow {
  innerHTML: string;
  querySelector(selector: string): QuoteElement | null;
}

interface QuoteTextArea extends QuoteElement {
  value: string;
  placeholder: string;
  rows: number;
  readOnly: boolean;
  disabled: boolean;
  setSelectionRange(start: number, end: number): void;
}

interface QuoteRect {
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

interface QuoteRange {
  readonly startContainer: QuoteNode;
  readonly endContainer: QuoteNode;
  readonly commonAncestorContainer: QuoteNode;
  getClientRects(): ArrayLike<QuoteRect>;
  getBoundingClientRect(): QuoteRect;
}

interface QuoteSelection {
  readonly isCollapsed: boolean;
  readonly rangeCount: number;
  getRangeAt(index: number): QuoteRange;
  toString(): string;
}

interface QuoteDocument {
  readonly body: QuoteElement;
  createElement(tag: string): QuoteElement;
  createElement(tag: "textarea"): QuoteTextArea;
  createTextNode(text: string): QuoteNode;
  addEventListener(type: string, listener: (event: QuoteEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: QuoteEvent) => void, capture?: boolean): void;
}

interface QuoteResizeObserver {
  observe(target: QuoteElement): void;
  disconnect(): void;
}

declare const ResizeObserver:
  | { new (callback: () => void): QuoteResizeObserver }
  | undefined;

interface DocMathResult {
  text: string;
  formulas: readonly { placeholder: string; mathml: string; display: boolean }[];
}

interface DocModelChoice {
  provider: string;
  providerLabel: string;
  id: string;
  label: string;
  thinking: ReadonlyArray<{ id: string; label: string; isDefault?: boolean }>;
  defaultThinking: string;
}

/** How long the quote card waits for a cold provider catalog to finish loading. */
const MODEL_LOAD_TIMEOUT_MS = 12_000;
const MODEL_LOAD_RETRY_MS = 400;

export interface DocQuoteInstallerOptions {
  /** The docs panel root. */
  container: unknown;
  /** The element whose text may be quoted, usually the preview pane. */
  surface: unknown;
  workspaceId: string;
  /** Workspace directory, used to resolve provider models for the quote card. */
  workspaceRoot?: string;
  language: DocsLanguage;
  getPaseo(): PluginPaseoApi;
  /** Converts TeX math to MathML placeholders for the side chat. */
  renderMath?(text: string): Promise<{
    text: string;
    formulas: readonly { placeholder: string; mathml: string; display: boolean }[];
    warnings: readonly string[];
  }>;
  /** Reads a local image referenced by an answer; null means it cannot be shown. */
  resolveImage?(source: string): Promise<{ bytes: Uint8Array; mimeType: string } | null>;
  documentPath(): string | null;
  /** Restores the last quote chat after a panel reload or app restart. */
  initialChat?: { agentId: string; title: string; question?: string; quote?: string } | null;
  /** Model pre-selected for a new quote when the user configured a default quote model. */
  defaultModel?: {
    provider: string;
    model: string;
    thinkingOptionId?: string | null;
    modeId?: string | null;
    modeLabel?: string;
    providerLabel?: string;
    modelLabel?: string;
  } | null;
  /** Keeps the last quote chat in the explorer tab state; null ends it. */
  onChatChange?(chat: {
    agentId: string;
    title: string;
    question?: string;
    quote?: string;
  } | null): void;
  /** Opens the child agent as a normal tab, when the host supports navigation. */
  openAgent?(agentId: string): void;
}

interface DocSelectionSnapshot {
  source: DocQuoteSource;
  path: string;
  first: QuoteRect;
  last: QuoteRect;
  anchor: QuoteElement;
}

type DocQuoteMode = "hidden" | "bar" | "ask" | "chat" | "chip";

type Translate = (key: DocsMessageKey, vars?: Record<string, string | number>) => string;

const DOC_QUOTE_ICON = {
  quote:
    '<path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
} as const;

function docQuoteIcon(paths: string): string {
  return `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

const DOC_QUOTE_STYLE = `
:host { all: initial; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.panel {
  font-family: var(--dq-font);
  font-size: 13px;
  line-height: 18px;
  color: var(--dq-fg);
  background: var(--dq-bg);
  border: 1px solid var(--dq-border);
  border-radius: 10px;
  box-shadow: var(--dq-shadow);
  user-select: none;
  -webkit-user-select: none;
  overflow: hidden;
}
.bar { display: none; align-items: center; gap: 2px; padding: 3px; }
.panel[data-mode="bar"] .bar { display: flex; }
button {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  margin: 0;
  padding: 5px 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
button:hover:not(:disabled) { background: var(--dq-hover); }
button:disabled { opacity: 0.4; cursor: default; }
.icon-only { padding: 5px 7px; }
.divider { width: 1px; align-self: stretch; margin: 4px 2px; background: var(--dq-border); }
.card { display: none; flex-direction: column; gap: 8px; width: min(460px, calc(100vw - 16px)); padding: 10px; }
.panel[data-mode="ask"] .card { display: flex; }
.head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.card .head, .chat .head { cursor: grab; }
.panel[data-dragging="true"], .panel[data-dragging="true"] .head, .panel[data-dragging="true"] button { cursor: grabbing !important; }
.title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.kicker { flex: 0 0 auto; color: var(--dq-muted); font-size: 11px; font-weight: 600; letter-spacing: 0.02em; }
.path { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dq-faint); font-size: 11px; }
.card .quote {
  max-height: 60px;
  overflow: hidden;
  padding-left: 9px;
  border-left: 2px solid var(--dq-border);
  color: var(--dq-muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}
.model-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.model-label { flex: 0 0 auto; color: var(--dq-muted); font-size: 11px; }
.model-trigger {
  flex: 1 1 auto;
  min-width: 0;
  height: 30px;
  justify-content: space-between;
  padding: 0 8px;
  border: 1px solid var(--dq-border);
  border-radius: 6px;
  background: var(--dq-field);
  font-size: 12px;
  font-weight: 400;
}
.model-trigger-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
.model-caret { flex: 0 0 auto; color: var(--dq-muted); font-size: 10px; }
.model-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px;
  border: 1px solid var(--dq-border);
  border-radius: 8px;
  background: var(--dq-bg);
}
.model-list { max-height: 220px; overflow-y: auto; display: flex; flex-direction: column; gap: 1px; }
.model-group { padding: 6px 6px 3px; color: var(--dq-muted); font-size: 10.5px; font-weight: 600; }
.model-option {
  width: 100%;
  justify-content: flex-start;
  padding: 5px 7px;
  border-radius: 5px;
  font-size: 12px;
  font-weight: 400;
  text-align: left;
}
.model-option[data-selected="true"] { background: var(--dq-hover); }
.model-option-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-empty { padding: 6px 7px; color: var(--dq-faint); font-size: 11px; }
.thinking-row { display: flex; align-items: center; gap: 8px; padding-top: 6px; border-top: 1px solid var(--dq-border); }
.thinking-list { display: flex; flex-wrap: wrap; gap: 4px; }
.thinking-option {
  padding: 3px 8px;
  border: 1px solid var(--dq-border);
  border-radius: 999px;
  font-size: 11px;
  font-weight: 400;
}
.thinking-option[data-selected="true"] { background: var(--dq-fg); color: var(--dq-primary-fg); border-color: var(--dq-fg); }
.footer { display: flex; align-items: center; gap: 6px; }
.hint { flex: 1 1 auto; min-width: 0; color: var(--dq-faint); font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.error { flex: 1 1 auto; min-width: 0; color: var(--dq-danger); font-size: 12px; overflow-wrap: anywhere; }
.error:empty { display: none; }
.error:not(:empty) + .hint { display: none; }
.primary { background: var(--dq-fg); color: var(--dq-primary-fg); }
.primary:hover:not(:disabled) { background: var(--dq-fg); opacity: 0.88; }
.chat { display: none; position: relative; flex-direction: column; width: min(440px, calc(100vw - 16px)); max-height: min(560px, calc(100vh - 32px)); }
.panel[data-mode="chat"] .chat { display: flex; }
.chat[data-resized="true"] { max-height: none; }
.chat[data-resized="true"] .messages { max-height: none; }
.chat .head { padding: 8px 10px; border-bottom: 1px solid var(--dq-border); }
.dot { width: 7px; height: 7px; flex: 0 0 auto; border-radius: 50%; background: var(--dq-accent); }
.dot.running { animation: dq-pulse 1.1s ease-in-out infinite; }
@keyframes dq-pulse { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }
.chat-status { flex: 0 0 auto; color: var(--dq-faint); font-size: 11px; }
.link { color: var(--dq-accent); font-size: 11.5px; }
.messages {
  flex: 1 1 auto;
  min-height: 72px;
  max-height: 340px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
  overflow-y: auto;
  user-select: text;
  -webkit-user-select: text;
}
.muted { color: var(--dq-faint); font-size: 12px; }
.msg { max-width: 100%; }
.msg[data-role="user"] {
  align-self: flex-end;
  max-width: 88%;
  padding: 7px 9px;
  border-radius: 9px;
  background: var(--dq-field);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.msg[data-role="user"] .msg-quote {
  margin-bottom: 6px;
  padding-left: 7px;
  border-left: 2px solid var(--dq-border);
  color: var(--dq-muted);
  font-size: 12px;
  line-height: 17px;
  max-height: 168px;
  overflow-y: auto;
}
.msg[data-role="user"] .msg-question { white-space: pre-wrap; }
.msg[data-role="assistant"] { color: var(--dq-fg); }
.msg strong { font-weight: 600; }
.msg code {
  font-family: var(--dq-mono);
  font-size: 12px;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--dq-field);
}
.msg img.md-image {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 6px 0;
  border-radius: 6px;
}
.md-image-state {
  display: inline-block;
  margin: 4px 0;
  padding: 3px 6px;
  border: 1px dashed var(--dq-border);
  border-radius: 6px;
  color: var(--dq-faint);
  font-size: 12px;
}
.md-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  line-height: 18px;
}
.md-table th,
.md-table td {
  border: 1px solid var(--dq-border);
  padding: 4px 6px;
  text-align: left;
  vertical-align: top;
  overflow-wrap: anywhere;
}
.md-table th { background: var(--dq-field); font-weight: 600; }
.md-table .align-center { text-align: center; }
.md-table .align-right { text-align: right; }
.block { white-space: pre-wrap; overflow-wrap: anywhere; }
.block + .block { margin-top: 8px; }
.block.code {
  font-family: var(--dq-mono);
  font-size: 12px;
  line-height: 17px;
  padding: 7px 8px;
  border-radius: 6px;
  background: var(--dq-field);
}
.block.quote { color: var(--dq-muted); padding-left: 8px; border-left: 2px solid var(--dq-border); }
.chat-error { padding: 0 10px 6px; color: var(--dq-danger); font-size: 12px; overflow-wrap: anywhere; }
.chat-error:empty { display: none; }
.restore { display: none; align-items: center; gap: 2px; padding: 3px; }
.panel[data-mode="chip"] .restore { display: flex; }
.restore-main { max-width: 280px; min-width: 0; }
.restore-dot { width: 7px; height: 7px; flex: 0 0 auto; border-radius: 50%; background: var(--dq-accent); }
.restore-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.permission {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-top: 1px solid var(--dq-border);
  background: var(--dq-field);
}
.permission-text { flex: 1 1 auto; min-width: 0; color: var(--dq-muted); font-size: 12px; }
.composer { display: flex; align-items: flex-end; gap: 8px; padding: 8px 20px 10px 10px; border-top: 1px solid var(--dq-border); }
.resize-handle {
  position: absolute;
  right: 0;
  bottom: 0;
  width: 16px;
  height: 16px;
  cursor: nwse-resize;
  z-index: 2;
}
.resize-handle::after {
  content: "";
  position: absolute;
  right: 3px;
  bottom: 3px;
  width: 8px;
  height: 8px;
  border-right: 2px solid var(--dq-faint);
  border-bottom: 2px solid var(--dq-faint);
  border-radius: 0 0 2px 0;
  opacity: 0.7;
}
.panel[data-resizing="true"], .panel[data-resizing="true"] * { cursor: nwse-resize !important; }
`;

function docQuoteMarkup(t: Translate): string {
  return `
<style>${DOC_QUOTE_STYLE}</style>
<div class="panel" data-mode="bar">
  <div class="bar" role="toolbar" aria-label="${t("quote.selection")}">
    <button data-action="ask">${docQuoteIcon(DOC_QUOTE_ICON.quote)}${t("quote.ask")}</button>
    <button data-action="copy" class="icon-only" title="${t("quote.copy")}" aria-label="${t("quote.copy")}">${docQuoteIcon(DOC_QUOTE_ICON.copy)}</button>
    <span class="divider"></span>
    <button data-action="close" class="icon-only" title="${t("quote.close")}" aria-label="${t("quote.close")}">✕</button>
  </div>
  <div class="card">
    <div class="head">
      <span class="kicker">${t("quote.kicker")}</span>
      <span class="path"></span>
      <button data-action="close" class="icon-only" title="${t("quote.close")}" aria-label="${t("quote.close")}">✕</button>
    </div>
    <div class="quote"></div>
    <div class="model-row">
      <span class="model-label">${t("quote.model")}</span>
      <button data-action="model-picker" class="model-trigger" type="button">
        <span class="model-trigger-label">${t("quote.followModel")}</span>
        <span class="model-caret">▾</span>
      </button>
    </div>
    <div class="model-picker" hidden>
      <slot name="model-search"></slot>
      <div class="model-list"></div>
      <div class="thinking-row" hidden>
        <span class="model-label">Thinking</span>
        <div class="thinking-list"></div>
      </div>
    </div>
    <slot name="ask-input"></slot>
    <div class="footer">
      <span class="error" role="alert"></span>
      <span class="hint"></span>
      <button data-action="back">${t("quote.back")}</button>
      <button data-action="start" class="primary">${t("quote.start")}</button>
    </div>
  </div>
  <div class="chat">
    <div class="head">
      <span class="dot"></span>
      <span class="title chat-title">${t("quote.title")}</span>
      <span class="chat-status"></span>
      <button data-action="open-tab" class="link" title="${t("quote.openTab")}" aria-label="${t("quote.openTab")}" hidden>${t("quote.open")}</button>
      <button data-action="minimize" class="icon-only" title="${t("quote.minimize")}" aria-label="${t("quote.minimize")}">—</button>
      <button data-action="discard" class="icon-only" title="${t("quote.discard")}" aria-label="${t("quote.discard")}">✕</button>
    </div>
    <div class="messages" role="log"></div>
    <div class="chat-error" role="alert"></div>
    <div class="permission" hidden>
      <span class="permission-text">${t("quote.permission")}</span>
      <button data-action="permission" class="link">${t("quote.review")}</button>
    </div>
    <div class="composer">
      <slot name="chat-input"></slot>
      <button data-action="send" class="primary" disabled>${t("quote.send")}</button>
    </div>
    <div class="resize-handle" data-resize-handle title="${t("quote.resize")}" aria-hidden="true"></div>
  </div>
  <div class="restore">
    <button data-action="restore" class="restore-main" title="${t("quote.restore")}">
      <span class="restore-dot"></span>
      <span class="restore-title">${t("quote.title")}</span>
    </button>
    <button data-action="discard" class="icon-only" title="${t("quote.discard")}" aria-label="${t("quote.discard")}">✕</button>
  </div>
</div>
`;
}

interface DocBlockText {
  kind: "text" | "quote" | "code";
  text: string;
}

interface DocBlockTable {
  kind: "table";
  rows: string[][];
  aligns: Array<"left" | "center" | "right" | null>;
}

type DocBlock = DocBlockText | DocBlockTable;

/** Splits a GFM pipe-table row, keeping escaped pipes inside cells. */
function splitTableRow(line: string): string[] {
  let value = line.trim();
  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|") && !value.endsWith("\\|")) value = value.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!;
    if (char === "|" && value[index - 1] !== "\\") {
      cells.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells.map((cell) => cell.replace(/\\\|/g, "|").trim());
}

/** Reads a GFM table starting at `start`; the first row is the header. */
function readDocTable(
  lines: readonly string[],
  start: number,
): { block: DocBlockTable; next: number } | null {
  if (start + 1 >= lines.length) return null;
  const headerLine = lines[start]!;
  const delimiterLine = lines[start + 1]!;
  if (!headerLine.includes("|") || !delimiterLine.includes("|")) return null;
  const header = splitTableRow(headerLine);
  const delimiter = splitTableRow(delimiterLine);
  if (header.length === 0 || header.length !== delimiter.length) return null;
  if (!delimiter.every((cell) => /^:?-{3,}:?$/.test(cell.trim()))) return null;

  const aligns = delimiter.map((cell) => {
    const value = cell.trim();
    const left = value.startsWith(":");
    const right = value.endsWith(":");
    if (left && right) return "center" as const;
    if (right) return "right" as const;
    if (left) return "left" as const;
    return null;
  });

  const rows = [header];
  let index = start + 2;
  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim() || !line.includes("|")) break;
    const cells = splitTableRow(line);
    if (cells.length !== header.length) break;
    rows.push(cells);
    index += 1;
  }
  return { block: { kind: "table", rows, aligns }, next: index };
}

/** Enough Markdown structure to read a reply: fences, quotes, tables, and paragraphs. */
function splitDocBlocks(text: string): DocBlock[] {
  const blocks: DocBlock[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    const fence = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index]!.trim().startsWith(fence[1]!)) {
        body.push(lines[index]!);
        index += 1;
      }
      index += 1;
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }

    const table = readDocTable(lines, index);
    if (table) {
      blocks.push(table.block);
      index = table.next;
      continue;
    }

    const kind = /^\s*>/.test(line) ? "quote" : "text";
    const body: string[] = [];
    while (index < lines.length) {
      const current = lines[index]!;
      if (/^\s*(`{3,}|~{3,})/.test(current)) break;
      if (readDocTable(lines, index)) break;
      if ((/^\s*>/.test(current) ? "quote" : "text") !== kind) break;
      body.push(kind === "quote" ? current.replace(/^\s*> ?/, "") : current);
      index += 1;
    }
    const joined = body.join("\n").replace(/^\n+|\n+$/g, "");
    if (joined) blocks.push({ kind, text: joined });
  }
  return blocks;
}

function docQuoteMessage(cause: unknown, language: DocsLanguage): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  return translateError(language, message);
}

/** Recovers the first question from the child agent's generated title, for older saved chats. */
function questionFromChatTitle(
  title: string | null | undefined,
  language: DocsLanguage,
): string | null {
  if (!title) return null;
  const prefix = translate(language, "docQuote.titlePrefix");
  if (!title.startsWith(prefix)) return null;
  const rest = title.slice(prefix.length);
  const separator = rest.indexOf(" · ");
  if (separator < 0) return null;
  const question = rest.slice(separator + 3).trim();
  return question && question !== "…" ? question : null;
}

type Rgba = [number, number, number, number];

function parseRgba(value?: string): Rgba | null {
  const match = value?.match(/rgba?\(([^)]+)\)/);
  if (!match?.[1]) return null;
  const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.some((part) => Number.isNaN(part))) return null;
  return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
}

function rgbaCss([r, g, b]: Rgba, alpha = 1): string {
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;
}

function mixRgba(left: Rgba, right: Rgba, amount: number): Rgba {
  return [
    left[0] + (right[0] - left[0]) * amount,
    left[1] + (right[1] - left[1]) * amount,
    left[2] + (right[2] - left[2]) * amount,
    1,
  ];
}

function rgbaLuminance([r, g, b]: Rgba): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function clampQuote(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * Installs the document quote bar. Selecting text inside `surface` offers a quote; the small
 * side-chat window creates a child agent in the same workspace and streams its reply.
 * Returns cleanup; a no-op off the web.
 */
export function installDocQuote(options: DocQuoteInstallerOptions): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined" || typeof window === "undefined") {
    return () => {};
  }
  const dom = document as unknown as QuoteDocument;
  const win = window as unknown as QuoteWindow;
  const t: Translate = (key, vars) => translate(options.language, key, vars);
  const container = options.container as QuoteElement | null;
  const surface = options.surface as QuoteElement | null;
  if (!dom.body || !container || !surface) return () => {};

  const host = dom.createElement("div");
  host.setAttribute("data-docs-quote", "");
  for (const [property, value] of [
    ["position", "fixed"],
    ["top", "0"],
    ["left", "0"],
    ["z-index", "2147483000"],
    ["display", "none"],
    ["margin", "0"],
    ["padding", "0"],
  ] as const) {
    host.style.setProperty(property, value, "important");
  }
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = docQuoteMarkup(t);

  const find = <Element extends QuoteElement>(selector: string): Element => {
    const element = shadow.querySelector(selector);
    if (!element) throw new Error(`[docs-quote] Missing ${selector}`);
    return element as Element;
  };
  const button = (action: string) => find<QuoteButton>(`button[data-action="${action}"]`);

  const panel = find<QuoteElement>(".panel");
  const quotePreview = find<QuoteElement>(".card .quote");
  const pathLabel = find<QuoteElement>(".path");
  const modelTrigger = find<QuoteButton>('button[data-action="model-picker"]');
  const modelTriggerLabel = find<QuoteElement>(".model-trigger-label");
  const modelPicker = find<QuoteElement>(".model-picker");
  const modelList = find<QuoteElement>(".model-list");
  const thinkingRow = find<QuoteElement>(".thinking-row");
  const thinkingList = find<QuoteElement>(".thinking-list");
  const askError = find<QuoteElement>(".card .error");
  const hint = find<QuoteElement>(".card .hint");
  const chatTitle = find<QuoteElement>(".chat-title");
  const chatStatus = find<QuoteElement>(".chat-status");
  const chatError = find<QuoteElement>(".chat-error");
  const chatBody = find<QuoteElement>(".chat");
  const messages = find<QuoteElement>(".messages");
  const permission = find<QuoteElement>(".permission");
  const dot = find<QuoteElement>(".dot");
  const restoreTitle = find<QuoteElement>(".restore-title");
  const resizeHandle = find<QuoteElement>("[data-resize-handle]");

  const askField = dom.createElement("textarea");
  askField.setAttribute("slot", "ask-input");
  askField.setAttribute("spellcheck", "false");
  askField.setAttribute("aria-label", t("quote.ask"));
  const chatField = dom.createElement("textarea");
  chatField.setAttribute("slot", "chat-input");
  chatField.setAttribute("spellcheck", "false");
  chatField.setAttribute("aria-label", t("quote.chatAria"));
  const modelSearch = dom.createElement("input") as QuoteInput;
  modelSearch.setAttribute("slot", "model-search");
  modelSearch.setAttribute("type", "text");
  modelSearch.setAttribute("autocomplete", "off");
  modelSearch.setAttribute("spellcheck", "false");
  modelSearch.setAttribute("aria-label", t("quote.searchModels"));
  modelSearch.placeholder = t("quote.searchModelsPlaceholder");

  const styleField = (field: QuoteTextArea, rows: number) => {
    field.rows = rows;
    for (const [property, value] of [
      ["all", "unset"],
      ["display", "block"],
      ["box-sizing", "border-box"],
      ["width", "100%"],
      ["min-height", rows > 2 ? "58px" : "36px"],
      ["max-height", "150px"],
      ["padding", "8px 10px"],
      ["border", "1px solid var(--dq-border)"],
      ["border-radius", "8px"],
      ["background", "var(--dq-field)"],
      ["color", "var(--dq-fg)"],
      ["font-family", "var(--dq-font)"],
      ["font-size", "13px"],
      ["line-height", "19px"],
      ["white-space", "pre-wrap"],
      ["overflow-wrap", "anywhere"],
      ["overflow-y", "auto"],
      ["resize", "none"],
      ["user-select", "text"],
      ["-webkit-user-select", "text"],
      ["cursor", "text"],
    ] as const) {
      field.style.setProperty(property, value, "important");
    }
  };
  styleField(askField, 2);
  styleField(chatField, 1);
  // The chat field shares a flex row with the send button; width:100% would push the button out.
  for (const [property, value] of [
    ["flex", "1 1 auto"],
    ["width", "auto"],
    ["min-width", "0"],
  ] as const) {
    chatField.style.setProperty(property, value, "important");
  }
  for (const [property, value] of [
    ["all", "unset"],
    ["display", "block"],
    ["box-sizing", "border-box"],
    ["width", "100%"],
    ["height", "28px"],
    ["padding", "0 8px"],
    ["border", "1px solid var(--dq-border)"],
    ["border-radius", "6px"],
    ["background", "var(--dq-field)"],
    ["color", "var(--dq-fg)"],
    ["font-family", "var(--dq-font)"],
    ["font-size", "12px"],
    ["user-select", "text"],
    ["-webkit-user-select", "text"],
    ["cursor", "text"],
  ] as const) {
    modelSearch.style.setProperty(property, value, "important");
  }
  askField.placeholder = t("quote.askPlaceholder");
  chatField.placeholder = t("quote.chatPlaceholder");
  host.appendChild(askField);
  host.appendChild(chatField);
  host.appendChild(modelSearch);
  dom.body.appendChild(host);

  let mode: DocQuoteMode = "hidden";
  let snapshot: DocSelectionSnapshot | null = null;
  let chat: { agentId: string; title: string; question?: string; quote?: string } | null = null;
  let stopTimeline: (() => void) | null = null;
  let busy = false;
  let syncTimer = 0;
  let flashTimer = 0;
  let mathGeneration = 0;
  let mathCleanups: Array<() => void> = [];
  const mathCache = new Map<string, DocMathResult>();
  // Agent replies often point at a local image. Resolved blob URLs are cached per source and
  // revoked when the chat closes; null marks a source that cannot be shown, so it is not retried.
  const quoteImages = new Map<string, string | null>();
  const clearQuoteImages = () => {
    for (const url of quoteImages.values()) {
      if (url) releaseDocumentUrl(url);
    }
    quoteImages.clear();
  };
  const configuredDefault = options.defaultModel ?? null;
  const configuredDefaultValue = configuredDefault
    ? `${configuredDefault.provider}\u001F${configuredDefault.model}`
    : "";
  let modelChoices: DocModelChoice[] | null = null;
  let modelLoading: Promise<void> | null = null;
  let modelError = "";
  let selectedModel = configuredDefaultValue;
  let selectedThinking = configuredDefault?.thinkingOptionId ?? "";
  let drag: {
    pointerId: number;
    startX: number;
    startY: number;
    left: number;
    top: number;
    width: number;
    height: number;
    header: QuoteElement;
  } | null = null;
  let resize: {
    pointerId: number;
    startX: number;
    startY: number;
    width: number;
    height: number;
    left: number;
    top: number;
    handle: QuoteElement;
  } | null = null;

  const setMode = (next: DocQuoteMode) => {
    mode = next;
    panel.setAttribute("data-mode", next);
  };

  const setAskError = (message: string) => {
    askError.textContent = message;
  };

  const modelValue = (choice: DocModelChoice) => `${choice.provider}\u001F${choice.id}`;

  const updateModelTrigger = () => {
    const choice = selectedModel
      ? modelChoices?.find((item) => modelValue(item) === selectedModel)
      : null;
    const configuredLabel =
      configuredDefault && selectedModel === configuredDefaultValue
        ? `${configuredDefault.providerLabel ?? configuredDefault.provider} · ${
            configuredDefault.modelLabel ?? configuredDefault.model
          }`
        : "";
    modelTriggerLabel.textContent = choice
      ? `${choice.providerLabel} · ${choice.label}`
      : configuredLabel || t("quote.followModel");
  };

  const filteredModelChoices = () => {
    const query = modelSearch.value.trim().toLowerCase();
    if (!query) return modelChoices ?? [];
    return (modelChoices ?? []).filter((choice) =>
      `${choice.providerLabel} ${choice.label}`.toLowerCase().includes(query),
    );
  };

  const renderThinking = () => {
    thinkingList.innerHTML = "";
    const choice = selectedModel
      ? modelChoices?.find((item) => modelValue(item) === selectedModel)
      : null;
    if (!choice || choice.thinking.length === 0) {
      thinkingRow.hidden = true;
      return;
    }
    thinkingRow.hidden = false;
    for (const option of choice.thinking) {
      const chip = dom.createElement("button");
      chip.setAttribute("type", "button");
      chip.setAttribute("class", "thinking-option");
      chip.setAttribute("data-thinking", option.id);
      if (option.id === selectedThinking) chip.setAttribute("data-selected", "true");
      chip.textContent = option.label;
      thinkingList.appendChild(chip);
    }
  };

  const renderModelList = () => {
    modelList.innerHTML = "";
    const defaultOption = dom.createElement("button");
    defaultOption.setAttribute("type", "button");
    defaultOption.setAttribute("class", "model-option");
    defaultOption.setAttribute("data-model-value", "");
    if (!selectedModel) defaultOption.setAttribute("data-selected", "true");
    const defaultLabel = dom.createElement("span");
    defaultLabel.setAttribute("class", "model-option-label");
    defaultLabel.textContent = t("quote.followModel");
    defaultOption.appendChild(defaultLabel);
    modelList.appendChild(defaultOption);

    if (!modelChoices) {
      const empty = dom.createElement("div");
      empty.setAttribute("class", "model-empty");
      empty.textContent = modelError
        ? t("quote.modelsUnavailable", { error: modelError })
        : t("quote.loadingModels");
      modelList.appendChild(empty);
      return;
    }

    const query = modelSearch.value.trim().toLowerCase();
    const filtered = filteredModelChoices();
    if (filtered.length === 0) {
      const empty = dom.createElement("div");
      empty.setAttribute("class", "model-empty");
      empty.textContent = query ? t("quote.noMatchingModels") : t("quote.noModels");
      modelList.appendChild(empty);
      return;
    }

    const groups = new Map<string, DocModelChoice[]>();
    for (const choice of filtered) {
      const group = groups.get(choice.provider);
      if (group) group.push(choice);
      else groups.set(choice.provider, [choice]);
    }
    for (const choices of groups.values()) {
      const header = dom.createElement("div");
      header.setAttribute("class", "model-group");
      header.textContent = choices[0]!.providerLabel;
      modelList.appendChild(header);
      for (const choice of choices) {
        const option = dom.createElement("button");
        option.setAttribute("type", "button");
        option.setAttribute("class", "model-option");
        option.setAttribute("data-model-value", modelValue(choice));
        if (selectedModel === modelValue(choice)) option.setAttribute("data-selected", "true");
        const label = dom.createElement("span");
        label.setAttribute("class", "model-option-label");
        label.textContent = choice.label;
        option.appendChild(label);
        modelList.appendChild(option);
      }
    }
  };

  const closeModelPicker = () => {
    modelPicker.hidden = true;
  };

  const openModelPicker = () => {
    modelPicker.hidden = false;
    renderModelList();
    renderThinking();
    updateModelTrigger();
    void loadModels();
    modelSearch.focus({ preventScroll: true });
  };

  const toggleModelPicker = () => {
    if (modelPicker.hidden) openModelPicker();
    else closeModelPicker();
  };

  const chooseModel = (value: string) => {
    const choice = value
      ? modelChoices?.find((item) => modelValue(item) === value)
      : null;
    selectedModel = choice ? value : "";
    selectedThinking = choice
      ? (choice.defaultThinking || choice.thinking[0]?.id || "")
      : "";
    updateModelTrigger();
    renderModelList();
    renderThinking();
  };

  const chooseThinking = (id: string) => {
    selectedThinking = id;
    renderThinking();
  };

  const snapshotStillLoading = (snapshot: {
    entries: ReadonlyArray<{ enabled?: boolean; status?: string }>;
  }) => snapshot.entries.some((entry) => entry.enabled !== false && entry.status === "loading");

  const loadModels = () => {
    if (modelLoading || (modelChoices && modelChoices.length > 0)) return modelLoading;
    modelError = "";
    modelChoices = null;
    if (!modelPicker.hidden) renderModelList();
    const providers = options.getPaseo().providers;
    const listOptions = options.workspaceRoot ? { cwd: options.workspaceRoot } : undefined;
    modelLoading = (async () => {
      try {
        // A daemon starting fresh lists provider catalogs lazily per workspace: the first
        // snapshot for a cold workspace returns "loading" with no models. Wait for the catalog
        // instead of showing an empty model picker.
        const deadline = Date.now() + MODEL_LOAD_TIMEOUT_MS;
        let snapshot = await providers.snapshot(listOptions);
        while (snapshotStillLoading(snapshot) && Date.now() < deadline) {
          await new Promise<void>((resolve) => setTimeout(resolve, MODEL_LOAD_RETRY_MS));
          snapshot = await providers.snapshot(listOptions);
        }
        if (snapshotStillLoading(snapshot)) throw new Error(t("quote.modelsStillLoading"));
        const choices: DocModelChoice[] = [];
        for (const entry of snapshot.entries) {
          if (entry.enabled === false) continue;
          const providerLabel = entry.label ?? entry.provider;
          for (const model of entry.models ?? []) {
            if (model.isSelectable === false) continue;
            const thinking = (model.thinkingOptions ?? []).map((option) => ({
              id: option.id,
              label: option.label,
              isDefault: option.isDefault,
            }));
            choices.push({
              provider: entry.provider,
              providerLabel,
              id: model.id,
              label: model.label || model.id,
              thinking,
              defaultThinking:
                model.defaultThinkingOptionId ??
                thinking.find((option) => option.isDefault)?.id ??
                thinking[0]?.id ??
                "",
            });
          }
        }
        modelChoices = choices;
        modelError = choices.length === 0 ? t("quote.noModels") : "";
        if (selectedModel && !choices.some((choice) => modelValue(choice) === selectedModel)) {
          selectedModel = configuredDefaultValue;
          selectedThinking = configuredDefault?.thinkingOptionId ?? "";
        }
        updateModelTrigger();
        renderThinking();
        if (!modelPicker.hidden) renderModelList();
      } catch (cause) {
        modelChoices = null;
        modelError = docQuoteMessage(cause, options.language);
        if (selectedModel !== configuredDefaultValue) {
          selectedModel = configuredDefaultValue;
          selectedThinking = configuredDefault?.thinkingOptionId ?? "";
        }
        updateModelTrigger();
        renderThinking();
        if (!modelPicker.hidden) renderModelList();
      } finally {
        modelLoading = null;
      }
    })();
    return modelLoading;
  };

  const selectedModelChoice = (): {
    provider: string;
    model: string;
    thinkingOptionId?: string;
    modeId?: string | null;
  } | null => {
    const separator = selectedModel.indexOf("\u001F");
    if (separator <= 0 || separator === selectedModel.length - 1) return null;
    const provider = selectedModel.slice(0, separator);
    return {
      provider,
      model: selectedModel.slice(separator + 1),
      thinkingOptionId: selectedThinking || undefined,
      // The saved quote mode is a preference for every provider; doc-quote applies it only when
      // the selected provider supports that mode, otherwise it uses the auto fallback.
      modeId: configuredDefault?.modeId ?? null,
    };
  };

  modelSearch.addEventListener("input", () => {
    if (!modelPicker.hidden) renderModelList();
  });
  modelSearch.addEventListener("keydown", (event: QuoteEvent) => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeModelPicker();
      return;
    }
    if (event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    const first = filteredModelChoices()[0];
    chooseModel(first ? modelValue(first) : "");
  });

  const setChatError = (message: string) => {
    chatError.textContent = message;
  };

  const setStatus = (label: string, running = false) => {
    chatStatus.textContent = label;
    dot.setAttribute("class", running ? "dot running" : "dot");
  };

  const updateSend = () => {
    button("send").disabled = busy || !chatField.value.trim();
  };

  const setBusy = (value: boolean) => {
    busy = value;
    askField.readOnly = value;
    chatField.readOnly = value;
    button("start").disabled = value;
    updateSend();
  };

  const applyPalette = (anchor: QuoteElement) => {
    const style = win.getComputedStyle(anchor);
    const foreground = parseRgba(style.color) ?? [220, 220, 220, 1];
    let background: Rgba | null = null;
    for (let node: QuoteElement | null = anchor; node && !background; node = node.parentElement) {
      const color = parseRgba(win.getComputedStyle(node).backgroundColor);
      if (color && color[3] > 0.95) background = color;
    }
    background ??= rgbaLuminance(foreground) > 0.5 ? [24, 24, 27, 1] : [250, 250, 250, 1];
    const dark = rgbaLuminance(background) < 0.5;
    const raised = mixRgba(background, foreground, dark ? 0.07 : 0.025);
    const tokens: Array<[string, string]> = [
      ["--dq-fg", rgbaCss(foreground)],
      ["--dq-muted", rgbaCss(foreground, 0.62)],
      ["--dq-faint", rgbaCss(foreground, 0.42)],
      ["--dq-border", rgbaCss(foreground, dark ? 0.16 : 0.14)],
      ["--dq-hover", rgbaCss(foreground, 0.09)],
      ["--dq-bg", rgbaCss(raised)],
      ["--dq-field", rgbaCss(background)],
      ["--dq-primary-fg", rgbaCss(background)],
      ["--dq-accent", dark ? "#7aa2ff" : "#2f6fed"],
      ["--dq-danger", dark ? "#f87171" : "#dc2626"],
      ["--dq-shadow", dark ? "0 12px 32px rgba(0, 0, 0, 0.5)" : "0 12px 32px rgba(0, 0, 0, 0.16)"],
      ["--dq-font", style.fontFamily || "system-ui, sans-serif"],
      ["--dq-mono", "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"],
    ];
    for (const [name, value] of tokens) host.style.setProperty(name, value);
  };

  const place = (anchor: QuoteRect, prefer: "above" | "below") => {
    const width = panel.offsetWidth || 320;
    const height = panel.offsetHeight || 40;
    const gap = 8;
    const left = clampQuote(
      anchor.left + anchor.width / 2 - width / 2,
      gap,
      win.innerWidth - width - gap,
    );
    const above = anchor.top - height - gap;
    const below = anchor.bottom + gap;
    const fitsAbove = above >= gap;
    const fitsBelow = below + height <= win.innerHeight - gap;
    const top =
      prefer === "above"
        ? fitsAbove || !fitsBelow
          ? above
          : below
        : fitsBelow || !fitsAbove
          ? below
          : above;
    host.style.setProperty("left", `${Math.round(left)}px`, "important");
    host.style.setProperty(
      "top",
      `${Math.round(clampQuote(top, gap, win.innerHeight - height - gap))}px`,
      "important",
    );
  };

  const elementOf = (node: QuoteNode | null): QuoteElement | null => {
    if (!node) return null;
    return node.nodeType === 1 ? (node as QuoteElement) : node.parentElement;
  };

  const onDragStart = (event: QuoteEvent) => {
    const target = elementOf(event.target);
    if (!target || target.closest("button")) return;
    const header = target.closest(".chat .head, .card .head");
    if (!header || event.clientX === undefined || event.clientY === undefined) return;
    const box = host.getBoundingClientRect();
    drag = {
      pointerId: event.pointerId ?? -1,
      startX: event.clientX,
      startY: event.clientY,
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
      header,
    };
    event.preventDefault();
    event.stopPropagation();
    panel.setAttribute("data-dragging", "true");
    try {
      if (drag.pointerId >= 0) header.setPointerCapture?.(drag.pointerId);
    } catch {
      // Pointer capture is best-effort; the document listeners still receive the drag.
    }
  };

  const onDragMove = (event: QuoteEvent) => {
    if (!drag) return;
    if (drag.pointerId >= 0 && event.pointerId !== undefined && event.pointerId !== drag.pointerId) {
      return;
    }
    if (event.clientX === undefined || event.clientY === undefined) return;
    event.preventDefault();
    const left = clampQuote(
      drag.left + event.clientX - drag.startX,
      8,
      win.innerWidth - drag.width - 8,
    );
    const top = clampQuote(
      drag.top + event.clientY - drag.startY,
      8,
      win.innerHeight - drag.height - 8,
    );
    host.style.setProperty("left", `${Math.round(left)}px`, "important");
    host.style.setProperty("top", `${Math.round(top)}px`, "important");
  };

  const onDragEnd = (event: QuoteEvent) => {
    if (!drag) return;
    if (drag.pointerId >= 0 && event.pointerId !== undefined && event.pointerId !== drag.pointerId) {
      return;
    }
    try {
      if (drag.pointerId >= 0) drag.header.releasePointerCapture?.(drag.pointerId);
    } catch {
      // The capture may already be gone after pointercancel.
    }
    drag = null;
    panel.removeAttribute("data-dragging");
  };

  const MIN_CHAT_WIDTH = 320;
  const MIN_CHAT_HEIGHT = 240;

  const onResizeStart = (event: QuoteEvent) => {
    const target = elementOf(event.target);
    if (!target?.closest("[data-resize-handle]")) return;
    if (event.clientX === undefined || event.clientY === undefined) return;
    const box = chatBody.getBoundingClientRect();
    const hostBox = host.getBoundingClientRect();
    chatBody.setAttribute("data-resized", "true");
    chatBody.style.setProperty("width", `${Math.round(box.width)}px`, "important");
    chatBody.style.setProperty("height", `${Math.round(box.height)}px`, "important");
    resize = {
      pointerId: event.pointerId ?? -1,
      startX: event.clientX,
      startY: event.clientY,
      width: box.width,
      height: box.height,
      left: hostBox.left,
      top: hostBox.top,
      handle: resizeHandle,
    };
    drag = null;
    panel.removeAttribute("data-dragging");
    panel.setAttribute("data-resizing", "true");
    event.preventDefault();
    event.stopPropagation();
    try {
      if (resize.pointerId >= 0) resizeHandle.setPointerCapture?.(resize.pointerId);
    } catch {
      // Pointer capture is best-effort; the document listeners still receive the resize.
    }
  };

  const onResizeMove = (event: QuoteEvent) => {
    if (!resize) return;
    if (resize.pointerId >= 0 && event.pointerId !== undefined && event.pointerId !== resize.pointerId) {
      return;
    }
    if (event.clientX === undefined || event.clientY === undefined) return;
    event.preventDefault();
    const maxWidth = Math.max(MIN_CHAT_WIDTH, win.innerWidth - resize.left - 8);
    const maxHeight = Math.max(MIN_CHAT_HEIGHT, win.innerHeight - resize.top - 8);
    const width = clampQuote(
      resize.width + event.clientX - resize.startX,
      MIN_CHAT_WIDTH,
      maxWidth,
    );
    const height = clampQuote(
      resize.height + event.clientY - resize.startY,
      MIN_CHAT_HEIGHT,
      maxHeight,
    );
    chatBody.style.setProperty("width", `${Math.round(width)}px`, "important");
    chatBody.style.setProperty("height", `${Math.round(height)}px`, "important");
  };

  const onResizeEnd = (event: QuoteEvent) => {
    if (!resize) return;
    if (resize.pointerId >= 0 && event.pointerId !== undefined && event.pointerId !== resize.pointerId) {
      return;
    }
    try {
      if (resize.pointerId >= 0) resize.handle.releasePointerCapture?.(resize.pointerId);
    } catch {
      // The capture may already be gone after pointercancel.
    }
    resize = null;
    panel.removeAttribute("data-resizing");
  };

  const codeLanguage = (block: QuoteElement | null): string | null => {
    if (!block) return null;
    const direct =
      block.getAttribute("data-paseo-markdown-language") ?? block.getAttribute("data-language");
    if (direct) return direct;
    const className = block.querySelector("code")?.getAttribute("class") ?? "";
    const match = className.match(/(?:^|\s)language-([\w+#.-]+)/);
    return match?.[1] ?? null;
  };

  const readSnapshot = (): DocSelectionSnapshot | null => {
    const selection = win.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
    const text = selection.toString();
    if (!text.trim()) return null;

    const range = selection.getRangeAt(0);
    const start = elementOf(range.startContainer);
    const end = elementOf(range.endContainer);
    if (!start || !end) return null;
    if (!container.contains(start) || !surface.contains(start)) return null;
    if (!surface.contains(end)) return null;
    if (host.contains(start) || host.contains(end)) return null;
    if (start.closest("textarea, input")) return null;

    const path = options.documentPath();
    if (!path) return null;

    const rects = range.getClientRects();
    const bounds = range.getBoundingClientRect();
    const first = rects.length > 0 ? rects[0]! : bounds;
    const last = rects.length > 0 ? rects[rects.length - 1]! : bounds;
    if (first.width === 0 && first.height === 0) return null;

    const common = elementOf(range.commonAncestorContainer);
    const block = common?.closest("pre") ?? null;
    const inCode = Boolean(block || common?.closest("code"));
    return {
      source: { text, code: inCode ? { language: codeLanguage(block) } : null },
      path,
      first,
      last,
      anchor: start,
    };
  };

  const showBar = (next: DocSelectionSnapshot) => {
    snapshot = next;
    setMode("bar");
    setAskError("");
    button("copy").innerHTML = docQuoteIcon(DOC_QUOTE_ICON.copy);
    applyPalette(next.anchor);
    host.style.setProperty("display", "block", "important");
    place(next.first, "above");
  };

  const stopChat = () => {
    mathGeneration += 1;
    for (const cleanup of mathCleanups) cleanup();
    mathCleanups = [];
    clearQuoteImages();
    stopTimeline?.();
    stopTimeline = null;
    chat = null;
    messages.innerHTML = "";
    chatField.value = "";
    setChatError("");
    setStatus("");
    permission.hidden = true;
  };

  const pauseChat = () => {
    stopTimeline?.();
    stopTimeline = null;
    setStatus("");
    permission.hidden = true;
  };

  const panelVisible = () => {
    if (!container.isConnected || container.getClientRects().length === 0) return false;
    const style = win.getComputedStyle(container);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const box = container.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return false;
    return (
      box.right > 0 &&
      box.bottom > 0 &&
      box.left < win.innerWidth &&
      box.top < win.innerHeight
    );
  };

  const placeChip = () => {
    if (!panelVisible()) {
      host.style.setProperty("display", "none", "important");
      return;
    }
    const box = container.getBoundingClientRect();
    const width = panel.offsetWidth || 240;
    const height = panel.offsetHeight || 34;
    const left = clampQuote(box.left + 12, 8, win.innerWidth - width - 8);
    const top = clampQuote(box.bottom - height - 12, 8, win.innerHeight - height - 8);
    host.style.setProperty("display", "block", "important");
    host.style.setProperty("left", `${Math.round(left)}px`, "important");
    host.style.setProperty("top", `${Math.round(top)}px`, "important");
  };

  const minimize = () => {
    if (!chat) return;
    pauseChat();
    drag = null;
    panel.removeAttribute("data-dragging");
    setMode("chip");
    restoreTitle.textContent = chat.title;
    applyPalette(snapshot?.anchor ?? surface);
    host.style.setProperty("display", "block", "important");
    placeChip();
  };

  const restoreChat = () => {
    if (!chat) return;
    openChat();
  };

  const hide = () => {
    win.clearTimeout(flashTimer);
    drag = null;
    resize = null;
    panel.removeAttribute("data-dragging");
    panel.removeAttribute("data-resizing");
    closeModelPicker();
    stopChat();
    setMode("hidden");
    snapshot = null;
    setBusy(false);
    askField.value = "";
    setAskError("");
    host.style.setProperty("display", "none", "important");
  };

  const discardChat = () => {
    options.onChatChange?.(null);
    hide();
  };

  const backToBar = () => {
    if (!snapshot) return;
    setMode("bar");
    host.style.setProperty("display", "block", "important");
    place(snapshot.first, "above");
  };

  const openAsk = () => {
    if (!snapshot) return;
    stopChat();
    setMode("ask");
    quotePreview.textContent = snapshot.source.text;
    pathLabel.textContent = fileName(snapshot.path);
    askField.value = "";
    askField.placeholder = t("quote.askPlaceholder");
    setAskError("");
    hint.textContent = t("quote.hint");
    closeModelPicker();
    updateModelTrigger();
    void loadModels();
    applyPalette(snapshot.anchor);
    host.style.setProperty("display", "block", "important");
    place(snapshot.last, "below");
    askField.focus({ preventScroll: true });
  };

  const renderEmphasis = (parent: QuoteElement, text: string) => {
    const pattern = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
    let last = 0;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      if (match.index > last) {
        parent.appendChild(dom.createTextNode(text.slice(last, match.index)));
      }
      const raw = match[0]!;
      const node = dom.createElement(raw.startsWith("`") ? "code" : "strong");
      node.textContent = raw.startsWith("`") ? raw.slice(1, -1) : raw.slice(2, -2);
      parent.appendChild(node);
      last = match.index + raw.length;
    }
    if (last < text.length) parent.appendChild(dom.createTextNode(text.slice(last)));
  };

  const appendImage = (parent: QuoteElement, source: string, alt: string) => {
    const image = dom.createElement("img");
    image.setAttribute("class", "md-image");
    image.setAttribute("src", source);
    image.setAttribute("alt", alt);
    image.setAttribute("loading", "lazy");
    parent.appendChild(image);
  };

  const renderImage = (parent: QuoteElement, alt: string, source: string) => {
    if (/^data:image\/(?:png|jpe?g|gif|webp|bmp|avif);base64,/i.test(source)) {
      appendImage(parent, source, alt);
      return;
    }
    const resolved = quoteImages.get(source);
    if (typeof resolved === "string") {
      appendImage(parent, resolved, alt);
      return;
    }
    const state = dom.createElement("span");
    state.setAttribute("class", "md-image-state");
    state.textContent = resolved === null ? t("quote.imageFailed") : t("quote.imageLoading");
    if (alt) state.setAttribute("title", alt);
    parent.appendChild(state);
  };

  const isLocalImageSource = (raw: string): boolean => {
    let value = raw.trim();
    if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1).trim();
    if (!value || /^(?:https?:|data:|blob:)/i.test(value)) return false;
    const clean = value.replace(/[?#].*$/, "");
    return /\.(?:png|jpe?g|gif|webp|bmp|avif|svg|ico)$/i.test(clean);
  };

  const renderInline = (parent: QuoteElement, text: string) => {
    const pattern = /(!)?\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"\n]*")?\s*\)/g;
    let last = 0;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const source = (match[3] ?? match[4] ?? "").trim();
      // Models often link generated preview images instead of embedding them with `![]()`.
      if (match[1] !== "!" && !isLocalImageSource(source)) continue;
      if (match.index > last) renderEmphasis(parent, text.slice(last, match.index));
      renderImage(parent, match[2] ?? "", source);
      last = match.index + match[0].length;
    }
    if (last < text.length) renderEmphasis(parent, text.slice(last));
  };

  const imageSources = (text: string): string[] => {
    const pattern = /(!)?\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"\n]*")?\s*\)/g;
    const sources: string[] = [];
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const source = (match[2] ?? match[3] ?? "").trim();
      if (!source) continue;
      if (match[1] !== "!" && !isLocalImageSource(source)) continue;
      sources.push(source);
    }
    return sources;
  };

  const renderAssistantBox = (box: QuoteElement, text: string) => {
    for (const block of splitDocBlocks(text)) {
      if (block.kind === "table") {
        const table = dom.createElement("table");
        table.setAttribute("class", "md-table");
        const thead = dom.createElement("thead");
        const headerRow = dom.createElement("tr");
        block.rows[0]!.forEach((cell, index) => {
          const th = dom.createElement("th");
          const align = block.aligns[index];
          if (align) th.setAttribute("class", `align-${align}`);
          renderInline(th, cell);
          headerRow.appendChild(th);
        });
        thead.appendChild(headerRow);
        table.appendChild(thead);
        if (block.rows.length > 1) {
          const tbody = dom.createElement("tbody");
          for (const row of block.rows.slice(1)) {
            const tr = dom.createElement("tr");
            row.forEach((cell, index) => {
              const td = dom.createElement("td");
              const align = block.aligns[index];
              if (align) td.setAttribute("class", `align-${align}`);
              renderInline(td, cell);
              tr.appendChild(td);
            });
            tbody.appendChild(tr);
          }
          table.appendChild(tbody);
        }
        box.appendChild(table);
        continue;
      }
      const child = dom.createElement("div");
      child.setAttribute("class", `block ${block.kind}`);
      if (block.kind === "code") {
        child.textContent = block.text;
      } else {
        renderInline(
          child,
          block.kind === "text"
            ? block.text.replace(/^(\s*)[-*]\s+/gm, "$1• ")
            : block.text,
        );
      }
      box.appendChild(child);
    }
  };

  const applyMath = async (
    items: ReadonlyArray<{ box: QuoteElement; text: string }>,
    final: boolean,
    generation: number,
    stick: boolean,
  ) => {
    if (!final || !options.renderMath || items.length === 0) return;
    for (const item of items) {
      if (!/\$|\\\(|\\\[/.test(item.text)) continue;
      let rendered = mathCache.get(item.text);
      if (!rendered) {
        try {
          const result = await options.renderMath(item.text);
          rendered = { text: result.text, formulas: result.formulas };
          mathCache.set(item.text, rendered);
        } catch {
          continue;
        }
      }
      if (generation !== mathGeneration || !item.box.isConnected) continue;
      item.box.innerHTML = "";
      renderAssistantBox(item.box, rendered.text);
      if (rendered.formulas.length > 0) {
        const cleanup = injectMath(item.box, rendered.formulas);
        if (cleanup) mathCleanups.push(cleanup);
      }
      if (stick) messages.scrollTop = messages.scrollHeight;
    }
  };

  const applyImages = async (
    items: ReadonlyArray<{ box: QuoteElement; text: string }>,
    final: boolean,
    generation: number,
    stick: boolean,
  ) => {
    if (!final || !options.resolveImage || items.length === 0) return;
    const sources = new Set<string>();
    for (const item of items) {
      for (const source of imageSources(item.text)) {
        if (sources.size >= 12) break;
        if (quoteImages.has(source) || /^data:image\//i.test(source)) continue;
        sources.add(source);
      }
      if (sources.size >= 12) break;
    }
    if (sources.size === 0) return;

    const resolved = await Promise.all(
      [...sources].map(async (source) => {
        try {
          const result = await options.resolveImage!(source);
          return {
            source,
            url: result ? createDocumentUrl(result.bytes, result.mimeType) : null,
          };
        } catch {
          return { source, url: null };
        }
      }),
    );
    if (generation !== mathGeneration) return;

    let changed = false;
    for (const item of resolved) {
      if (quoteImages.has(item.source)) continue;
      quoteImages.set(item.source, item.url);
      changed = true;
    }
    // Anything beyond the per-render cap, or filtered out above, becomes a failure placeholder
    // instead of a permanently spinning "loading" label.
    for (const item of items) {
      for (const source of imageSources(item.text)) {
        if (quoteImages.has(source) || /^data:image\//i.test(source)) continue;
        quoteImages.set(source, null);
        changed = true;
      }
    }
    if (!changed) return;

    for (const item of items) {
      if (!item.box.isConnected) continue;
      item.box.innerHTML = "";
      renderAssistantBox(item.box, item.text);
    }
    if (stick) messages.scrollTop = messages.scrollHeight;
  };

  const renderTurns = (turns: readonly DocChatTurn[], final: boolean) => {
    mathGeneration += 1;
    for (const cleanup of mathCleanups) cleanup();
    mathCleanups = [];
    const generation = mathGeneration;
    const initialQuestion = chat?.question?.trim();
    // A child agent created with `prompt` does not expose that first prompt as a user_message in
    // the projected timeline. Put it back at the top unless the host already included it.
    const head = turns[0];
    const shown = head?.role === "user" && head.text.includes(initialQuestion ?? "");
    const history =
      initialQuestion && !shown
        ? [
            {
              role: "user" as const,
              text: initialQuestion,
              quote: chat?.quote?.trim() || undefined,
            },
            ...turns,
          ]
        : turns;
    const stick =
      messages.scrollHeight - messages.scrollTop - messages.clientHeight < 48 ||
      history.length <= 1;
    messages.innerHTML = "";
    const assistants: Array<{ box: QuoteElement; text: string }> = [];
    if (history.length === 0) {
      const empty = dom.createElement("div");
      empty.setAttribute("class", "muted");
      empty.textContent = t("quote.preparingAnswer");
      messages.appendChild(empty);
    } else {
      for (const turn of history) {
        const box = dom.createElement("div");
        box.setAttribute("class", "msg");
        box.setAttribute("data-role", turn.role);
        if (turn.role === "user") {
          if (turn.quote) {
            const quoted = dom.createElement("div");
            quoted.setAttribute("class", "msg-quote");
            quoted.textContent = turn.quote;
            box.appendChild(quoted);
          }
          const question = dom.createElement("div");
          question.setAttribute("class", "msg-question");
          question.textContent = turn.text;
          box.appendChild(question);
        } else {
          renderAssistantBox(box, turn.text);
          assistants.push({ box, text: turn.text });
        }
        messages.appendChild(box);
      }
    }
    if (stick) messages.scrollTop = messages.scrollHeight;
    void applyImages(assistants, final, generation, stick).then(() => {
      if (generation === mathGeneration) void applyMath(assistants, final, generation, stick);
    });
  };

  const openChat = () => {
    const current = chat;
    if (!current) return;
    if (!panelVisible()) {
      restoreTitle.textContent = current.title;
      setMode("chip");
      host.style.setProperty("display", "none", "important");
      return;
    }
    setMode("chat");
    chatTitle.textContent = current.title;
    setChatError("");
    setStatus(t("quote.preparing"), true);
    permission.hidden = true;
    button("open-tab").hidden = !options.openAgent;
    button("permission").hidden = !options.openAgent;
    applyPalette(snapshot?.anchor ?? surface);
    host.style.setProperty("display", "block", "important");
    if (snapshot) {
      place(snapshot.last, "below");
    } else {
      const box = container.getBoundingClientRect();
      place(
        {
          top: box.top + 24,
          bottom: box.top + 24,
          left: box.left + 24,
          right: box.left + 24,
          width: 0,
          height: 0,
        },
        "below",
      );
    }
    updateSend();
    messages.innerHTML = "";
    chatField.focus({ preventScroll: true });

    const handle = options.getPaseo().agents.ref(current.agentId);
    let cancelled = false;
    let timer: number | null = null;
    let streaming = true;

    const updateRunning = (value: boolean) => {
      streaming = value;
      setStatus(value ? t("quote.thinking") : "", value);
    };

    const scheduleLoad = () => {
      if (cancelled || timer !== null) return;
      timer = win.setTimeout(() => {
        timer = null;
        if (cancelled) return;
        readDocChatTurns(handle, 200).then(
          (turns) => {
            if (cancelled) return;
            renderTurns(turns, !streaming);
          },
          (cause: unknown) => {
            if (!cancelled) setChatError(docQuoteMessage(cause, options.language));
          },
        );
      }, 250);
    };

    readDocChatTurns(handle, 200).then(
      (turns) => {
        if (!cancelled) renderTurns(turns, !streaming);
      },
      (cause: unknown) => {
        if (!cancelled) setChatError(docQuoteMessage(cause, options.language));
      },
    );

    void handle
      .refresh()
      .then((result) => {
        if (cancelled || !result) return;
        const agent = result.agent;
        const active = agent.status === "running" || agent.status === "initializing";
        updateRunning(active);
        permission.hidden = (agent.pendingPermissions?.length ?? 0) === 0;
        if (!chat?.question) {
          const recovered = questionFromChatTitle(agent.title, options.language);
          if (recovered) {
            chat = { ...chat!, question: recovered };
            options.onChatChange?.(chat);
            scheduleLoad();
          }
        }
        if (!active) scheduleLoad();
      })
      .catch(() => {});

    try {
      const subscription = handle.timeline.subscribe((event) => {
        if (cancelled) return;
        const stream = event.event;
        if (stream.type === "turn_started") {
          updateRunning(true);
        } else if (stream.type === "turn_completed") {
          updateRunning(false);
        } else if (stream.type === "turn_failed") {
          updateRunning(false);
          setChatError(stream.error);
        } else if (stream.type === "permission_requested") {
          permission.hidden = false;
        } else if (stream.type === "permission_resolved") {
          permission.hidden = true;
        } else if (stream.type === "error") {
          updateRunning(false);
          setChatError(stream.error);
        }
        scheduleLoad();
      });
      stopTimeline = () => {
        cancelled = true;
        if (timer !== null) win.clearTimeout(timer);
        timer = null;
        subscription();
      };
    } catch (cause) {
      setChatError(docQuoteMessage(cause, options.language));
    }
  };

  const startChat = async () => {
    const current = snapshot;
    if (!current || busy) return;
    closeModelPicker();
    const quote = formatDocQuote(current.source);
    if (!quote) return;
    const displayQuote = current.source.text
      .replace(/\u00a0/g, " ")
      .replace(/\r\n?/g, "\n")
      .trim()
      .slice(0, 4_000);
    const question = askField.value;
    setBusy(true);
    setAskError("");
    hint.textContent = t("quote.creating");
    try {
      const result = await startDocSideChat(options.getPaseo(), {
        workspaceId: options.workspaceId,
        path: current.path,
        quote,
        question,
        selection: selectedModelChoice(),
        language: options.language,
      });
      setBusy(false);
      chat = {
        agentId: result.agentId,
        title: t("quote.chatTitleWithFile", { name: fileName(current.path) }),
        question: (question.trim() || t("docQuote.defaultQuestion")).slice(0, 4_000),
        quote: displayQuote || undefined,
      };
      options.onChatChange?.(chat);
      openChat();
    } catch (cause) {
      setBusy(false);
      hint.textContent = t("quote.hint");
      setAskError(docQuoteMessage(cause, options.language));
    }
  };

  const sendChat = async () => {
    const text = chatField.value.trim();
    const current = chat;
    if (!text || busy || !current) return;
    setBusy(true);
    setChatError("");
    try {
      await sendDocChatMessage(options.getPaseo(), current.agentId, text);
      chatField.value = "";
      setStatus(t("quote.thinking"), true);
      updateSend();
    } catch (cause) {
      setChatError(docQuoteMessage(cause, options.language));
    } finally {
      setBusy(false);
    }
  };

  const copyQuote = () => {
    if (!snapshot) return;
    const value = formatDocQuote(snapshot.source);
    void copyText(value)
      .then(() => {
        const target = button("copy");
        target.innerHTML = docQuoteIcon(DOC_QUOTE_ICON.check);
        win.clearTimeout(flashTimer);
        flashTimer = win.setTimeout(hide, 700);
      })
      .catch(() => {});
  };

  const openAgentTab = () => {
    if (!chat || !options.openAgent) return;
    const agentId = chat.agentId;
    // Keep the quote chat alive and collapse it into the pill. Opening the child as a regular
    // tab switches away from the Docs panel; the pill returns when the panel is visible again.
    minimize();
    options.openAgent(agentId);
  };

  const runAction = (action: string) => {
    if (action === "ask") openAsk();
    else if (action === "copy") copyQuote();
    else if (action === "close") hide();
    else if (action === "minimize") minimize();
    else if (action === "restore") restoreChat();
    else if (action === "discard") discardChat();
    else if (action === "model-picker") toggleModelPicker();
    else if (action === "back") backToBar();
    else if (action === "start") void startChat();
    else if (action === "send") void sendChat();
    else if (action === "open-tab") openAgentTab();
    else if (action === "permission") openAgentTab();
  };

  const onPanelPointerDown = (event: QuoteEvent) => {
    const composed = event.composedPath?.() ?? [];
    if (composed.includes(askField) || composed.includes(chatField)) return;
    if (event.target === askField || event.target === chatField) return;
    if (composed.includes(modelSearch) || event.target === modelSearch) return;
    if (elementOf(event.target)?.closest(".model-picker, .model-row")) return;
    // Keep native text selection working in the chat transcript.
    if (elementOf(event.target)?.closest(".messages")) return;
    event.preventDefault();
  };
  const onPanelClick = (event: QuoteEvent) => {
    const target = elementOf(event.target)?.closest("button[data-action]") as QuoteButton | null;
    const action = target?.getAttribute("data-action");
    if (action && !target!.disabled) runAction(action);
  };
  const onModelListClick = (event: QuoteEvent) => {
    const target = elementOf(event.target)?.closest("[data-model-value]");
    const value = target?.getAttribute("data-model-value");
    if (typeof value === "string") chooseModel(value);
  };
  const onThinkingClick = (event: QuoteEvent) => {
    const target = elementOf(event.target)?.closest("[data-thinking]");
    const id = target?.getAttribute("data-thinking");
    if (id) chooseThinking(id);
  };
  panel.addEventListener("mousedown", onPanelPointerDown);
  panel.addEventListener("pointerdown", onDragStart);
  panel.addEventListener("click", onPanelClick);
  modelList.addEventListener("click", onModelListClick);
  thinkingList.addEventListener("click", onThinkingClick);
  resizeHandle.addEventListener("pointerdown", onResizeStart);
  dom.addEventListener("pointermove", onDragMove, true);
  dom.addEventListener("pointerup", onDragEnd, true);
  dom.addEventListener("pointercancel", onDragEnd, true);
  dom.addEventListener("pointermove", onResizeMove, true);
  dom.addEventListener("pointerup", onResizeEnd, true);
  dom.addEventListener("pointercancel", onResizeEnd, true);

  const onAskKeyDown = (event: QuoteEvent) => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      hide();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    void startChat();
  };
  const onChatKeyDown = (event: QuoteEvent) => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      minimize();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    void sendChat();
  };
  askField.addEventListener("keydown", onAskKeyDown);
  chatField.addEventListener("keydown", onChatKeyDown);
  chatField.addEventListener("input", updateSend);

  const sync = () => {
    syncTimer = 0;
    if (mode !== "hidden" && mode !== "bar") return;
    const next = readSnapshot();
    if (next) {
      showBar(next);
    } else if (mode === "bar") {
      setMode("hidden");
      snapshot = null;
      host.style.setProperty("display", "none", "important");
    }
  };
  const scheduleSync = () => {
    if (syncTimer !== 0) return;
    syncTimer = win.setTimeout(sync, 10);
  };

  const inside = (event: QuoteEvent) => event.target !== null && host.contains(event.target);
  const onPointerDown = (event: QuoteEvent) => {
    if (!modelPicker.hidden) {
      const composed = event.composedPath?.() ?? [];
      if (
        !composed.includes(modelPicker) &&
        !composed.includes(modelSearch) &&
        !composed.includes(modelTrigger)
      ) {
        closeModelPicker();
      }
    }
    if (inside(event) || mode === "hidden") return;
    if (mode === "ask" && askField.value.trim()) return;
    if (mode === "chat" || mode === "chip") return;
    hide();
  };
  const onPointerUp = (event: QuoteEvent) => {
    if (!inside(event)) scheduleSync();
  };
  const onKeyUp = (event: QuoteEvent) => {
    if (event.shiftKey && !inside(event)) scheduleSync();
  };
  const onSelectionChange = () => {
    if (mode !== "bar") return;
    const selection = win.getSelection();
    if (!selection || selection.isCollapsed) {
      setMode("hidden");
      snapshot = null;
      host.style.setProperty("display", "none", "important");
    }
  };
  const keepOnScreen = () => {
    const box = host.getBoundingClientRect();
    const left = clampQuote(box.left, 8, win.innerWidth - box.width - 8);
    const top = clampQuote(box.top, 8, win.innerHeight - box.height - 8);
    if (Math.abs(left - box.left) >= 1) {
      host.style.setProperty("left", `${Math.round(left)}px`, "important");
    }
    if (Math.abs(top - box.top) >= 1) {
      host.style.setProperty("top", `${Math.round(top)}px`, "important");
    }
    if (mode === "chat" && chatBody.getAttribute("data-resized") === "true") {
      const current = host.getBoundingClientRect();
      const width = Math.min(chatBody.offsetWidth, Math.max(MIN_CHAT_WIDTH, win.innerWidth - current.left - 8));
      const height = Math.min(chatBody.offsetHeight, Math.max(MIN_CHAT_HEIGHT, win.innerHeight - current.top - 8));
      if (width !== chatBody.offsetWidth) {
        chatBody.style.setProperty("width", `${Math.round(width)}px`, "important");
      }
      if (height !== chatBody.offsetHeight) {
        chatBody.style.setProperty("height", `${Math.round(height)}px`, "important");
      }
    }
  };
  const onViewportChange = () => {
    if (mode === "bar") scheduleSync();
    else if (mode === "ask" || mode === "chat") keepOnScreen();
    else if (mode === "chip") placeChip();
  };

  dom.addEventListener("pointerdown", onPointerDown, true);
  dom.addEventListener("pointerup", onPointerUp, true);
  dom.addEventListener("keyup", onKeyUp, true);
  dom.addEventListener("selectionchange", onSelectionChange);
  win.addEventListener("scroll", onViewportChange, true);
  win.addEventListener("resize", onViewportChange);

  const visibilityObserver =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          if (!panelVisible()) {
            if (mode !== "hidden") host.style.setProperty("display", "none", "important");
            return;
          }
          if (mode === "chip") {
            placeChip();
          } else if (mode === "ask" || mode === "chat") {
            host.style.setProperty("display", "block", "important");
            keepOnScreen();
          } else if (mode === "bar") {
            setMode("hidden");
            snapshot = null;
            host.style.setProperty("display", "none", "important");
          }
        });
  visibilityObserver?.observe(container);

  if (options.initialChat) {
    chat = options.initialChat;
    restoreTitle.textContent = chat.title;
    setMode("chip");
    applyPalette(surface);
    host.style.setProperty("display", "block", "important");
    placeChip();
  }

  return () => {
    visibilityObserver?.disconnect();
    drag = null;
    resize = null;
    stopChat();
    win.clearTimeout(syncTimer);
    win.clearTimeout(flashTimer);
    dom.removeEventListener("pointerdown", onPointerDown, true);
    dom.removeEventListener("pointerup", onPointerUp, true);
    dom.removeEventListener("pointermove", onDragMove, true);
    dom.removeEventListener("pointerup", onDragEnd, true);
    dom.removeEventListener("pointercancel", onDragEnd, true);
    dom.removeEventListener("pointermove", onResizeMove, true);
    dom.removeEventListener("pointerup", onResizeEnd, true);
    dom.removeEventListener("pointercancel", onResizeEnd, true);
    dom.removeEventListener("keyup", onKeyUp, true);
    dom.removeEventListener("selectionchange", onSelectionChange);
    win.removeEventListener("scroll", onViewportChange, true);
    win.removeEventListener("resize", onViewportChange);
    panel.removeEventListener("mousedown", onPanelPointerDown);
    panel.removeEventListener("pointerdown", onDragStart);
    panel.removeEventListener("click", onPanelClick);
    modelList.removeEventListener("click", onModelListClick);
    thinkingList.removeEventListener("click", onThinkingClick);
    resizeHandle.removeEventListener("pointerdown", onResizeStart);
    askField.removeEventListener("keydown", onAskKeyDown);
    chatField.removeEventListener("keydown", onChatKeyDown);
    chatField.removeEventListener("input", updateSend);
    host.remove();
  };
}
