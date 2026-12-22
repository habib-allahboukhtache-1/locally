import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFileSync } from 'child_process';

export interface IdeSessionInfo {
  token: string;
  sidecarPort: number;
}

const SESSION_DIR = path.join(process.cwd(), '.localchat');
const SESSION_FILE = path.join(SESSION_DIR, 'ide-session.json');
const DEFAULT_SIDECAR_PORT = Number(process.env.LOCALCHAT_IDE_SIDECAR_PORT || 3098);

declare global {
  var __localchatIdeSession: IdeSessionInfo | undefined;
}

// The 0o600 mode is ignored on Windows (NTFS ACLs govern there), so
// restrict the token file to the current user explicitly. Best-effort:
// any failure leaves the default ACLs in place rather than breaking startup.
function restrictTokenFilePermissions(file: string) {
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

export function getIdeSession(): IdeSessionInfo {
  if (globalThis.__localchatIdeSession) {
    return globalThis.__localchatIdeSession;
  }

  try {
    if (fs.existsSync(SESSION_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')) as Partial<IdeSessionInfo>;
      if (parsed.token && typeof parsed.token === 'string' && parsed.token.length >= 32) {
        const session: IdeSessionInfo = {
          token: parsed.token,
          sidecarPort: typeof parsed.sidecarPort === 'number' ? parsed.sidecarPort : DEFAULT_SIDECAR_PORT,
        };
        globalThis.__localchatIdeSession = session;
        return session;
      }
    }
  } catch {
    // Regenerate if unreadable
  }

  fs.mkdirSync(SESSION_DIR, { recursive: true });
  const session: IdeSessionInfo = {
    token: crypto.randomBytes(32).toString('hex'),
    sidecarPort: DEFAULT_SIDECAR_PORT,
  };
  fs.writeFileSync(SESSION_FILE, JSON.stringify(session, null, 2), { mode: 0o600 });
  restrictTokenFilePermissions(SESSION_FILE);
  globalThis.__localchatIdeSession = session;
  return session;
}

function isLocalHostname(hostHeader: string | null): boolean {
  if (!hostHeader) return false;
  const hostname = hostHeader.split(':')[0]?.toLowerCase();
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
}

function isLocalOrigin(originHeader: string | null): boolean {
  if (!originHeader) return true; // Non-browser / same-origin server calls may omit Origin
  try {
    const url = new URL(originHeader);
    const hostname = url.hostname.toLowerCase();
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]')
    );
  } catch {
    return false;
  }
}

export function validateTokenValue(provided: string | null): boolean {
  if (!provided) return false;
  const expected = getIdeSession().token;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function validateLocalRequest(
  request: Request,
  options: { requireToken?: boolean } = {}
): { ok: true } | { ok: false; status: number; error: string } {
  const { requireToken = true } = options;

  const hostHeader = request.headers.get('host');
  if (!isLocalHostname(hostHeader)) {
    return { ok: false, status: 403, error: 'Forbidden host' };
  }

  const originHeader = request.headers.get('origin');
  if (!isLocalOrigin(originHeader)) {
    return { ok: false, status: 403, error: 'Forbidden origin' };
  }

  if (requireToken) {
    const token = request.headers.get('x-ide-token');
    if (!validateTokenValue(token)) {
      return { ok: false, status: 401, error: 'Invalid or missing IDE session token' };
    }
  }

  return { ok: true };
}
