import http from 'http';
import net from 'net';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { spawn, execFileSync } from 'child_process';
import { WebSocketServer } from 'ws';
import pty from 'node-pty';

const SESSION_DIR = path.join(process.cwd(), '.localchat');
const SESSION_FILE = path.join(SESSION_DIR, 'ide-session.json');
const ARTIFACTS_DIR = path.join(SESSION_DIR, 'artifacts');

// The 0o600 mode is ignored on Windows (NTFS ACLs govern there), so
// restrict the token file to the current user explicitly. Best-effort.
function restrictTokenFilePermissions(file) {
  if (process.platform !== 'win32') return;
  const user = process.env.USERNAME;
  if (!user) return;
  try {
    execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${user}:F`], {
      stdio: 'ignore',
    });
  } catch {
    // best-effort hardening only
  }
}

function loadOrCreateSession() {
  try {
    if (fs.existsSync(SESSION_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
      if (parsed.token && parsed.token.length >= 32) {
        return {
          token: parsed.token,
          sidecarPort: Number(parsed.sidecarPort || process.env.LOCALCHAT_IDE_SIDECAR_PORT || 3098),
        };
      }
    }
  } catch {
    // regenerate
  }
  fs.mkdirSync(SESSION_DIR, { recursive: true });
  const session = {
    token: crypto.randomBytes(32).toString('hex'),
    sidecarPort: Number(process.env.LOCALCHAT_IDE_SIDECAR_PORT || 3098),
  };
  fs.writeFileSync(SESSION_FILE, JSON.stringify(session, null, 2), { mode: 0o600 });
  restrictTokenFilePermissions(SESSION_FILE);
  return session;
}

const session = loadOrCreateSession();

function isLocalHost(hostHeader) {
  if (!hostHeader) return false;
  const h = hostHeader.split(':')[0]?.toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]';
}

function isLocalOrigin(originHeader) {
  if (!originHeader) return true;
  try {
    const u = new URL(originHeader);
    const h = u.hostname.toLowerCase();
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      (h === '127.0.0.1' || h === 'localhost' || h === '[::1]')
    );
  } catch {
    return false;
  }
}

function validToken(provided) {
  if (!provided) return false;
  const a = Buffer.from(String(provided), 'utf8');
  const b = Buffer.from(session.token, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Track preview process + error buffers
let previewProc = null;
let builtinStaticServer = null;
let previewState = {
  running: false,
  url: null,
  cwd: null,
  command: null,
  serverLogs: [],
  consoleErrors: [],
};

function killProcessTree(proc) {
  if (!proc || !proc.pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { shell: false });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {}
}

function findFreePort(preferredPort = 4173) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', () => {
      const fallback = net.createServer();
      fallback.once('error', reject);
      fallback.listen(0, '127.0.0.1', () => {
        const port = fallback.address().port;
        fallback.close(() => resolve(port));
      });
    });
    srv.listen(preferredPort, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHttpReady(targetUrl, procRef, timeoutMs = 35000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (procRef && procRef.exitCode !== null) {
      return { ready: false, reason: `Process exited with code ${procRef.exitCode}` };
    }
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1200);
      const r = await fetch(targetUrl, { signal: ctrl.signal });
      clearTimeout(t);
      if (r.status < 500 || r.status === 500) {
        return { ready: true };
      }
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return { ready: false, reason: 'Timed out waiting for dev server to respond' };
}

function pushLog(arr, line, max = 120) {
  arr.push(line);
  if (arr.length > max) arr.shift();
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) reject(new Error('Payload too large'));
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (!isLocalHost(req.headers.host) || !isLocalOrigin(req.headers.origin)) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Forbidden host or origin' }));
    return;
  }

  // CORS for localhost Next.js UI
  if (req.headers.origin) {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
    res.setHeader('Access-Control-Allow-Headers', 'content-type, x-ide-token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (!validToken(req.headers['x-ide-token'])) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unauthorized' }));
    return;
  }

  const url = new URL(req.url || '/', `http://127.0.0.1:${session.sidecarPort}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, port: session.sidecarPort }));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/exec') {
    try {
      const { command, cwd, timeoutMs = 60000 } = await readJsonBody(req);
      if (!command || !cwd) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'command and cwd are required' }));
        return;
      }

      const realCwd = fs.realpathSync(cwd);
      const child = spawn(command, {
        cwd: realCwd,
        shell: true,
        env: process.env,
      });

      let stdout = '';
      let stderr = '';
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
      }, Math.min(Number(timeoutMs) || 60000, 120000));

      child.stdout?.on('data', (d) => {
        stdout += d.toString();
        if (stdout.length > 64000) stdout = stdout.slice(-64000);
      });
      child.stderr?.on('data', (d) => {
        stderr += d.toString();
        if (stderr.length > 64000) stderr = stderr.slice(-64000);
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ exitCode: code ?? (timedOut ? 124 : 1), stdout, stderr, timedOut }));
      });
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Exec failed' }));
    }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/preview/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(previewState));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/preview/start') {
    try {
      const { command, cwd, previewUrl, preferredPort } = await readJsonBody(req);
      if (!command || !cwd) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'command and cwd are required' }));
        return;
      }

      if (previewProc) {
        killProcessTree(previewProc);
        previewProc = null;
      }
      if (builtinStaticServer) {
        try {
          builtinStaticServer.close();
        } catch {}
        builtinStaticServer = null;
      }

      const realCwd = fs.realpathSync(cwd);
      let port = Number(preferredPort || 0);
      if (!port && previewUrl) {
        try {
          port = Number(new URL(previewUrl).port || 0);
        } catch {}
      }
      const freePort = await findFreePort(port || 4173);
      const resolvedUrl = `http://127.0.0.1:${freePort}`;
      const resolvedCmd = String(command).replace(/\{PORT\}/g, String(freePort));

      previewState = {
        running: true,
        url: resolvedUrl,
        cwd: realCwd,
        command: resolvedCmd,
        serverLogs: [],
        consoleErrors: [],
      };

      if (resolvedCmd.trim() === 'builtin:static') {
        const MIME = {
          '.html': 'text/html; charset=utf-8',
          '.js': 'application/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.json': 'application/json; charset=utf-8',
          '.png': 'image/png',
          '.svg': 'image/svg+xml',
        };
        builtinStaticServer = http.createServer((q, s) => {
          const reqPath = (q.url || '/').split('?')[0];
          const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
          const target = path.resolve(realCwd, rel);
          if (!target.startsWith(realCwd) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
            s.writeHead(404);
            s.end('Not found');
            return;
          }
          const ext = path.extname(target).toLowerCase();
          s.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
          s.end(fs.readFileSync(target));
        });
        await new Promise((resolve) => builtinStaticServer.listen(freePort, '127.0.0.1', resolve));
        pushLog(previewState.serverLogs, `[builtin:static] serving ${realCwd} on ${resolvedUrl}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(previewState));
        return;
      }

      previewProc = spawn(resolvedCmd, {
        cwd: realCwd,
        shell: true,
        env: { ...process.env, PORT: String(freePort) },
      });
      previewProc.stdout?.on('data', (d) => pushLog(previewState.serverLogs, d.toString()));
      previewProc.stderr?.on('data', (d) => pushLog(previewState.serverLogs, `[stderr] ${d.toString()}`));
      previewProc.on('close', (code) => {
        previewState.running = false;
        pushLog(previewState.serverLogs, `[process exited with code ${code}]`);
      });

      const readiness = await waitForHttpReady(resolvedUrl, previewProc, 35000);
      if (!readiness.ready) {
        previewState.running = false;
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: readiness.reason,
            serverLogs: previewState.serverLogs,
          })
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(previewState));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Failed to start preview' }));
    }
    return;
  }

  if (req.method === 'POST' && url.pathname === '/preview/stop') {
    if (previewProc) {
      killProcessTree(previewProc);
      previewProc = null;
    }
    if (builtinStaticServer) {
      try {
        builtinStaticServer.close();
      } catch {}
      builtinStaticServer = null;
    }
    previewState.running = false;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(previewState));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/preview/check') {
    try {
      const { targetUrl, actions = [] } = await readJsonBody(req);
      const checkUrl = targetUrl || previewState.url;
      if (!checkUrl) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'No targetUrl or active preview URL' }));
        return;
      }

      // Only allow checking localhost / 127.0.0.1 URLs
      const parsedTarget = new URL(checkUrl);
      if (parsedTarget.hostname !== '127.0.0.1' && parsedTarget.hostname !== 'localhost') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Playwright preview check is restricted to localhost' }));
        return;
      }

      const { chromium } = await import('playwright');
      const browser = await chromium.launch({ headless: true });
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });

      const consoleErrors = [];
      const pageErrors = [];
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      page.on('pageerror', (err) => {
        pageErrors.push(err.message);
      });

      await page.goto(checkUrl, { waitUntil: 'networkidle', timeout: 15000 }).catch(async () => {
        await page.goto(checkUrl, { waitUntil: 'load', timeout: 15000 });
      });

      for (const act of actions) {
        if (act.type === 'fill' && act.selector) {
          await page.fill(act.selector, String(act.value ?? ''));
        } else if (act.type === 'click' && act.selector) {
          await page.click(act.selector);
        } else if (act.type === 'wait' && act.ms) {
          await page.waitForTimeout(Math.min(Number(act.ms), 5000));
        }
      }

      const title = await page.title();
      const bodyText = await page.evaluate(() => (document.body?.innerText || '').slice(0, 4000));

      fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
      const fileName = `preview-${Date.now()}.png`;
      const screenshotPath = path.join(ARTIFACTS_DIR, fileName);
      await page.screenshot({ path: screenshotPath, fullPage: true });

      await browser.close();

      previewState.consoleErrors = [...consoleErrors, ...pageErrors];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          url: checkUrl,
          title,
          bodyText,
          consoleErrors,
          pageErrors,
          screenshotFile: fileName,
        })
      );
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Playwright check failed' }));
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url || '/', `http://127.0.0.1:${session.sidecarPort}`);
  if (
    !isLocalHost(request.headers.host) ||
    !isLocalOrigin(request.headers.origin) ||
    !validToken(url.searchParams.get('token')) ||
    url.pathname !== '/pty'
  ) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit('connection', ws, request, url);
  });
});

wss.on('connection', (ws, _request, url) => {
  const workspaceRoot = url.searchParams.get('workspaceRoot') || process.cwd();
  let safeCwd = process.cwd();
  try {
    const real = fs.realpathSync(workspaceRoot);
    if (fs.statSync(real).isDirectory()) safeCwd = real;
  } catch {
    safeCwd = process.cwd();
  }

  const shell = process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || 'bash';
  const term = pty.spawn(shell, [], {
    name: 'xterm-256color',
    cols: 100,
    rows: 24,
    cwd: safeCwd,
    env: process.env,
  });

  term.onData((data) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'output', data }));
    }
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'input' && typeof msg.data === 'string') {
        term.write(msg.data);
      } else if (msg.type === 'resize' && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
        term.resize(Math.max(10, msg.cols), Math.max(4, msg.rows));
      }
    } catch {
      // ignore malformed ws message
    }
  });

  ws.on('close', () => {
    try {
      term.kill();
    } catch {}
  });
});

server.listen(session.sidecarPort, '127.0.0.1', () => {
  console.log(`[LocalChat IDE Sidecar] listening on http://127.0.0.1:${session.sidecarPort}`);
});
