import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RpcInput } from "@getpaseo/plugin";
import { docKind, readQuoteImageRpc, resolveDocLink } from "../shared/docs";
import { parseLocalImageSource } from "../shared/quote-image-source";
import { resolveDocPath } from "./docs";

const MAX_QUOTE_IMAGE_BYTES = 12 * 1024 * 1024;
const EMPTY = new Uint8Array(0);

/** Mirrors the daemon's own Paseo home resolution so attachment roots never come from a reply. */
function paseoHome(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.PASEO_HOME ?? "~/.paseo";
  if (raw === "~") return os.homedir();
  if (raw.startsWith("~/")) return path.join(os.homedir(), raw.slice(2));
  return path.resolve(raw);
}

function attachmentRoots(): string[] {
  const home = paseoHome();
  return [path.join(home, "paseo-attachments"), path.join(home, "desktop-attachments")];
}

/** Antigravity stores generated preview images under its own brain scratch folders. */
function antigravityBrainRoots(): string[] {
  const home = os.homedir();
  return [
    path.join(home, ".gemini", "antigravity", "brain"),
    path.join(home, ".gemini", "antigravity-cli", "brain"),
  ];
}

/** The path relative to root when target stays inside it, else null. Pure string comparison. */
function relativeInside(root: string, target: string): string | null {
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel;
}

async function realPathOrNull(value: string): Promise<string | null> {
  try {
    return await fs.realpath(value);
  } catch {
    return null;
  }
}

async function readImageFile(file: string): Promise<Uint8Array> {
  const stat = await fs.stat(file);
  if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_QUOTE_IMAGE_BYTES) return EMPTY;
  return new Uint8Array(await fs.readFile(file));
}

async function readWorkspaceRelative(
  workspaceRoot: string,
  relative: string,
): Promise<Uint8Array> {
  const read = async (candidate: string): Promise<Uint8Array> => {
    const target = await realPathOrNull(path.resolve(workspaceRoot, candidate));
    if (!target || !relativeInside(workspaceRoot, target)) return EMPTY;
    return readImageFile(target);
  };
  const exact = await read(relative);
  if (exact.length > 0) return exact;
  const resolved = await resolveDocPath({ root: workspaceRoot, path: relative, suffix: true });
  return resolved.path ? read(resolved.path) : EMPTY;
}

async function readWorkspaceAbsolute(
  workspaceRoot: string,
  lexicalRoot: string,
  absolute: string,
): Promise<Uint8Array> {
  const target = path.resolve(absolute);
  const insideLexical = relativeInside(lexicalRoot, target) ?? relativeInside(workspaceRoot, target);
  if (!insideLexical) return EMPTY;
  const realTarget = await realPathOrNull(target);
  if (!realTarget || !relativeInside(workspaceRoot, realTarget)) return EMPTY;
  return readImageFile(realTarget);
}

/**
 * Reads an attachment only when the reply path resolves inside one of the daemon's own Paseo
 * attachment folders, after resolving symlinks. A directory elsewhere that merely looks like an
 * attachment folder is never trusted.
 */
async function readAttachment(absolute: string): Promise<Uint8Array> {
  const target = path.resolve(absolute);
  for (const root of attachmentRoots()) {
    const lexicalRoot = path.resolve(root);
    const realRoot = await realPathOrNull(lexicalRoot);
    if (!realRoot) continue;
    if (!relativeInside(lexicalRoot, target) && !relativeInside(realRoot, target)) continue;
    const realTarget = await realPathOrNull(target);
    if (!realTarget || !relativeInside(realRoot, realTarget)) continue;
    return readImageFile(realTarget);
  }
  return EMPTY;
}

/**
 * Reads an image that Antigravity generated in its own per-conversation scratch folder. The
 * daemon decides the brain root; the reply path must stay inside brain/<conversation>/scratch
 * after resolving symlinks.
 */
async function readAntigravityScratch(absolute: string): Promise<Uint8Array> {
  const target = path.resolve(absolute);
  for (const brainRoot of antigravityBrainRoots()) {
    const lexicalRoot = path.resolve(brainRoot);
    const lexicalRelative = path.relative(lexicalRoot, target);
    if (!lexicalRelative || lexicalRelative.startsWith("..") || path.isAbsolute(lexicalRelative)) {
      continue;
    }
    const lexicalParts = lexicalRelative.split(path.sep);
    if (lexicalParts.length < 3 || lexicalParts[1]?.toLowerCase() !== "scratch") continue;

    const realRoot = await realPathOrNull(lexicalRoot);
    const realTarget = await realPathOrNull(target);
    if (!realRoot || !realTarget) continue;
    const realRelative = path.relative(realRoot, realTarget);
    if (!realRelative || realRelative.startsWith("..") || path.isAbsolute(realRelative)) continue;
    const realParts = realRelative.split(path.sep);
    if (realParts.length < 3 || realParts[1]?.toLowerCase() !== "scratch") continue;
    return readImageFile(realTarget);
  }
  return EMPTY;
}

/**
 * Reads a local image referenced by a quote-chat reply. Workspace images resolve inside the
 * workspace root only. Attachment images are accepted only when the daemon resolves them inside
 * its own Paseo attachment folders, and generated Antigravity previews only inside the daemon's
 * Antigravity brain scratch folders. Everything else returns empty bytes.
 */
export async function readQuoteImage({
  root,
  basePath,
  source,
}: RpcInput<typeof readQuoteImageRpc>): Promise<Uint8Array> {
  const parsed = parseLocalImageSource(source);
  if (!parsed || !path.isAbsolute(root) || docKind(parsed.path) !== "image") return EMPTY;
  const lexicalRoot = path.resolve(root);
  const workspaceRoot = await realPathOrNull(lexicalRoot);
  if (!workspaceRoot) return EMPTY;

  try {
    if (parsed.kind === "relative") {
      const relative = resolveDocLink(basePath ?? "", parsed.path);
      if (!relative || docKind(relative) !== "image") return EMPTY;
      return await readWorkspaceRelative(workspaceRoot, relative);
    }

    const inWorkspace = await readWorkspaceAbsolute(workspaceRoot, lexicalRoot, parsed.path);
    if (inWorkspace.length > 0) return inWorkspace;
    const attachment = await readAttachment(parsed.path);
    if (attachment.length > 0) return attachment;
    const antigravityImage = await readAntigravityScratch(parsed.path);
    if (antigravityImage.length > 0) return antigravityImage;

    // Markdown root-relative paths such as `/assets/figure.png` stay inside the workspace.
    if (parsed.path.startsWith("/") && !parsed.path.startsWith("//")) {
      const relative = resolveDocLink(basePath ?? "", parsed.path);
      if (!relative || docKind(relative) !== "image") return EMPTY;
      return await readWorkspaceRelative(workspaceRoot, relative);
    }
    return EMPTY;
  } catch {
    return EMPTY;
  }
}
