import { NextResponse } from 'next/server';

import {
  exportFilename,
  renderConversationMarkdown,
  serializeConversationExport,
} from '@/lib/conversations/exportImport';
import { prisma } from '@/lib/prisma';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const url = new URL(request.url);
    const formatParam = url.searchParams.get('format');
    const format = formatParam === 'markdown' ? 'markdown' : 'json';

    const conversation = await prisma.conversation.findUnique({
      where: { id },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });

    if (!conversation) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }

    const payload = serializeConversationExport(conversation, conversation.messages);
    const filename = exportFilename(conversation.title, format);

    if (format === 'markdown') {
      return new NextResponse(renderConversationMarkdown(payload), {
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
        },
      });
    }

    return NextResponse.json(payload, {
      headers: {
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error('Error exporting conversation:', error);
    return NextResponse.json({ error: 'Failed to export conversation' }, { status: 500 });
  }
}
