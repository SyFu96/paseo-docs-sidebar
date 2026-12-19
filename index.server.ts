import type { PluginServerContext } from "@getpaseo/plugin/server";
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
  server.handle(listDirectoryRpc, listDirectory);
  server.handle(searchFilesRpc, searchFiles);
  server.handle(readTextRpc, readTextFile);
  server.handle(writeTextRpc, writeTextFile);
  server.handle(readBytesRpc, readBinaryFile);
  server.handle(readQuoteImageRpc, readQuoteImage);
  server.handle(readDocxRpc, readDocxFile);
  server.handle(findDocxRpc, findDocxFile);
  server.handle(resolveDocPathRpc, resolveDocPath);
  server.handle(renderMathRpc, ({ text }) => renderMathInMarkdown(text));
  server.handle(sanitizeMarkdownRpc, ({ text }) => sanitizeMarkdownImages(text));
  return () => {};
}
