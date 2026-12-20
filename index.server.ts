import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  findDocxFile,
  listDirectory,
  readBinaryFile,
  readDocxFile,
  readTextFile,
  resolveDocPath,
  searchFiles,
  writeTextFile,
} from "./server/docs";
import { renderMathInMarkdown } from "./server/math";
import { sanitizeMarkdownImages } from "./server/markdown-sanitize";
import { readQuoteImage } from "./server/quote-images";
import { assertWorkspaceRoot } from "./server/workspace";
import { quoteSettings } from "./shared/quote-settings";
import {
  findDocxRpc,
  listDirectoryRpc,
  readBytesRpc,
  readDocxRpc,
  readQuoteImageRpc,
  readTextRpc,
  renderMathRpc,
  resolveDocPathRpc,
  sanitizeMarkdownRpc,
  searchFilesRpc,
  writeTextRpc,
} from "./shared/docs";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(quoteSettings);

  // Every document RPC takes the workspace root from the client; confirm on the daemon that it is
  // a registered workspace directory before reading, searching, rendering or writing inside it.
  const withWorkspaceRoot =
    <Input extends { root: string }, Output>(
      handler: (input: Input) => Output | Promise<Output>,
    ) =>
    async (input: Input, context: { paseo: PluginHandlerContext["paseo"] }): Promise<Output> => {
      await assertWorkspaceRoot(input.root, context.paseo);
      return handler(input);
    };

  server.handle(listDirectoryRpc, withWorkspaceRoot(listDirectory));
  server.handle(searchFilesRpc, withWorkspaceRoot(searchFiles));
  server.handle(readTextRpc, withWorkspaceRoot(readTextFile));
  server.handle(writeTextRpc, withWorkspaceRoot(writeTextFile));
  server.handle(readBytesRpc, withWorkspaceRoot(readBinaryFile));
  server.handle(readQuoteImageRpc, withWorkspaceRoot(readQuoteImage));
  server.handle(readDocxRpc, withWorkspaceRoot(readDocxFile));
  server.handle(findDocxRpc, withWorkspaceRoot(findDocxFile));
  server.handle(resolveDocPathRpc, withWorkspaceRoot(resolveDocPath));
  server.handle(renderMathRpc, ({ text }) => renderMathInMarkdown(text));
  server.handle(sanitizeMarkdownRpc, ({ text }) => sanitizeMarkdownImages(text));
  return () => {};
}
