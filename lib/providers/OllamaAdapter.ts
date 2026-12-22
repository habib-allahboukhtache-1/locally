import {
  ModelProvider,
  ModelInfo,
  ChatRequest,
  AgentTurnRequest,
  AgentTurnResult,
  ToolCall,
} from './types';
import { ProviderError, ErrorCodes } from './errors';

export class OllamaAdapter implements ModelProvider {
  id = 'ollama';
  name = 'Ollama';
  baseUrl: string;

  constructor(baseUrl: string = 'http://localhost:11434') {
    this.baseUrl = baseUrl;
  }

  async detect(): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 800);
      const res = await fetch(`${this.baseUrl}/api/tags`, { signal: controller.signal });
      clearTimeout(timeoutId);
      return res.ok;
    } catch {
      return false;
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1000);
      const res = await fetch(`${this.baseUrl}/api/tags`, { signal: controller.signal });
      clearTimeout(timeoutId);
      
      if (!res.ok) {
        throw new ProviderError('Failed to fetch models from Ollama', ErrorCodes.INVALID_RESPONSE, this.id, res.status);
      }
      
      const data = (await res.json()) as {
        models?: Array<{
          name?: string;
          size?: number;
          details?: {
            parameter_size?: string;
            quantization_level?: string;
            family?: string;
          };
        }>;
      };
      return (data.models || []).map((m) => {
        const name = String(m.name || '');
        const lowerName = name.toLowerCase();
        const family = m.details?.family ? String(m.details.family) : undefined;
        const supportsThinking =
          lowerName.includes('deepseek-r1') ||
          lowerName.includes('qwq') ||
          lowerName.includes('qwen3') ||
          lowerName.includes('thinking')
            ? true
            : undefined;

        return {
          id: name,
          name,
          providerId: this.id,
          sizeBytes: typeof m.size === 'number' ? m.size : undefined,
          parameterSize: m.details?.parameter_size || undefined,
          quantization: m.details?.quantization_level || undefined,
          family,
          supportsThinking,
        };
      });
    } catch (err: unknown) {
      if (err instanceof ProviderError) throw err;
      const msg = err instanceof Error ? err.message : 'Connection refused';
      throw new ProviderError(msg, ErrorCodes.CONNECTION_REFUSED, this.id);
    }
  }

  async verifyModel(modelName: string): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1000);
      const response = await fetch(`${this.baseUrl}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: modelName }),
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      return response.ok;
    } catch {
      return false;
    }
  }

  async pullModel(modelName: string): Promise<Response> {
    try {
      return await fetch(`${this.baseUrl}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: modelName, stream: true }),
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Connection failed';
      throw new ProviderError(`Failed to connect to Ollama: ${msg}`, ErrorCodes.CONNECTION_REFUSED, this.id);
    }
  }

  async chat(request: ChatRequest): Promise<ReadableStream> {
    const optionsPayload: Record<string, unknown> = {};
    const payload: {
      model: string;
      stream: boolean;
      options: Record<string, unknown>;
      messages?: Array<{ role: string; content: string }>;
      think?: boolean;
    } = {
      model: request.model,
      stream: true,
      options: optionsPayload,
    };

    // Filter out info messages before sending to model
    const finalMessages = request.messages.filter(m => m.role !== 'info');
    
    // Check if we need to set system prompt
    const systemPromptMsg = finalMessages.find(m => m.role === 'system');
    if (systemPromptMsg) {
      // Ensure only one system prompt at the beginning
      payload.messages = [
        systemPromptMsg,
        ...finalMessages.filter(m => m.role !== 'system')
      ];
    } else {
      payload.messages = finalMessages;
    }

    if (request.options) {
      if (request.options.temperature !== undefined) payload.options.temperature = request.options.temperature;
      if (request.options.topP !== undefined) payload.options.top_p = request.options.topP;
      if (request.options.maxTokens !== undefined) payload.options.num_predict = request.options.maxTokens;
      if (request.options.contextLength !== undefined) payload.options.num_ctx = request.options.contextLength;
      if (request.options.think !== undefined) payload.think = request.options.think;
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: request.signal
      });
    } catch (err: unknown) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new ProviderError('Request timed out', ErrorCodes.TIMEOUT, this.id);
      }
      const msg = err instanceof Error ? err.message : 'Connection failed';
      throw new ProviderError(`Failed to connect to Ollama: ${msg}`, ErrorCodes.CONNECTION_REFUSED, this.id);
    }

    if (!response.ok) {
      const errorText = await response.text();
      throw new ProviderError(`Ollama API error: ${response.statusText} - ${errorText}`, ErrorCodes.INVALID_RESPONSE, this.id, response.status);
    }

    if (!response.body) {
      throw new ProviderError('Ollama API returned an empty body', ErrorCodes.INVALID_RESPONSE, this.id);
    }

    // Set up a TransformStream to yield standard string chunks
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    
    return new ReadableStream({
      async start(controller) {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            
            const chunk = decoder.decode(value, { stream: true });
            const lines = chunk.split('\n').filter((line) => line.trim() !== '');
            for (const line of lines) {
              try {
                const parsed = JSON.parse(line);
                if (parsed.message?.content) {
                  controller.enqueue(parsed.message.content);
                }
                if (parsed.done && request.onTelemetry) {
                  request.onTelemetry({
                    evalCount: typeof parsed.eval_count === 'number' ? parsed.eval_count : undefined,
                    evalDurationNs: typeof parsed.eval_duration === 'number' ? parsed.eval_duration : undefined,
                    promptEvalCount: typeof parsed.prompt_eval_count === 'number' ? parsed.prompt_eval_count : undefined,
                  });
                }
              } catch {
                // Ignore parse errors on partial chunks
              }
            }
          }
        } catch (err) {
          controller.error(err);
        } finally {
          controller.close();
          reader.releaseLock();
        }
      }
    });
  }

  async supportsTools(modelName: string): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1500);
      const response = await fetch(`${this.baseUrl}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: modelName }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (!response.ok) return false;
      const data = await response.json();
      if (Array.isArray(data.capabilities)) {
        return data.capabilities.includes('tools');
      }
      if (typeof data.template === 'string') {
        return data.template.includes('.Tools') || data.template.includes('tool_call');
      }
      return false;
    } catch {
      return false;
    }
  }

  async chatTurn(request: AgentTurnRequest): Promise<AgentTurnResult> {
    const formattedMessages = request.messages.map((m) => {
      if (m.role === 'assistant' && m.toolCalls?.length) {
        return {
          role: 'assistant',
          content: m.content || '',
          tool_calls: m.toolCalls.map((tc) => ({
            function: {
              name: tc.name,
              arguments: tc.arguments,
            },
          })),
        };
      }
      if (m.role === 'tool') {
        return {
          role: 'tool',
          content: m.content,
          tool_name: m.toolName,
        };
      }
      return { role: m.role, content: m.content };
    });

    const payload: Record<string, unknown> = {
      model: request.model,
      stream: false,
      messages: formattedMessages,
      options: {
        temperature: request.options?.temperature ?? 0.2,
        top_p: request.options?.topP ?? 0.9,
        num_predict: request.options?.maxTokens ?? 4096,
        num_ctx: request.options?.contextLength ?? 16384,
      },
    };

    if (request.tools && request.tools.length > 0) {
      payload.tools = request.tools;
    }
    if (request.options?.think !== undefined) {
      payload.think = request.options.think;
    }

    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: request.signal,
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new ProviderError(
        `Ollama API error: ${response.statusText} - ${errorText}`,
        ErrorCodes.INVALID_RESPONSE,
        this.id,
        response.status
      );
    }

    const data = await response.json();
    const rawToolCalls = Array.isArray(data.message?.tool_calls) ? data.message.tool_calls : [];
    const toolCalls: ToolCall[] = rawToolCalls.map((tc: { function?: { name?: string; arguments?: unknown } }, idx: number) => {
      const fn = tc.function || {};
      const name = String(fn.name || '');
      let args: Record<string, unknown> = {};
      let malformedError: string | undefined;

      if (typeof fn.arguments === 'string') {
        try {
          args = JSON.parse(fn.arguments);
        } catch (err) {
          malformedError = err instanceof Error ? err.message : 'Invalid JSON arguments';
        }
      } else if (fn.arguments && typeof fn.arguments === 'object' && !Array.isArray(fn.arguments)) {
        args = fn.arguments as Record<string, unknown>;
      } else if (fn.arguments !== undefined) {
        malformedError = 'Tool arguments must be a JSON object';
      }

      return {
        id: `ollama_tc_${idx}`,
        name,
        arguments: args,
        malformedError,
      };
    });

    return {
      content: String(data.message?.content || ''),
      thinking: data.message?.thinking ? String(data.message.thinking) : undefined,
      toolCalls,
      telemetry: {
        evalCount: typeof data.eval_count === 'number' ? data.eval_count : undefined,
        evalDurationNs: typeof data.eval_duration === 'number' ? data.eval_duration : undefined,
        promptEvalCount: typeof data.prompt_eval_count === 'number' ? data.prompt_eval_count : undefined,
      },
    };
  }
}
