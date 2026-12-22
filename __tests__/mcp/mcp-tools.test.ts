import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { WorkspaceEscapeError } from '@/lib/ide/fsGuard';
import {
  listFiles,
  readFile,
  searchFiles,
  workspaceSummary,
} from '@/lib/ide/mcpTools';

describe('MCP workspace tools', () => {
  let workspaceDir: string;
  let outsideDir: string;

  beforeEach(() => {
    workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-mcp-ws-'));
    outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-mcp-out-'));

    fs.mkdirSync(path.join(workspaceDir, 'src'));
    fs.mkdirSync(path.join(workspaceDir, 'node_modules'));
    fs.writeFileSync(
      path.join(workspaceDir, 'src', 'a.ts'),
      'hello world\nsecond LINE\nthird line\n'
    );
    fs.writeFileSync(path.join(workspaceDir, 'src', 'b.txt'), 'nothing here\n');
    fs.writeFileSync(path.join(workspaceDir, 'package.json'), '{"name":"demo"}\n');
    fs.writeFileSync(path.join(workspaceDir, 'node_modules', 'skip.ts'), 'hello needle\n');
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'hello secret\n');
  });

  afterEach(() => {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });

  describe('listFiles', () => {
    it('lists directories first and skips node_modules/.git/.next', () => {
      const result = listFiles(workspaceDir);
      expect(result.entries.map((e) => e.name)).toEqual(['src', 'package.json']);
      expect(result.entries[0].type).toBe('directory');
    });

    it('lists a subdirectory', () => {
      const result = listFiles(workspaceDir, 'src');
      expect(result.path).toBe('src');
      expect(result.entries.map((e) => e.name)).toEqual(['a.ts', 'b.txt']);
    });

    it('rejects escaping outside the workspace', () => {
      expect(() => listFiles(workspaceDir, '../')).toThrow(WorkspaceEscapeError);
    });

    it('rejects a file path', () => {
      expect(() => listFiles(workspaceDir, 'package.json')).toThrow(/not a directory/);
    });
  });

  describe('readFile', () => {
    it('reads with 1-based line numbers and honors the range', () => {
      const result = readFile(workspaceDir, 'src/a.ts', 2, 3);
      expect(result.totalLines).toBeGreaterThanOrEqual(3);
      expect(result.content).toBe('2: second LINE\n3: third line');
    });

    it('defaults to a bounded window', () => {
      const result = readFile(workspaceDir, 'src/a.ts');
      expect(result.content).toContain('1: hello world');
    });

    it('refuses binary files', () => {
      fs.writeFileSync(path.join(workspaceDir, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
      expect(() => readFile(workspaceDir, 'bin.dat')).toThrow(/binary/);
    });

    it('rejects escaping outside the workspace', () => {
      const rel = path.relative(workspaceDir, path.join(outsideDir, 'secret.txt'));
      expect(() => readFile(workspaceDir, rel)).toThrow(WorkspaceEscapeError);
    });
  });

  describe('searchFiles', () => {
    it('finds case-insensitive hits with line numbers', () => {
      const { hits } = searchFiles(workspaceDir, 'HELLO');
      expect(hits).toEqual([{ path: 'src/a.ts', line: 1, text: 'hello world' }]);
    });

    it('excludes node_modules content', () => {
      const { hits } = searchFiles(workspaceDir, 'needle');
      expect(hits).toEqual([]);
    });

    it('respects the result cap', () => {
      for (let i = 0; i < 5; i++) {
        fs.writeFileSync(path.join(workspaceDir, 'src', `cap${i}.ts`), 'cap-target\n');
      }
      const { hits } = searchFiles(workspaceDir, 'cap-target', 3);
      expect(hits).toHaveLength(3);
    });
  });

  describe('workspaceSummary', () => {
    it('counts files and detects project markers without walking .git', () => {
      fs.mkdirSync(path.join(workspaceDir, '.git'));
      fs.writeFileSync(path.join(workspaceDir, '.git', 'config'), 'x');

      const summary = workspaceSummary(workspaceDir);
      expect(summary.hasPackageJson).toBe(true);
      expect(summary.hasTsconfig).toBe(false);
      expect(summary.hasGit).toBe(true);
      // a.ts, b.txt, package.json — node_modules and .git are not counted
      expect(summary.fileCount).toBe(3);
      expect(summary.topExtensions).toHaveLength(3);
      expect(summary.topExtensions).toContainEqual({ extension: '.ts', count: 1 });
    });
  });
});
