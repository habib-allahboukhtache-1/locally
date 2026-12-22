'use client';

import { useState, useEffect, useRef, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { motion } from 'motion/react';
import {
  PanelLeft,
  SlidersHorizontal,
  Copy,
  Check,
  RotateCcw,
  Pencil,
  ChevronRight,
  AlertTriangle,
  Lightbulb,
  Bug,
  Compass,
  Code2,
  Brain,
  User,
  Download,
} from 'lucide-react';
import CoreOrb, { CoreState } from './CoreOrb';
import ConfigModal, { ConfigState, DEFAULT_CONFIG } from './ConfigModal';
import ModelSelector from './ModelSelector';
import MessageInput from './MessageInput';
import NeuralField from './NeuralField';
import SpotlightCard from './SpotlightCard';
import ModeSwitchBar from './ModeSwitchBar';
import { useShortcutLabel } from '@/lib/useShortcutLabel';
import type { ModelInfo } from '@/lib/providers/types';

type Message = {
  id?: string;
  role: 'user' | 'assistant' | 'info';
  content: string;
};

type TelemetryState = {
  ttftMs: number | null;
  tokensPerSec: number | null;
  promptTokens: number | null;
};

function getNowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

const CodeBlock = ({
  inline,
  className,
  children,
  ...props
}: {
  inline?: boolean;
  className?: string;
  children?: React.ReactNode;
} & React.HTMLAttributes<HTMLElement>) => {
  const match = /language-(\w+)/.exec(className || '');
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(String(children).replace(/\n$/, ''));
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  if (!inline && match) {
    return (
      <div className="relative rounded-xl overflow-hidden bg-[#0c0c12] border border-[var(--border-subtle)] my-4 shadow-[var(--shadow-card)]">
        <div className="flex items-center justify-between px-4 py-2 bg-[var(--bg-elevated)] text-[var(--text-secondary)] text-xs border-b border-[var(--border-subtle)]">
          <span className="font-mono uppercase tracking-wider text-[11px] text-[var(--accent-secondary)]">
            {match[1]}
          </span>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 text-xs hover:text-[var(--text-primary)] transition-colors"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-[var(--status-ok)]" />
                <span className="text-[var(--status-ok)]">Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
        <SyntaxHighlighter
          style={vscDarkPlus}
          language={match[1]}
          PreTag="div"
          customStyle={{ margin: 0, padding: '1rem', background: 'transparent', fontSize: '0.85rem' }}
        >
          {String(children).replace(/\n$/, '')}
        </SyntaxHighlighter>
      </div>
    );
  }

  return (
    <code
      className="bg-[var(--bg-elevated)] text-[var(--accent-secondary)] px-1.5 py-0.5 rounded-md text-[0.88em] font-mono border border-[var(--border-subtle)]"
      {...props}
    >
      {children}
    </code>
  );
};

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export default function ChatArea({
  conversationId,
  initialMessages = [],
}: {
  conversationId?: string;
  initialMessages?: Message[];
}) {
  const router = useRouter();
  const [model, setModel] = useState<string>('Loading...');
  const [providerId, setProviderId] = useState<string>('ollama');
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [input, setInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [config, setConfig] = useState<ConfigState>(DEFAULT_CONFIG);
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  const [isSavingConfig, setIsSavingConfig] = useState(false);
  const [isProviderOffline, setIsProviderOffline] = useState(false);

  // Real telemetry & thinking timer
  const [telemetry, setTelemetry] = useState<TelemetryState>({
    ttftMs: null,
    tokensPerSec: null,
    promptTokens: null,
  });
  const [thinkingElapsedMs, setThinkingElapsedMs] = useState<number>(0);
  const [isActivelyThinking, setIsActivelyThinking] = useState(false);

  // Message interactions
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [editingMsgIdx, setEditingMsgIdx] = useState<number | null>(null);
  const [editingMsgText, setEditingMsgText] = useState('');
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [rippleTrigger, setRippleTrigger] = useState(0);
  const shortcutLabel = useShortcutLabel();

  const abortControllerRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const userStoppedRef = useRef(false);
  const thinkingStartRef = useRef<number | null>(null);
  const headerRef = useRef<HTMLElement>(null);

  // Draft persistence across Chat <-> IDE switching
  const draftKey = `localchat_draft_${conversationId || 'new'}`;
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        const saved = localStorage.getItem(draftKey);
        if (saved && !input) setInput(saved);
      } catch {}
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);

  const handleInputChange = (val: string) => {
    setInput(val);
    try {
      if (val) localStorage.setItem(draftKey, val);
      else localStorage.removeItem(draftKey);
    } catch {}
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const saved = localStorage.getItem('localchat_selected_model');
        if (saved) {
          if (saved.startsWith('{')) {
            const parsed = JSON.parse(saved);
            setModel(parsed.id);
            setProviderId(parsed.providerId || 'ollama');
          } else {
            setModel(saved);
          }
        } else {
          setModel('qwen3:14b');
        }
      } catch {
        setModel('qwen3:14b');
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  // Listen to Command Palette & Sidebar state custom events
  useEffect(() => {
    const onOpenSettings = () => setIsConfigOpen(true);
    const onSidebarState = (e: Event) => {
      const customEvent = e as CustomEvent<{ collapsed: boolean }>;
      if (customEvent.detail) {
        setIsSidebarCollapsed(customEvent.detail.collapsed);
      }
    };
    const onSelectModel = (e: Event) => {
      const customEvent = e as CustomEvent<ModelInfo>;
      if (customEvent.detail && !isGenerating && !abortControllerRef.current) {
        const next = customEvent.detail;
        setModel(next.id);
        setProviderId(next.providerId);
        setIsProviderOffline(false);
        const infoMessage = `Switched to ${next.id} on ${next.providerId}`;
        setMessages((prev) => [...prev, { role: 'info', content: infoMessage }]);
      }
    };
    window.addEventListener('localchat:open-settings', onOpenSettings);
    window.addEventListener('localchat:sidebar-state', onSidebarState);
    window.addEventListener('localchat:select-model', onSelectModel);
    return () => {
      window.removeEventListener('localchat:open-settings', onOpenSettings);
      window.removeEventListener('localchat:sidebar-state', onSidebarState);
      window.removeEventListener('localchat:select-model', onSelectModel);
    };
  }, [isGenerating]);

  useEffect(() => {
    if (conversationId) {
      fetch(`/api/conversations/${conversationId}`)
        .then((res) => res.json())
        .then(async (data) => {
          if (data && !data.error) {
            setConfig({
              systemPrompt: data.systemPrompt || null,
              temperature: data.temperature ?? DEFAULT_CONFIG.temperature,
              topP: data.topP ?? DEFAULT_CONFIG.topP,
              maxTokens: data.maxTokens ?? DEFAULT_CONFIG.maxTokens,
              contextLength: data.contextLength ?? DEFAULT_CONFIG.contextLength,
              thinkingEnabled: data.thinkingEnabled ?? DEFAULT_CONFIG.thinkingEnabled,
            });
            if (data.model) setModel(data.model);
            if (data.providerId) setProviderId(data.providerId);

            if (data.model) {
              try {
                const vRes = await fetch('/api/models/verify', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ model: data.model, providerId: data.providerId || 'ollama' }),
                });
                const vData = await vRes.json();
                setIsProviderOffline(!vRes.ok || !vData.exists);
              } catch {
                setIsProviderOffline(true);
              }
            }
          }
        })
        .catch(console.error);
    } else {
      const timer = setTimeout(() => setConfig(DEFAULT_CONFIG), 0);
      return () => clearTimeout(timer);
    }
  }, [conversationId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Live thinking timer tick
  useEffect(() => {
    if (!isActivelyThinking) return;
    const interval = setInterval(() => {
      if (thinkingStartRef.current !== null) {
        setThinkingElapsedMs(performance.now() - thinkingStartRef.current);
      }
    }, 100);
    return () => clearInterval(interval);
  }, [isActivelyThinking]);

  const coreState: CoreState = useMemo(() => {
    if (isProviderOffline) return 'offline';
    if (error) return 'error';
    if (isGenerating) {
      if (isActivelyThinking) return 'thinking';
      return 'streaming';
    }
    return 'idle';
  }, [isProviderOffline, error, isGenerating, isActivelyThinking]);

  const handleModelChange = async (newModelInfo: { id: string; name: string; providerId: string }) => {
    if (isGenerating || abortControllerRef.current) return;
    setModel(newModelInfo.id);
    setProviderId(newModelInfo.providerId);
    setIsProviderOffline(false);

    const infoMessage = `Switched to ${newModelInfo.id} on ${newModelInfo.providerId}`;
    setMessages((prev) => [...prev, { role: 'info', content: infoMessage }]);

    if (conversationId) {
      try {
        await fetch('/api/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversationId,
            role: 'info',
            content: infoMessage,
          }),
        });
      } catch (err) {
        console.error('Failed to save info message', err);
      }
    }
  };

  const handleSaveConfig = async (newConfig: ConfigState) => {
    setIsSavingConfig(true);
    try {
      if (conversationId) {
        const res = await fetch(`/api/conversations/${conversationId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(newConfig),
        });
        if (!res.ok) {
          const err = await res.json();
          throw new Error(err.error || 'Failed to save config');
        }
      }
      setConfig(newConfig);
      setIsConfigOpen(false);
    } catch (err: unknown) {
      console.error(err);
      const msg = err instanceof Error ? err.message : 'Unknown error';
      setError(`Failed to save configuration: ${msg}`);
    } finally {
      setIsSavingConfig(false);
    }
  };

  const toggleThinkingMode = async () => {
    const newConfig = { ...config, thinkingEnabled: !config.thinkingEnabled };
    setConfig(newConfig);
    if (conversationId) {
      try {
        await fetch(`/api/conversations/${conversationId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ thinkingEnabled: newConfig.thinkingEnabled }),
        });
      } catch (err) {
        console.error('Failed to save thinking preference', err);
      }
    }
  };

  const handleStop = () => {
    if (abortControllerRef.current) {
      userStoppedRef.current = true;
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
      setIsGenerating(false);
      setIsActivelyThinking(false);
    }
  };

  const handleSubmit = async (
    e?: React.FormEvent,
    isRetry = false,
    regenerateMessageId?: string,
    overridePrompt?: string,
    overrideHistory?: Message[]
  ) => {
    e?.preventDefault();
    const textToSend = overridePrompt !== undefined ? overridePrompt : input;
    if (!textToSend.trim() && !isRetry && !regenerateMessageId) return;
    if (isGenerating || abortControllerRef.current) return;

    setError(null);
    userStoppedRef.current = false;
    setTelemetry({ ttftMs: null, tokensPerSec: null, promptTokens: null });
    setThinkingElapsedMs(0);
    setIsActivelyThinking(false);
    thinkingStartRef.current = null;

    let userContent = textToSend;
    let currentMessages = overrideHistory ? [...overrideHistory] : [...messages];

    if (isRetry || regenerateMessageId) {
      const lastUser = currentMessages.slice().reverse().find((m) => m.role === 'user');
      if (lastUser) userContent = lastUser.content;
      if (regenerateMessageId) {
        currentMessages = currentMessages.filter((m) => m.id !== regenerateMessageId);
      }
    } else {
      currentMessages.push({ role: 'user', content: textToSend });
      if (overridePrompt === undefined) {
        setInput('');
        try {
          localStorage.removeItem(draftKey);
        } catch {}
      }
    }

    setMessages(currentMessages);
    setIsGenerating(true);
    setRippleTrigger((n) => n + 1);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    setMessages((prev) => [...prev, { role: 'assistant', content: '' }]);

    let activeConversationId = conversationId;
    const requestStartTime = getNowMs();
    let firstTokenRecorded = false;

    try {
      if (!activeConversationId) {
        const res = await fetch('/api/conversations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            firstMessage: userContent,
            model,
            providerId,
            ...config,
          }),
        });
        const data = await res.json();
        activeConversationId = data.id;
      }

      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          conversationId: activeConversationId,
          isRetry: isRetry || Boolean(overrideHistory),
          regenerateMessageId,
          messages: currentMessages.map((m) => ({
            role: m.role,
            content: m.content,
          })),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Failed to generate response: ${response.status} ${response.statusText} - ${errorText}`);
      }

      const reader = response.body?.getReader();
      const decoder = new TextDecoder();

      if (reader) {
        let assistantContent = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          const chunk = decoder.decode(value, { stream: true });
          const lines = chunk.split('\n').filter((line) => line.trim() !== '');

          for (const line of lines) {
            try {
              const parsed = JSON.parse(line);

              if (parsed.savedMessageId) {
                setMessages((prev) => {
                  const newMessages = [...prev];
                  newMessages[newMessages.length - 1].id = parsed.savedMessageId;
                  return newMessages;
                });
              } else if (parsed.telemetry) {
                const t = parsed.telemetry;
                const tokPerSec =
                  t.evalCount && t.evalDurationNs && t.evalDurationNs > 0
                    ? t.evalCount / (t.evalDurationNs / 1e9)
                    : null;
                setTelemetry((prev) => ({
                  ...prev,
                  tokensPerSec: tokPerSec,
                  promptTokens: typeof t.promptEvalCount === 'number' ? t.promptEvalCount : prev.promptTokens,
                }));
              } else if (parsed.message?.content) {
                if (!firstTokenRecorded) {
                  firstTokenRecorded = true;
                  const ttft = getNowMs() - requestStartTime;
                  setTelemetry((prev) => ({ ...prev, ttftMs: ttft }));
                }

                const nextContent = assistantContent + parsed.message.content;
                assistantContent = nextContent;

                // Track <think>...</think> state for CoreOrb & timer
                const hasOpenThink = nextContent.includes('<think>');
                const hasCloseThink = nextContent.includes('</think>');
                if (hasOpenThink && !hasCloseThink) {
                  if (thinkingStartRef.current === null) {
                    thinkingStartRef.current = getNowMs();
                  }
                  setIsActivelyThinking(true);
                } else if (hasCloseThink) {
                  if (thinkingStartRef.current !== null) {
                    setThinkingElapsedMs(getNowMs() - thinkingStartRef.current);
                    thinkingStartRef.current = null;
                  }
                  setIsActivelyThinking(false);
                }

                setMessages((prev) => {
                  const newMessages = [...prev];
                  newMessages[newMessages.length - 1] = {
                    ...newMessages[newMessages.length - 1],
                    role: 'assistant',
                    content: nextContent,
                  };
                  return newMessages;
                });
              }
            } catch (e) {
              console.warn('Failed to parse ndjson line', line, e);
            }
          }
        }
      }
    } catch (err: unknown) {
      if (!userStoppedRef.current) {
        console.error('Chat error:', err);
        setError('Connection lost or failed to generate response.');
        setMessages((prev) => {
          const newM = [...prev];
          const last = newM[newM.length - 1];
          if (last && last.role === 'assistant' && last.content.length > 0) {
            last.content += '\n\n**[Connection lost. Generation interrupted.]**';
          }
          return newM;
        });
      }
    } finally {
      setIsGenerating(false);
      setIsActivelyThinking(false);
      abortControllerRef.current = null;

      if (!conversationId && activeConversationId) {
        router.replace(`/chat/${activeConversationId}`);
      } else {
        router.refresh();
      }
    }
  };

  const handleCopyMessage = (idx: number, content: string) => {
    const clean = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    navigator.clipboard.writeText(clean || content);
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 1800);
  };

  const handleSaveEdit = (idx: number) => {
    const trimmed = editingMsgText.trim();
    if (!trimmed || isGenerating) return;
    const priorHistory = messages.slice(0, idx);
    setEditingMsgIdx(null);
    setEditingMsgText('');
    handleSubmit(undefined, false, undefined, trimmed, priorHistory);
  };

  const suggestions = [
    {
      title: 'Explain a complex concept',
      desc: 'Break down transformer attention step by step',
      prompt: 'Explain how self-attention works in transformers with a clear mental model and a minimal example.',
      icon: <Lightbulb className="w-4 h-4 text-[var(--accent-secondary)]" />,
    },
    {
      title: 'Debug an error',
      desc: 'Trace root causes and propose a clean fix',
      prompt: 'Help me debug a TypeScript async race condition. What are the most common patterns to prevent it?',
      icon: <Bug className="w-4 h-4 text-[var(--accent-primary)]" />,
    },
    {
      title: 'Architect a system',
      desc: 'Compare trade-offs for local-first apps',
      prompt: 'Compare SQLite + Prisma vs IndexedDB for a local-first desktop web app with offline sync.',
      icon: <Compass className="w-4 h-4 text-[var(--accent-secondary)]" />,
    },
    {
      title: 'Refactor code',
      desc: 'Simplify logic and improve readability',
      prompt: 'Show me how to refactor nested conditional logic into a clean lookup table in TypeScript.',
      icon: <Code2 className="w-4 h-4 text-[var(--accent-primary)]" />,
    },
  ];

  return (
    <div className="flex-1 flex flex-col h-full bg-[var(--bg-base)] relative min-w-0 overflow-hidden">
      <NeuralField
        state={coreState}
        variant={messages.length === 0 ? 'hero' : 'workspace'}
        calmBehindChat={messages.length > 0}
        rippleTrigger={rippleTrigger}
      />

      {/* Top Bar */}
      <header
        ref={headerRef}
        className="h-14 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 px-3 sm:px-5 shrink-0 relative z-30 bg-[var(--bg-base)]/80 backdrop-blur-md"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('localchat:toggle-sidebar'))}
            className={`p-2 rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/5 transition-colors ${
              isSidebarCollapsed ? '' : 'md:hidden'
            }`}
            title="Open Sidebar"
            aria-label="Open Sidebar"
          >
            <PanelLeft className="w-4 h-4" />
          </button>

          <ModelSelector
            currentModel={model}
            currentProviderId={providerId}
            onModelChange={handleModelChange}
            disabled={isGenerating}
          />
        </div>

        <ModeSwitchBar className="hidden md:inline-flex" />

        {/* Live Telemetry Strip (only real values) */}
        <div className="hidden lg:flex items-center gap-3 px-3 py-1 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] font-mono text-[var(--text-secondary)] tabular-nums">
          <div className="flex items-center gap-1.5">
            <CoreOrb state={coreState} size="xs" />
            <span className="capitalize text-[var(--text-primary)]">{coreState}</span>
          </div>
          {telemetry.ttftMs !== null && (
            <>
              <span className="text-white/15">|</span>
              <span title="Time to first token">
                TTFT <strong className="text-[var(--accent-secondary)] font-medium">{formatDuration(telemetry.ttftMs)}</strong>
              </span>
            </>
          )}
          {telemetry.tokensPerSec !== null && (
            <>
              <span className="text-white/15">|</span>
              <span title="Generation speed">
                <strong className="text-[var(--accent-primary)] font-medium">{telemetry.tokensPerSec.toFixed(1)}</strong> tok/s
              </span>
            </>
          )}
          {telemetry.promptTokens !== null && (
            <>
              <span className="text-white/15">|</span>
              <span title="Prompt tokens / context window">
                ctx <strong className="text-[var(--text-primary)] font-medium">{telemetry.promptTokens.toLocaleString()}</strong>/{config.contextLength.toLocaleString()}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('localchat:open-palette'))}
            className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-mono text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/5 border border-[var(--border-subtle)] transition-colors"
            title={`Command Palette (${shortcutLabel})`}
            aria-label="Open Command Palette"
          >
            <span>{shortcutLabel}</span>
          </button>

          {conversationId && (
            <button
              type="button"
              onClick={() => {
                const link = document.createElement('a');
                link.href = `/api/conversations/${conversationId}/export?format=markdown`;
                link.download = '';
                document.body.appendChild(link);
                link.click();
                link.remove();
              }}
              className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/5 px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] transition-colors"
              title="Export conversation as Markdown"
              aria-label="Export conversation as Markdown"
            >
              <Download className="w-4 h-4" />
              <span className="hidden sm:inline">Export</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsConfigOpen(true)}
            className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/5 px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] transition-colors"
            title="Conversation Settings"
            aria-label="Open Conversation Settings"
          >
            <SlidersHorizontal className="w-4 h-4" />
            <span className="hidden sm:inline">Settings</span>
          </button>
        </div>
      </header>

      {/* Main Chat Area */}
      <div className="relative z-10 flex-1 overflow-y-auto px-3 sm:px-6 md:px-12 py-6 scroll-smooth custom-scrollbar">
        {messages.length === 0 ? (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: 'spring', stiffness: 320, damping: 28 }}
            className="flex flex-col items-center justify-center min-h-full max-w-4xl mx-auto py-8"
          >
            <CoreOrb state={coreState} size="lg" layoutId="localchat-core-orb" className="mb-6" />

            <div className="text-center mb-8 max-w-xl">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs font-mono text-[var(--text-secondary)] mb-4">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-secondary)]" />
                <span>{model}</span>
                <span className="text-white/20">·</span>
                <span>{providerId}</span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-semibold text-[var(--text-primary)] tracking-tight text-balance">
                Private intelligence, running locally.
              </h1>
              <p className="text-sm text-[var(--text-secondary)] mt-2">
                Zero cloud calls. Choose a starter below or type anything to begin.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 w-full">
              {suggestions.map((s, i) => (
                <SpotlightCard
                  key={i}
                  disabled={isProviderOffline}
                  onClick={() => handleSubmit(undefined, false, undefined, s.prompt)}
                  className="flex flex-col items-start p-4 bg-[var(--bg-surface)] border border-[var(--border-subtle)] rounded-2xl hover:border-[var(--border-active)] hover:bg-[var(--bg-elevated)] transition-colors text-left group disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <div className="p-2 rounded-xl bg-white/[0.04] border border-[var(--border-subtle)] mb-3 group-hover:border-[var(--border-strong)] transition-colors">
                    {s.icon}
                  </div>
                  <span className="text-sm font-medium text-[var(--text-primary)] mb-1">
                    {s.title}
                  </span>
                  <span className="text-xs text-[var(--text-muted)] leading-relaxed">
                    {s.desc}
                  </span>
                </SpotlightCard>
              ))}
            </div>
          </motion.div>
        ) : (
          <div className="flex flex-col space-y-6 max-w-3xl mx-auto pb-8">
            {messages.map((msg, index) => {
              const isLast = index === messages.length - 1;
              const isEditingThis = editingMsgIdx === index;

              if (msg.role === 'info') {
                return (
                  <div key={msg.id || index} className="flex justify-center my-2">
                    <div className="px-3.5 py-1 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] font-mono tracking-wide">
                      {msg.content.replace(/`/g, '')}
                    </div>
                  </div>
                );
              }

              return (
                <motion.div
                  key={msg.id || index}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.18 }}
                  className={`group flex gap-3 ${
                    msg.role === 'user' ? 'justify-end' : 'justify-start'
                  }`}
                >
                  {msg.role === 'assistant' && (
                    <div className="mt-0.5 shrink-0">
                      <CoreOrb
                        state={isGenerating && isLast ? coreState : 'idle'}
                        size="sm"
                      />
                    </div>
                  )}

                  <div
                    className={`flex flex-col ${
                      msg.role === 'user' ? 'items-end max-w-[85%]' : 'items-start flex-1 min-w-0'
                    }`}
                  >
                    {msg.role === 'user' ? (
                      isEditingThis ? (
                        <div className="w-full min-w-[260px] sm:min-w-[380px] bg-[var(--bg-elevated)] border border-[var(--border-active)] rounded-2xl p-3 space-y-2.5">
                          <textarea
                            value={editingMsgText}
                            onChange={(e) => setEditingMsgText(e.target.value)}
                            rows={3}
                            autoFocus
                            className="w-full bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-xl p-2.5 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--border-active)] resize-y"
                          />
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingMsgIdx(null)}
                              className="px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-lg hover:bg-white/5"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveEdit(index)}
                              className="px-3 py-1.5 text-xs font-medium bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-white rounded-lg"
                            >
                              Save & Run
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] px-4 py-3 rounded-2xl rounded-tr-sm text-sm sm:text-[15px] leading-relaxed whitespace-pre-wrap break-words">
                          {msg.content}
                        </div>
                      )
                    ) : (
                      <div className="w-full text-[var(--text-primary)] text-sm sm:text-[15px] leading-relaxed break-words">
                        {!msg.content ? (
                          <span className="inline-flex items-center gap-2 text-xs font-mono text-[var(--text-muted)] py-1">
                            <span className="w-2 h-2 rounded-full bg-[var(--accent-secondary)] animate-pulse" />
                            Waiting for first token...
                          </span>
                        ) : (
                          (() => {
                            let reasoning = '';
                            let mainContent = msg.content;
                            let isThinkingBlockOpen = false;
                            const thinkStart = mainContent.indexOf('<think>');
                            if (thinkStart !== -1) {
                              const thinkEnd = mainContent.indexOf('</think>');
                              if (thinkEnd !== -1) {
                                reasoning = mainContent.slice(thinkStart + 7, thinkEnd);
                                mainContent =
                                  mainContent.slice(0, thinkStart) + mainContent.slice(thinkEnd + 8);
                              } else {
                                reasoning = mainContent.slice(thinkStart + 7);
                                mainContent = mainContent.slice(0, thinkStart);
                                isThinkingBlockOpen = true;
                              }
                            }

                            return (
                              <>
                                {reasoning && (
                                  <details
                                    className="mb-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] overflow-hidden group/think"
                                    open={isThinkingBlockOpen && isGenerating && isLast}
                                  >
                                    <summary className="cursor-pointer px-3.5 py-2.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-between select-none">
                                      <span className="flex items-center gap-2">
                                        <ChevronRight className="w-3.5 h-3.5 text-[var(--accent-primary)] transition-transform duration-150 group-open/think:rotate-90" />
                                        <Brain className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                                        <span>
                                          {isGenerating && isLast && isThinkingBlockOpen
                                            ? 'Thinking Process'
                                            : 'Thought Process'}
                                        </span>
                                      </span>
                                      {isLast && thinkingElapsedMs > 0 && (
                                        <span className="font-mono text-[11px] text-[var(--accent-secondary)] tabular-nums">
                                          {formatDuration(thinkingElapsedMs)}
                                        </span>
                                      )}
                                    </summary>
                                    <div className="px-4 py-3 border-t border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] whitespace-pre-wrap leading-relaxed font-mono bg-black/20">
                                      {reasoning.trim()}
                                    </div>
                                  </details>
                                )}

                                {mainContent.trim() ? (
                                  <ReactMarkdown
                                    remarkPlugins={[remarkGfm]}
                                    components={{
                                      code: CodeBlock,
                                      p: ({ ...props }) => (
                                        <p className="mb-3.5 last:mb-0 leading-relaxed" {...props} />
                                      ),
                                      ul: ({ ...props }) => (
                                        <ul className="list-disc pl-5 mb-3.5 space-y-1" {...props} />
                                      ),
                                      ol: ({ ...props }) => (
                                        <ol className="list-decimal pl-5 mb-3.5 space-y-1" {...props} />
                                      ),
                                      li: ({ ...props }) => <li className="pl-1" {...props} />,
                                      h1: ({ ...props }) => (
                                        <h1 className="text-xl font-semibold mb-3 mt-5 text-[var(--text-primary)]" {...props} />
                                      ),
                                      h2: ({ ...props }) => (
                                        <h2 className="text-lg font-semibold mb-2.5 mt-4 text-[var(--text-primary)]" {...props} />
                                      ),
                                      h3: ({ ...props }) => (
                                        <h3 className="text-base font-medium mb-2 mt-3 text-[var(--text-primary)]" {...props} />
                                      ),
                                      a: ({ ...props }) => (
                                        <a
                                          className="text-[var(--accent-secondary)] hover:underline"
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          {...props}
                                        />
                                      ),
                                      blockquote: ({ ...props }) => (
                                        <blockquote
                                          className="border-l-2 border-[var(--accent-primary)] pl-4 py-1 my-3 bg-white/[0.02] text-[var(--text-secondary)] italic rounded-r-lg"
                                          {...props}
                                        />
                                      ),
                                      table: ({ ...props }) => (
                                        <div className="overflow-x-auto mb-4 rounded-xl border border-[var(--border-subtle)]">
                                          <table className="min-w-full divide-y divide-[var(--border-subtle)]" {...props} />
                                        </div>
                                      ),
                                      thead: ({ ...props }) => <thead className="bg-[var(--bg-surface)]" {...props} />,
                                      th: ({ ...props }) => (
                                        <th
                                          className="px-4 py-2.5 text-left text-xs font-medium text-[var(--text-secondary)] uppercase tracking-wider"
                                          {...props}
                                        />
                                      ),
                                      td: ({ ...props }) => (
                                        <td
                                          className="px-4 py-2.5 text-sm text-[var(--text-primary)] border-t border-[var(--border-subtle)]"
                                          {...props}
                                        />
                                      ),
                                    }}
                                  >
                                    {mainContent}
                                  </ReactMarkdown>
                                ) : (
                                  isGenerating &&
                                  isLast &&
                                  !reasoning && (
                                    <span className="inline-block w-2 h-4 bg-[var(--accent-secondary)] animate-pulse rounded-sm" />
                                  )
                                )}
                              </>
                            );
                          })()
                        )}
                      </div>
                    )}

                    {/* Message Action Bar */}
                    {!isEditingThis && !(isGenerating && isLast) && msg.content && (
                      <div className="mt-1.5 flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                        <button
                          type="button"
                          onClick={() => handleCopyMessage(index, msg.content)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-white/5 transition-colors"
                          title="Copy message"
                        >
                          {copiedIdx === index ? (
                            <>
                              <Check className="w-3 h-3 text-[var(--status-ok)]" />
                              <span className="text-[var(--status-ok)]">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>

                        {msg.role === 'user' && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMsgIdx(index);
                              setEditingMsgText(msg.content);
                            }}
                            disabled={isGenerating}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-white/5 transition-colors disabled:opacity-40"
                            title="Edit and re-run"
                          >
                            <Pencil className="w-3 h-3" />
                            <span>Edit</span>
                          </button>
                        )}

                        {msg.role === 'assistant' && isLast && msg.id && (
                          <button
                            type="button"
                            onClick={() => handleSubmit(undefined, false, msg.id)}
                            disabled={isGenerating}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--accent-primary)] hover:bg-white/5 transition-colors disabled:opacity-40"
                            title="Regenerate response"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Regenerate</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {msg.role === 'user' && (
                    <div className="w-8 h-8 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center text-[var(--text-secondary)] shrink-0 mt-0.5">
                      <User className="w-4 h-4" />
                    </div>
                  )}
                </motion.div>
              );
            })}

            {error && (
              <div className="flex items-center justify-between gap-4 p-4 rounded-2xl bg-red-950/40 border border-red-500/30 text-red-200 text-sm">
                <div className="flex items-center gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                  <span>{error}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleSubmit(undefined, true)}
                  className="px-3.5 py-1.5 bg-red-500/20 hover:bg-red-500/30 text-red-100 rounded-xl text-xs font-medium border border-red-400/20 transition-colors shrink-0"
                >
                  Retry
                </button>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>
        )}
      </div>

      {/* Floating Input Dock */}
      <MessageInput
        value={input}
        onChange={handleInputChange}
        onSubmit={() => handleSubmit()}
        onStop={handleStop}
        isGenerating={isGenerating}
        isProviderOffline={isProviderOffline}
        thinkingEnabled={config.thinkingEnabled}
        onToggleThinking={toggleThinkingMode}
        providerId={providerId}
        hasSystemPrompt={Boolean(config.systemPrompt)}
        coreState={coreState}
        onSwitchModelClick={() => {
          const btn = headerRef.current?.querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement | null;
          btn?.click();
        }}
      />

      <ConfigModal
        isOpen={isConfigOpen}
        onClose={() => setIsConfigOpen(false)}
        initialConfig={config}
        onSave={handleSaveConfig}
        isSaving={isSavingConfig}
        providerId={providerId}
      />
    </div>
  );
}
