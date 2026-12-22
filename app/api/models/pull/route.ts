import { NextResponse } from 'next/server';

import { isValidOllamaModelName } from '@/lib/models/doctor';
import { providerManager } from '@/lib/providers';
import { OllamaAdapter } from '@/lib/providers/OllamaAdapter';

interface PullEvent {
  status: string;
  total?: number;
  completed?: number;
  percent?: number;
  done: boolean;
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const model = body.model;

    if (!isValidOllamaModelName(model)) {
      return NextResponse.json(
        { error: 'A valid Ollama model name is required (e.g. llama3.2:3b)' },
        { status: 400 }
      );
    }

    const provider = providerManager.getProvider('ollama');
    if (!provider || !(provider instanceof OllamaAdapter)) {
      return NextResponse.json({ error: 'Ollama provider is not available' }, { status: 503 });
    }

    let upstream: Response;
    try {
      upstream = await provider.pullModel(model);
    } catch {
      return NextResponse.json(
        { error: 'Could not reach Ollama. Is it running on this machine?' },
        { status: 502 }
      );
    }

    if (!upstream.ok || !upstream.body) {
      const detail = await upstream.text().catch(() => '');
      return NextResponse.json(
        { error: `Ollama refused the pull (${upstream.status})${detail ? `: ${detail.slice(0, 200)}` : ''}` },
        { status: 502 }
      );
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let buffer = '';

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          let enqueued = false;
          for (const line of lines) {
            if (!line.trim()) continue;
            try {
              const parsed = JSON.parse(line) as {
                status?: string;
                total?: number;
                completed?: number;
                error?: string;
              };
              const event: PullEvent = {
                status: parsed.status ?? '',
                total: parsed.total,
                completed: parsed.completed,
                percent:
                  typeof parsed.total === 'number' && parsed.total > 0 && typeof parsed.completed === 'number'
                    ? Math.round((parsed.completed / parsed.total) * 100)
                    : undefined,
                done: parsed.status === 'success',
              };
              controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
              enqueued = true;
            } catch {
              // ignore partial/malformed chunks
            }
          }
          if (enqueued) return;
        }
      },
      async cancel() {
        await reader.cancel().catch(() => {});
      },
    });

    return new NextResponse(stream, {
      headers: {
        'Content-Type': 'application/x-ndjson',
        'Cache-Control': 'no-cache',
      },
    });
  } catch (error) {
    console.error('Error pulling model:', error);
    return NextResponse.json({ error: 'Failed to pull model' }, { status: 500 });
  }
}
