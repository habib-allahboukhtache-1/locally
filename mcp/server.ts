import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';

import {
  listFiles,
  readFile,
  searchFiles,
  workspaceSummary,
} from '../lib/ide/mcpTools';

/**
 * Locally MCP server (stdio).
 *
 * Exposes Locally workspaces to MCP clients (Claude Desktop, Cursor,
 * VS Code, ...) as read-only tools. Stdio transport means the client
 * spawns this process as the same OS user, so no network surface and
 * no session token are involved — the boundary is the fsGuard
 * workspace jail inside every tool, plus read-only tool semantics.
 *
 * IMPORTANT: stdout is the JSON-RPC channel. Never console.log here;
 * diagnostics go to stderr only.
 */

// Deliberately NOT lib/prisma: that singleton enables query logging,
// which writes to stdout and would corrupt the MCP protocol stream.
const prisma = new PrismaClient({ log: [] });

function textResult(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

function errorResult(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

async function resolveWorkspaceRoot(workspaceId?: string): Promise<string> {
  const id = workspaceId ?? process.env.LOCALCHAT_MCP_WORKSPACE_ID;
  if (id) {
    const workspace = await prisma.ideWorkspace.findUnique({ where: { id } });
    if (!workspace) {
      throw new Error(
        `Unknown workspace id "${id}". Call list_workspaces to see available workspaces.`
      );
    }
    return workspace.rootPath;
  }

  const rootFromEnv = process.env.LOCALCHAT_WORKSPACE_ROOT;
  if (rootFromEnv) return rootFromEnv;

  const workspaces = await prisma.ideWorkspace.findMany();
  if (workspaces.length === 1) return workspaces[0].rootPath;
  throw new Error(
    workspaces.length === 0
      ? 'No Locally workspaces are registered yet. Create one in the Locally IDE first.'
      : `${workspaces.length} workspaces are registered. Pass workspaceId (see list_workspaces) or set LOCALCHAT_MCP_WORKSPACE_ID.`
  );
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

const workspaceIdArg = z
  .string()
  .optional()
  .describe('Workspace id from list_workspaces. Optional when only one workspace exists.');

export function createServer(): McpServer {
  const server = new McpServer({ name: 'locally', version: '0.1.0' });

  server.registerTool(
    'list_workspaces',
    {
      description:
        'List Locally IDE workspaces (id, name, rootPath) registered on this machine.',
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const workspaces = await prisma.ideWorkspace.findMany({
          orderBy: { lastOpenedAt: 'desc' },
        });
        return textResult({
          workspaces: workspaces.map((w) => ({
            id: w.id,
            name: w.name,
            rootPath: w.rootPath,
            lastOpenedAt: w.lastOpenedAt.toISOString(),
            createdAt: w.createdAt.toISOString(),
          })),
        });
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'list_files',
    {
      description:
        'List files and directories inside a Locally workspace (node_modules/.git/.next excluded).',
      inputSchema: {
        workspaceId: workspaceIdArg,
        path: z.string().optional().describe('Relative directory path, default "."'),
      },
      annotations: READ_ONLY,
    },
    async ({ workspaceId, path: relPath }) => {
      try {
        const root = await resolveWorkspaceRoot(workspaceId);
        return textResult(listFiles(root, relPath ?? '.'));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'read_file',
    {
      description:
        'Read a text file from a Locally workspace with 1-based line numbers and an optional line range. Binary and oversized files are refused.',
      inputSchema: {
        workspaceId: workspaceIdArg,
        path: z.string().describe('Relative file path inside the workspace'),
        startLine: z.number().int().positive().optional(),
        endLine: z.number().int().positive().optional(),
      },
      annotations: READ_ONLY,
    },
    async ({ workspaceId, path: relPath, startLine, endLine }) => {
      try {
        const root = await resolveWorkspaceRoot(workspaceId);
        return textResult(readFile(root, relPath, startLine, endLine));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'search_files',
    {
      description:
        'Case-insensitive text search across workspace files (skips dependencies and binary files).',
      inputSchema: {
        workspaceId: workspaceIdArg,
        query: z.string().describe('Text to search for'),
        path: z.string().optional().describe('Optional subdirectory to scope the search'),
        maxResults: z.number().int().min(1).max(100).optional(),
      },
      annotations: READ_ONLY,
    },
    async ({ workspaceId, query, path: relPath, maxResults }) => {
      try {
        const root = await resolveWorkspaceRoot(workspaceId);
        return textResult(searchFiles(root, query, maxResults ?? 40, relPath ?? '.'));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.registerTool(
    'workspace_summary',
    {
      description:
        'Summarize a workspace: file/directory counts, top extensions, and project markers (package.json, tsconfig, git).',
      inputSchema: {
        workspaceId: workspaceIdArg,
      },
      annotations: READ_ONLY,
    },
    async ({ workspaceId }) => {
      try {
        const root = await resolveWorkspaceRoot(workspaceId);
        return textResult(workspaceSummary(root));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  return server;
}

async function main() {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[locally-mcp] listening on stdio');
}

main().catch((error) => {
  console.error('[locally-mcp] fatal:', error);
  process.exit(1);
});
