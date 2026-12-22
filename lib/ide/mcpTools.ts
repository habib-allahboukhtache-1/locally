import fs from 'fs';
import path from 'path';

import { resolveWorkspacePath } from './fsGuard';

/**
 * Read-only workspace tools backing the MCP server (`mcp/server.ts`).
 *
 * These mirror the semantics of the agent runner's read tools
 * (`lib/ide/agentRunner.ts`): same directory skips, same caps, same
 * fsGuard jail — but as pure functions returning structured data so
 * both the in-app agent and external MCP clients can share behavior
 * without either depending on the other's transport.
 *
 * Every path goes through resolveWorkspacePath, so symlink escapes
 * and `..` traversal throw WorkspaceEscapeError before any I/O.
 */

const SKIP_DIRS = new Set(['node_modules', '.git', '.next']);
const MAX_ENTRIES = 500;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES = 256 * 1024;
const DEFAULT_LINE_WINDOW = 250;

export interface FileEntry {
  name: string;
  type: 'directory' | 'file';
}

export function listFiles(
  workspaceRoot: string,
  relativePath = '.'
): { path: string; entries: FileEntry[]; truncated: boolean } {
  const resolved = resolveWorkspacePath(workspaceRoot, relativePath);
  const stat = fs.statSync(resolved.resolvedPath);
  if (!stat.isDirectory()) {
    throw new Error(`Path is not a directory: ${relativePath}`);
  }

  const all = fs
    .readdirSync(resolved.resolvedPath, { withFileTypes: true })
    .filter((e) => !SKIP_DIRS.has(e.name))
    .map((e): FileEntry => ({ name: e.name, type: e.isDirectory() ? 'directory' : 'file' }))
    .sort((a, b) =>
      a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1
    );

  return {
    path: resolved.relativePath,
    entries: all.slice(0, MAX_ENTRIES),
    truncated: all.length > MAX_ENTRIES,
  };
}

export function readFile(
  workspaceRoot: string,
  relativePath: string,
  startLine?: number,
  endLine?: number
): {
  path: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  content: string;
} {
  const resolved = resolveWorkspacePath(workspaceRoot, relativePath);
  const stat = fs.statSync(resolved.resolvedPath);
  if (!stat.isFile()) {
    throw new Error(`Path is not a file: ${relativePath}`);
  }
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error(
      `File is too large to read (${stat.size} bytes; limit ${MAX_FILE_BYTES}). Read a smaller file or narrow the line range after splitting it.`
    );
  }

  const buffer = fs.readFileSync(resolved.resolvedPath);
  if (buffer.includes(0)) {
    throw new Error(`Refusing to read binary file: ${relativePath}`);
  }
  const lines = buffer.toString('utf8').split(/\r?\n/);
  const start = Math.max(1, Math.floor(startLine ?? 1));
  const end = Math.min(
    lines.length,
    Math.floor(endLine ?? Math.min(lines.length, start + DEFAULT_LINE_WINDOW - 1))
  );
  const safeEnd = Math.max(start - 1, end);
  const content = lines
    .slice(start - 1, safeEnd)
    .map((l, i) => `${start + i}: ${l}`)
    .join('\n');

  return {
    path: resolved.relativePath,
    startLine: start,
    endLine: safeEnd,
    totalLines: lines.length,
    content,
  };
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

export function searchFiles(
  workspaceRoot: string,
  query: string,
  maxResults = 40,
  relativePath = '.'
): { query: string; hits: SearchHit[] } {
  const needle = query.toLowerCase();
  const cap = Math.min(100, Math.max(1, Math.floor(maxResults) || 40));
  const resolvedRoot = resolveWorkspacePath(workspaceRoot, relativePath);
  const hits: SearchHit[] = [];

  const walk = (dir: string, depth = 0) => {
    if (depth > 6 || hits.length >= cap) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (hits.length >= cap) return;
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        try {
          if (fs.statSync(full).size > MAX_SEARCH_FILE_BYTES) continue;
          const buffer = fs.readFileSync(full);
          if (buffer.includes(0)) continue;
          const lines = buffer.toString('utf8').split(/\r?\n/);
          const relPath = path
            .relative(resolvedRoot.resolvedPath, full)
            .split(path.sep)
            .join('/');
          lines.forEach((line, idx) => {
            if (hits.length < cap && line.toLowerCase().includes(needle)) {
              hits.push({ path: relPath, line: idx + 1, text: line.trim().slice(0, 200) });
            }
          });
        } catch {
          // unreadable file: skip, matching the agent runner's behavior
        }
      }
    }
  };

  walk(resolvedRoot.resolvedPath);
  return { query, hits };
}

export function workspaceSummary(workspaceRoot: string): {
  path: string;
  fileCount: number;
  directoryCount: number;
  topExtensions: { extension: string; count: number }[];
  hasPackageJson: boolean;
  hasTsconfig: boolean;
  hasGit: boolean;
} {
  const resolved = resolveWorkspacePath(workspaceRoot, '.');
  const root = resolved.resolvedPath;
  let fileCount = 0;
  let directoryCount = 0;
  const extensions = new Map<string, number>();

  const walk = (dir: string, depth = 0) => {
    if (depth > 8) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        directoryCount++;
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        fileCount++;
        const ext = path.extname(entry.name).toLowerCase() || '(none)';
        extensions.set(ext, (extensions.get(ext) ?? 0) + 1);
      }
    }
  };

  walk(root);

  return {
    path: resolved.relativePath,
    fileCount,
    directoryCount,
    topExtensions: [...extensions.entries()]
      .map(([extension, count]) => ({ extension, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10),
    hasPackageJson: fs.existsSync(path.join(root, 'package.json')),
    hasTsconfig: fs.existsSync(path.join(root, 'tsconfig.json')),
    hasGit: fs.existsSync(path.join(root, '.git')),
  };
}
