'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useParams } from 'next/navigation';
import { motion, AnimatePresence } from 'motion/react';
import {
  Plus,
  Search,
  Pin,
  PinOff,
  Pencil,
  Trash2,
  Check,
  X,
  PanelLeftClose,
  Command,
  Download,
  Upload,
} from 'lucide-react';
import CoreOrb from './CoreOrb';
import CommandPalette from './CommandPalette';
import { useShortcutLabel } from '@/lib/useShortcutLabel';

type Conversation = {
  id: string;
  title: string;
  createdAt: Date | string;
  updatedAt: Date | string;
};

const PINNED_STORAGE_KEY = 'localchat_pinned_conversations';

export default function SidebarClient({
  initialConversations,
}: {
  initialConversations: Conversation[];
}) {
  const router = useRouter();
  const params = useParams();
  const currentId = params?.id as string | undefined;

  const [conversations, setConversations] = useState<Conversation[]>(initialConversations);
  const [prevInitial, setPrevInitial] = useState<Conversation[]>(initialConversations);
  if (initialConversations !== prevInitial) {
    setPrevInitial(initialConversations);
    setConversations(initialConversations);
  }

  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [pinnedIds, setPinnedIds] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const shortcutLabel = useShortcutLabel();

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const raw = localStorage.getItem(PINNED_STORAGE_KEY);
        if (raw) setPinnedIds(JSON.parse(raw));
      } catch {
        setPinnedIds([]);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('localchat:sidebar-state', { detail: { collapsed: isCollapsed } }));
  }, [isCollapsed]);

  useEffect(() => {
    const onToggle = () => {
      if (window.innerWidth < 768) {
        setIsMobileOpen((prev) => !prev);
      } else {
        setIsCollapsed((prev) => !prev);
      }
    };
    window.addEventListener('localchat:toggle-sidebar', onToggle);
    return () => window.removeEventListener('localchat:toggle-sidebar', onToggle);
  }, []);

  // Mobile drawer closes on handleSelect / handleNewChat

  const togglePin = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setPinnedIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [id, ...prev];
      try {
        localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  const handleNewChat = () => {
    router.push('/chat');
    setIsMobileOpen(false);
  };

  const handleSelect = (id: string) => {
    if (editingId !== id) {
      router.push(`/chat/${id}`);
      setIsMobileOpen(false);
    }
  };

  const handleDelete = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    setConfirmDeleteId(null);
    const res = await fetch(`/api/conversations/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setConversations((prev) => prev.filter((c) => c.id !== id));
      setPinnedIds((prev) => {
        if (!prev.includes(id)) return prev;
        const next = prev.filter((x) => x !== id);
        try {
          localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(next));
        } catch {}
        return next;
      });
      if (currentId === id) {
        router.push('/chat');
      }
      router.refresh();
    }
  };

  const handleExportJson = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    const link = document.createElement('a');
    link.href = `/api/conversations/${id}/export?format=json`;
    link.download = '';
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setImportError(null);
    try {
      const payload = JSON.parse(await file.text());
      const res = await fetch('/api/conversations/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setImportError(data.error || 'Import failed');
        return;
      }
      setIsMobileOpen(false);
      router.push(`/chat/${data.id}`);
      router.refresh();
    } catch {
      setImportError('Could not read that file as JSON');
    }
  };

  const startEditing = (e: React.MouseEvent, id: string, title: string) => {
    e.stopPropagation();
    setConfirmDeleteId(null);
    setEditingId(id);
    setEditTitle(title);
  };

  // Auto-reset delete confirmation after 4s instead of cancelling on tiny mouse jitters
  useEffect(() => {
    if (!confirmDeleteId) return;
    const timer = setTimeout(() => setConfirmDeleteId(null), 4000);
    return () => clearTimeout(timer);
  }, [confirmDeleteId]);

  const submitEdit = async (id: string) => {
    const trimmed = editTitle.trim();
    if (!trimmed) {
      setEditingId(null);
      return;
    }
    const res = await fetch(`/api/conversations/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: trimmed }),
    });
    if (res.ok) {
      setConversations((prev) =>
        prev.map((c) => (c.id === id ? { ...c, title: trimmed } : c))
      );
    }
    setEditingId(null);
    router.refresh();
  };

  const handleKeyDown = (e: React.KeyboardEvent, id: string) => {
    if (e.key === 'Enter') submitEdit(id);
    if (e.key === 'Escape') setEditingId(null);
  };

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => c.title.toLowerCase().includes(q));
  }, [conversations, searchQuery]);

  const { pinned, today, yesterday, previous7Days, older } = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dayMs = 86400000;

    const groups = {
      pinned: [] as Conversation[],
      today: [] as Conversation[],
      yesterday: [] as Conversation[],
      previous7Days: [] as Conversation[],
      older: [] as Conversation[],
    };

    filteredConversations.forEach((conv) => {
      if (pinnedIds.includes(conv.id)) {
        groups.pinned.push(conv);
        return;
      }
      const updated = new Date(conv.updatedAt).getTime();
      if (updated >= startOfToday) groups.today.push(conv);
      else if (updated >= startOfToday - dayMs) groups.yesterday.push(conv);
      else if (updated >= startOfToday - 7 * dayMs) groups.previous7Days.push(conv);
      else groups.older.push(conv);
    });

    return groups;
  }, [filteredConversations, pinnedIds]);

  const renderGroup = (label: string, items: Conversation[]) => {
    if (items.length === 0) return null;
    return (
      <div className="mb-5">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1.5 px-2.5">
          {label}
        </div>
        <div className="space-y-0.5">
          {items.map((conv) => {
            const isActive = currentId === conv.id;
            const isEditing = editingId === conv.id;
            const isPinned = pinnedIds.includes(conv.id);
            const isConfirmingDelete = confirmDeleteId === conv.id;

            return (
              <div
                key={conv.id}
                onClick={() => handleSelect(conv.id)}
                className={`group flex items-center justify-between w-full px-2.5 py-2 text-sm rounded-xl transition-colors cursor-pointer border ${
                  isActive
                    ? 'bg-[var(--bg-elevated)] border-[var(--border-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/[0.04] border-transparent'
                } ${isEditing ? 'ring-1 ring-[var(--accent-primary)] bg-[var(--bg-elevated)]' : ''}`}
              >
                {isEditing ? (
                  <input
                    autoFocus
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    onBlur={() => submitEdit(conv.id)}
                    onKeyDown={(e) => handleKeyDown(e, conv.id)}
                    onClick={(e) => e.stopPropagation()}
                    className="w-full bg-transparent outline-none text-[var(--text-primary)] text-sm"
                    aria-label="Rename conversation"
                  />
                ) : (
                  <span className="truncate pr-2">{conv.title}</span>
                )}

                {!isEditing && (
                  <div
                    className={`flex items-center gap-0.5 shrink-0 transition-opacity ${
                      isActive || isConfirmingDelete
                        ? 'opacity-100'
                        : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={(e) => togglePin(e, conv.id)}
                      className={`p-1 rounded-md transition-colors ${
                        isPinned
                          ? 'text-[var(--accent-secondary)] hover:bg-white/10'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-white/10'
                      }`}
                      title={isPinned ? 'Unpin' : 'Pin'}
                      aria-label={isPinned ? 'Unpin conversation' : 'Pin conversation'}
                    >
                      {isPinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={(e) => handleExportJson(e, conv.id)}
                      className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-white/10 transition-colors"
                      title="Export conversation (JSON)"
                      aria-label="Export conversation as JSON"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => startEditing(e, conv.id, conv.title)}
                      className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-white/10 transition-colors"
                      title="Rename"
                      aria-label="Rename conversation"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => handleDelete(e, conv.id)}
                      className={`p-1 rounded-md transition-colors ${
                        isConfirmingDelete
                          ? 'text-red-300 bg-red-500/20'
                          : 'text-[var(--text-muted)] hover:text-red-400 hover:bg-white/10'
                      }`}
                      title={isConfirmingDelete ? 'Click again to confirm delete' : 'Delete'}
                      aria-label={isConfirmingDelete ? 'Confirm delete conversation' : 'Delete conversation'}
                    >
                      {isConfirmingDelete ? <Check className="w-3.5 h-3.5" /> : <Trash2 className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const sidebarContent = (
    <div className="w-68 h-full bg-[var(--bg-surface)] border-r border-[var(--border-subtle)] flex flex-col">
      {/* Brand Header */}
      <div className="px-4 h-14 flex items-center justify-between border-b border-[var(--border-subtle)] shrink-0">
        <button
          type="button"
          onClick={() => router.push('/')}
          className="flex items-center gap-2.5 text-[var(--text-primary)] hover:opacity-90 transition-opacity"
        >
          <CoreOrb state="idle" size="xs" />
          <span className="font-semibold text-sm tracking-wide">Locally</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (window.innerWidth < 768) setIsMobileOpen(false);
            else setIsCollapsed(true);
          }}
          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-white/5 transition-colors"
          title="Collapse sidebar"
          aria-label="Collapse sidebar"
        >
          <PanelLeftClose className="w-4 h-4" />
        </button>
      </div>

      {/* New Chat + Search */}
      <div className="p-3 space-y-2.5 shrink-0">
        <button
          type="button"
          onClick={handleNewChat}
          className="w-full flex items-center justify-center gap-2 bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-white text-sm font-medium py-2.5 px-4 rounded-xl transition-colors"
        >
          <Plus className="w-4 h-4" />
          New Chat
        </button>

        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search chats..."
            aria-label="Search conversations"
            className="w-full bg-[var(--bg-base)] border border-[var(--border-subtle)] rounded-xl pl-8 pr-7 py-1.5 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:border-[var(--border-active)] transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="absolute right-2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Conversation List */}
      <div className="flex-1 overflow-y-auto px-2.5 py-2 custom-scrollbar">
        {renderGroup('Pinned', pinned)}
        {renderGroup('Today', today)}
        {renderGroup('Yesterday', yesterday)}
        {renderGroup('Previous 7 Days', previous7Days)}
        {renderGroup('Older', older)}

        {filteredConversations.length === 0 && (
          <div className="text-xs text-[var(--text-muted)] text-center mt-10 px-4">
            {searchQuery ? 'No matching conversations' : 'No conversations yet'}
          </div>
        )}
      </div>

      {/* Footer Shortcut */}
      <div className="p-3 border-t border-[var(--border-subtle)] shrink-0 space-y-2">
        <input
          ref={importInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          onChange={handleImportFile}
        />
        <button
          type="button"
          onClick={() => {
            setImportError(null);
            importInputRef.current?.click();
          }}
          className="w-full flex items-center gap-2 px-3 py-2 rounded-xl bg-[var(--bg-base)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
        >
          <Upload className="w-3.5 h-3.5 text-[var(--accent-secondary)]" />
          Import conversation
        </button>
        {importError && (
          <p role="alert" className="px-1 text-[11px] text-red-300">
            {importError}
          </p>
        )}
        <button
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent('localchat:open-palette'))}
          className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-[var(--bg-base)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
        >
          <span className="flex items-center gap-2">
            <Command className="w-3.5 h-3.5 text-[var(--accent-secondary)]" />
            Command Palette
          </span>
          <kbd className="font-mono text-[10px] text-[var(--text-muted)] px-1.5 py-0.5 rounded bg-white/5 border border-[var(--border-subtle)]">
            {shortcutLabel}
          </kbd>
        </button>
      </div>
    </div>
  );

  return (
    <>
      <CommandPalette conversations={conversations} />

      {/* Desktop Sidebar */}
      <aside
        className={`hidden md:block h-full shrink-0 overflow-hidden transition-[width] duration-200 ease-out ${
          isCollapsed ? 'w-0' : 'w-68'
        }`}
        aria-hidden={isCollapsed}
      >
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      <AnimatePresence>
        {isMobileOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={() => setIsMobileOpen(false)}
            className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm md:hidden"
          >
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'spring', stiffness: 360, damping: 36 }}
              onClick={(e) => e.stopPropagation()}
              className="h-full w-68 glass-surface !border-y-0 !border-l-0"
            >
              {sidebarContent}
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
