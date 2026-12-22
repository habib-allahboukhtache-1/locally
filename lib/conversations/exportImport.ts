/**
 * Conversation export/import payload logic (format v1).
 *
 * Export shape:
 * {
 *   format: "locally-conversation-export",
 *   version: 1,
 *   exportedAt: string (ISO),
 *   conversation: { title, systemPrompt, temperature, topP, maxTokens,
 *                   contextLength, thinkingEnabled, providerId, createdAt, updatedAt },
 *   messages: [{ role, content, createdAt }]
 * }
 *
 * Import accepts that shape (and, tolerantly, a flat
 * { title, messages, ...config } object). Imported conversations
 * always receive fresh IDs; originals are never modified.
 */

export const EXPORT_FORMAT = 'locally-conversation-export';
export const EXPORT_VERSION = 1;

const ALLOWED_ROLES = new Set(['user', 'assistant', 'system', 'info']);
const MAX_MESSAGES = 5000;
const MAX_CONTENT_CHARS = 200_000;
const MAX_TOTAL_CHARS = 10_000_000;
const MAX_TITLE_CHARS = 200;
const MAX_SYSTEM_PROMPT_CHARS = 10_000;

export interface ExportMessage {
  role: string;
  content: string;
  createdAt: string;
}

export interface ConversationExportPayload {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_VERSION;
  exportedAt: string;
  conversation: {
    title: string;
    systemPrompt: string | null;
    temperature: number;
    topP: number;
    maxTokens: number;
    contextLength: number;
    thinkingEnabled: boolean;
    providerId: string;
    createdAt: string;
    updatedAt: string;
  };
  messages: ExportMessage[];
}

interface ConversationLike {
  title: string;
  systemPrompt: string | null;
  temperature: number;
  topP: number;
  maxTokens: number;
  contextLength: number;
  thinkingEnabled: boolean;
  providerId: string;
  createdAt: Date;
  updatedAt: Date;
}

interface MessageLike {
  role: string;
  content: string;
  createdAt: Date;
}

export function serializeConversationExport(
  conversation: ConversationLike,
  messages: MessageLike[]
): ConversationExportPayload {
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    conversation: {
      title: conversation.title,
      systemPrompt: conversation.systemPrompt,
      temperature: conversation.temperature,
      topP: conversation.topP,
      maxTokens: conversation.maxTokens,
      contextLength: conversation.contextLength,
      thinkingEnabled: conversation.thinkingEnabled,
      providerId: conversation.providerId,
      createdAt: conversation.createdAt.toISOString(),
      updatedAt: conversation.updatedAt.toISOString(),
    },
    messages: messages.map((m) => ({
      role: m.role,
      content: m.content,
      createdAt: m.createdAt.toISOString(),
    })),
  };
}

const ROLE_LABELS: Record<string, string> = {
  user: 'User',
  assistant: 'Assistant',
  system: 'System',
  info: 'Info',
};

export function renderConversationMarkdown(payload: ConversationExportPayload): string {
  const { conversation, messages } = payload;
  const lines: string[] = [
    `# ${conversation.title}`,
    '',
    `Exported from Locally on ${payload.exportedAt} · Provider: ${conversation.providerId} · Messages: ${messages.length}`,
    '',
  ];

  if (conversation.systemPrompt) {
    lines.push('## System Prompt', '', conversation.systemPrompt, '');
  }

  for (const message of messages) {
    lines.push(`## ${ROLE_LABELS[message.role] ?? message.role}`, '', message.content, '');
  }

  return lines.join('\n');
}

export function exportFilename(title: string, format: 'json' | 'markdown'): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'conversation';
  return `${slug}.${format === 'json' ? 'json' : 'md'}`;
}

