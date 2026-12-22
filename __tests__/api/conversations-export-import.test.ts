import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { GET as exportGET } from '@/app/api/conversations/[id]/export/route';
import { POST as importPOST } from '@/app/api/conversations/import/route';
import { prisma } from '@/lib/prisma';

describe('Conversation export/import', () => {
  let conversationId: string;
  const createdIds: string[] = [];

  beforeEach(async () => {
    const conv = await prisma.conversation.create({
      data: {
        title: 'Export Test Chat',
        temperature: 0.5,
        maxTokens: 1000,
        contextLength: 4096,
        thinkingEnabled: false,
      },
    });
    conversationId = conv.id;
    createdIds.push(conv.id);

    await prisma.message.createMany({
      data: [
        {
          conversationId: conv.id,
          role: 'user',
          content: 'first question',
          createdAt: new Date('2026-01-01T10:00:00Z'),
        },
        {
          conversationId: conv.id,
          role: 'assistant',
          content: 'first answer',
          createdAt: new Date('2026-01-01T10:01:00Z'),
        },
      ],
    });
  });

  afterEach(async () => {
    for (const id of createdIds.splice(0)) {
      await prisma.conversation.delete({ where: { id } }).catch(() => {});
    }
  });

  it('exports JSON with conversation config and ordered messages', async () => {
    const request = new Request(
      `http://localhost:3000/api/conversations/${conversationId}/export?format=json`
    );
    const response = await exportGET(request, { params: Promise.resolve({ id: conversationId }) });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('export-test-chat.json');

    const data = await response.json();
    expect(data.format).toBe('locally-conversation-export');
    expect(data.version).toBe(1);
    expect(data.conversation.title).toBe('Export Test Chat');
    expect(data.conversation.temperature).toBe(0.5);
    expect(data.conversation.thinkingEnabled).toBe(false);
    expect(data.messages.map((m: { role: string; content: string }) => [m.role, m.content])).toEqual([
      ['user', 'first question'],
      ['assistant', 'first answer'],
    ]);
  });

  it('exports readable Markdown with role sections', async () => {
    const request = new Request(
      `http://localhost:3000/api/conversations/${conversationId}/export?format=markdown`
    );
    const response = await exportGET(request, { params: Promise.resolve({ id: conversationId }) });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/markdown');
    expect(response.headers.get('content-disposition')).toContain('.md');

    const text = await response.text();
    expect(text).toContain('# Export Test Chat');
    expect(text).toContain('## User');
    expect(text).toContain('first question');
    expect(text).toContain('## Assistant');
    expect(text).toContain('first answer');
  });

  it('returns 404 for an unknown conversation', async () => {
    const request = new Request('http://localhost:3000/api/conversations/nope/export');
    const response = await exportGET(request, { params: Promise.resolve({ id: 'nope' }) });
    expect(response.status).toBe(404);
  });

  it('round-trips: import creates a fresh conversation with identical messages', async () => {
    const exportResponse = await exportGET(
      new Request(`http://localhost:3000/api/conversations/${conversationId}/export`),
      { params: Promise.resolve({ id: conversationId }) }
    );
    const payload = await exportResponse.json();

    const importResponse = await importPOST(
      new Request('http://localhost:3000/api/conversations/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
    );

    expect(importResponse.status).toBe(201);
    const created = await importResponse.json();
    createdIds.push(created.id);

    expect(created.id).not.toBe(conversationId);
    expect(created.title).toBe('Export Test Chat');
    expect(created.temperature).toBe(0.5);
    expect(created.thinkingEnabled).toBe(false);
    expect(created.messages.map((m: { role: string; content: string }) => [m.role, m.content])).toEqual([
      ['user', 'first question'],
      ['assistant', 'first answer'],
    ]);
  });

  it('rejects imports with an invalid role', async () => {
    const response = await importPOST(
      new Request('http://localhost:3000/api/conversations/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversation: { title: 'Bad' },
          messages: [{ role: 'superuser', content: 'hi' }],
        }),
      })
    );
    expect(response.status).toBe(400);
    const data = await response.json();
    expect(data.error).toContain('invalid role');
  });

  it('rejects imports without a messages array', async () => {
    const response = await importPOST(
      new Request('http://localhost:3000/api/conversations/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversation: { title: 'Empty' } }),
      })
    );
    expect(response.status).toBe(400);
  });

  it('rejects imports where maxTokens exceeds contextLength', async () => {
    const response = await importPOST(
      new Request('http://localhost:3000/api/conversations/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversation: { title: 'Bad config', maxTokens: 9000, contextLength: 4096 },
          messages: [{ role: 'user', content: 'hi' }],
        }),
      })
    );
    expect(response.status).toBe(400);
  });

  it('rejects malformed JSON bodies', async () => {
    const response = await importPOST(
      new Request('http://localhost:3000/api/conversations/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'not json',
      })
    );
    expect(response.status).toBe(400);
  });
});
