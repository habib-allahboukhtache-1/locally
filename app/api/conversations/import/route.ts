import { NextResponse } from 'next/server';

import { parseConversationImport } from '@/lib/conversations/exportImport';
import { prisma } from '@/lib/prisma';

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    if (body === null) {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    let parsed;
    try {
      parsed = parseConversationImport(body);
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : 'Invalid import payload' },
        { status: 400 }
      );
    }

    const conversation = await prisma.$transaction(async (tx) => {
      const created = await tx.conversation.create({
        data: {
          title: parsed.data.title,
          systemPrompt: parsed.data.systemPrompt,
          temperature: parsed.data.temperature,
          topP: parsed.data.topP,
          maxTokens: parsed.data.maxTokens,
          contextLength: parsed.data.contextLength,
          thinkingEnabled: parsed.data.thinkingEnabled,
          providerId: parsed.data.providerId,
          ...(parsed.data.createdAt ? { createdAt: parsed.data.createdAt } : {}),
        },
      });

      if (parsed.messages.length > 0) {
        await tx.message.createMany({
          data: parsed.messages.map((m) => ({
            conversationId: created.id,
            role: m.role,
            content: m.content,
            createdAt: m.createdAt,
          })),
        });
      }

      return tx.conversation.findUnique({
        where: { id: created.id },
        include: { messages: { orderBy: { createdAt: 'asc' } } },
      });
    });

    return NextResponse.json(conversation, { status: 201 });
  } catch (error) {
    console.error('Error importing conversation:', error);
    return NextResponse.json({ error: 'Failed to import conversation' }, { status: 500 });
  }
}