export interface ParsedImport {
  data: {
    title: string;
    systemPrompt: string | null;
    temperature: number;
    topP: number;
    maxTokens: number;
    contextLength: number;
    thinkingEnabled: boolean;
    providerId: string;
    createdAt?: Date;
  };
  messages: { role: string; content: string; createdAt: Date }[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseOptionalDate(value: unknown): Date | undefined {
  if (typeof value !== 'string') return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/**
 * Validate an import request body. Throws Error with a user-facing
 * message on any problem; routes map that to HTTP 400.
 */
export function parseConversationImport(body: unknown): ParsedImport {
  if (!isRecord(body)) {
    throw new Error('Import payload must be a JSON object');
  }

  if (body.version !== undefined && body.version !== EXPORT_VERSION) {
    throw new Error(`Unsupported export version: ${String(body.version)} (expected ${EXPORT_VERSION})`);
  }

  const rawConversation = isRecord(body.conversation) ? body.conversation : body;

  const rawMessages = body.messages;
  if (!Array.isArray(rawMessages)) {
    throw new Error('Import payload must include a "messages" array');
  }
  if (rawMessages.length > MAX_MESSAGES) {
    throw new Error(`Too many messages: ${rawMessages.length} (limit ${MAX_MESSAGES})`);
  }

  const baseTime = Date.now();
  let totalChars = 0;
  const messages = rawMessages.map((raw, index) => {
    if (!isRecord(raw)) {
      throw new Error(`Message at index ${index} must be an object`);
    }
    const role = raw.role;
    if (typeof role !== 'string' || !ALLOWED_ROLES.has(role)) {
      throw new Error(
        `Message at index ${index} has invalid role "${String(role)}" (allowed: user, assistant, system, info)`
      );
    }
    const content = raw.content;
    if (typeof content !== 'string') {
      throw new Error(`Message at index ${index} must have string content`);
    }
    if (content.length > MAX_CONTENT_CHARS) {
      throw new Error(
        `Message at index ${index} is too large (${content.length} chars; limit ${MAX_CONTENT_CHARS})`
      );
    }
    totalChars += content.length;
    if (totalChars > MAX_TOTAL_CHARS) {
      throw new Error(`Import payload is too large (limit ${MAX_TOTAL_CHARS} total characters)`);
    }
    return {
      role,
      content,
      // Preserve timestamps for ordering; synthesize sequential ones when absent.
      createdAt: parseOptionalDate(raw.createdAt) ?? new Date(baseTime + index),
    };
  });

  const rawTitle = rawConversation.title;
  const title =
    typeof rawTitle === 'string' && rawTitle.trim()
      ? rawTitle.trim().slice(0, MAX_TITLE_CHARS)
      : 'Imported Chat';

  let systemPrompt: string | null = null;
  if (typeof rawConversation.systemPrompt === 'string' && rawConversation.systemPrompt !== '') {
    if (rawConversation.systemPrompt.length > MAX_SYSTEM_PROMPT_CHARS) {
      throw new Error(`System prompt is too large (limit ${MAX_SYSTEM_PROMPT_CHARS} chars)`);
    }
    systemPrompt = rawConversation.systemPrompt;
  }

  const clamp01 = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value)
      ? Math.max(0, Math.min(1, value))
      : fallback;
  const positiveInt = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0
      ? Math.max(1, Math.floor(value))
      : fallback;

  const maxTokens = positiveInt(rawConversation.maxTokens, 2048);
  const contextLength = positiveInt(rawConversation.contextLength, 8192);
  if (maxTokens > contextLength) {
    throw new Error('maxTokens cannot exceed contextLength');
  }

  return {
    data: {
      title,
      systemPrompt,
      temperature: clamp01(rawConversation.temperature, 0.7),
      topP: clamp01(rawConversation.topP, 0.9),
      maxTokens,
      contextLength,
      thinkingEnabled:
        typeof rawConversation.thinkingEnabled === 'boolean'
          ? rawConversation.thinkingEnabled
          : true,
      providerId:
        typeof rawConversation.providerId === 'string' && rawConversation.providerId
          ? rawConversation.providerId.slice(0, 100)
          : 'ollama',
      createdAt: parseOptionalDate(rawConversation.createdAt),
    },
    messages,
  };
}
