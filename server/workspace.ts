import { promises as fs } from "node:fs";
import path from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";

/**
 * Confirms that `root` is one of the daemon's active workspace directories before a document RPC
 * touches it. The client sends the root it displays, so without this check a modified client could
 * point document reads, images and saves at any directory the daemon user can access.
 */
export async function assertWorkspaceRoot(
  root: string,
  paseo: PluginHandlerContext["paseo"],
): Promise<void> {
  if (!path.isAbsolute(root)) throw new Error("工作区路径必须是绝对路径");
  const resolvedRoot = await fs.realpath(path.resolve(root)).catch(() => {
    throw new Error("工作区目录不存在或不可访问");
  });

  let cursor: string | undefined;
  for (let page = 0; page < 50; page += 1) {
    const result = await paseo.workspaces.list({
      includeBackground: true,
      page: { limit: 200, ...(cursor ? { cursor } : {}) },
    });
    for (const workspace of result.entries) {
      const directory = workspace.workspaceDirectory ?? workspace.projectRootPath;
      if (!directory) continue;
      const resolvedDirectory = await fs.realpath(directory).catch(() => null);
      if (resolvedDirectory === resolvedRoot) return;
    }
    if (!result.pageInfo.hasMore || !result.pageInfo.nextCursor) break;
    cursor = result.pageInfo.nextCursor;
  }
  throw new Error("只能访问当前 daemon 已注册工作区内的文件");
}
