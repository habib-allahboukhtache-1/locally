'use client';

import { useCallback, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  Cpu,
  HardDrive,
  MemoryStick,
  MonitorSmartphone,
  Download,
  Check,
  AlertTriangle,
  XCircle,
  Loader2,
  RefreshCw,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import type { Fit, HardwareScan, Recommendation } from '@/lib/models/doctor';

interface DoctorResponse {
  hardware: HardwareScan;
  ollama: { reachable: boolean; installedModels: string[] };
  recommendations: Recommendation[];
  generatedAt: string;
}

interface PullEvent {
  status: string;
  percent?: number;
  done: boolean;
}

function formatMb(mb: number): string {
  if (mb >= 1024) return `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GB`;
  return `${mb} MB`;
}

const FIT_BADGE: Record<Fit, { label: string; className: string; Icon: typeof Check }> = {
  comfortable: {
    label: 'Fits comfortably',
    className: 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300',
    Icon: Check,
  },
  tight: {
    label: 'Tight fit',
    className: 'bg-amber-500/12 border-amber-500/35 text-amber-300',
    Icon: AlertTriangle,
  },
  'too-large': {
    label: 'Too large',
    className: 'bg-white/[0.04] border-[var(--border-subtle)] text-[var(--text-muted)]',
    Icon: XCircle,
  },
};

export default function ModelDoctor({ onModelInstalled }: { onModelInstalled?: () => void }) {
  const [data, setData] = useState<DoctorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pulling, setPulling] = useState<string | null>(null);
  const [pullProgress, setPullProgress] = useState<{ status: string; percent?: number } | null>(null);
  const [pullError, setPullError] = useState<string | null>(null);
  const [justInstalled, setJustInstalled] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/models/doctor');
      if (!res.ok) throw new Error('scan failed');
      const json = (await res.json()) as DoctorResponse;
      setData(json);
    } catch {
      setError('Could not scan hardware. Is the server running?');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const handlePull = async (name: string) => {
    if (pulling) return;
    setPulling(name);
    setPullProgress({ status: 'starting...' });
    setPullError(null);
    setJustInstalled(null);
    let finished = false;

    try {
      const res = await fetch('/api/models/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: name }),
      });

      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({}));
        setPullError(err.error || `Pull failed (${res.status})`);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const ev = JSON.parse(line) as PullEvent;
            setPullProgress({ status: ev.status || 'pulling...', percent: ev.percent });
            if (ev.done) finished = true;
          } catch {
            // ignore malformed chunk
          }
        }
      }

      if (finished) {
        setPullProgress({ status: 'Installed', percent: 100 });
        setJustInstalled(name);
        await load(true);
        onModelInstalled?.();
      } else {
        setPullError('The pull stream ended before Ollama reported success.');
      }
    } catch {
      setPullError('Network error while pulling model.');
    } finally {
      setPulling(null);
    }
  };

  if (loading && !data) {
    return (
      <div className="w-full max-w-3xl mx-auto mt-8 flex items-center justify-center gap-2 text-xs font-mono text-[var(--text-muted)]">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        Scanning hardware...
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="w-full max-w-3xl mx-auto mt-8 flex items-center justify-between gap-3 p-4 rounded-2xl border border-red-500/35 bg-red-950/30 text-red-200 text-xs">
        <span>{error}</span>
        <button
          type="button"
          onClick={() => load()}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-red-500/40 hover:bg-red-500/10 transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Retry
        </button>
      </div>
    );
  }

  if (!data) return null;

  const { hardware, ollama, recommendations } = data;
  const memoryLabel = hardware.gpu ? 'GPU VRAM' : hardware.appleSilicon ? 'Unified memory' : 'System RAM';

  return (
    <motion.section
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 320, damping: 28 }}
      aria-labelledby="model-doctor-heading"
      className="w-full max-w-3xl mx-auto mt-10"
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <h2
          id="model-doctor-heading"
          className="inline-flex items-center gap-2 text-xs font-mono font-semibold text-[var(--text-muted)] uppercase tracking-wider"
        >
          <Sparkles className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
          Model Doctor
        </h2>
        <button
          type="button"
          onClick={() => load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 text-[11px] font-mono text-[var(--text-muted)] hover:text-[var(--text-primary)] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] hover:border-[var(--border-strong)] transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          Rescan
        </button>
      </div>

      {/* Hardware summary */}
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 mb-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
          <div className="flex items-center gap-2 min-w-0 text-[var(--text-secondary)]">
            <Cpu className="w-3.5 h-3.5 text-[var(--accent-secondary)] shrink-0" />
            <span className="truncate" title={hardware.cpuModel}>
              {hardware.cpuModel}
            </span>
            <span className="ml-auto font-mono text-[var(--text-muted)] shrink-0">
              {hardware.cpuCores} cores
            </span>
          </div>
          <div className="flex items-center gap-2 text-[var(--text-secondary)]">
            <MemoryStick className="w-3.5 h-3.5 text-[var(--accent-secondary)] shrink-0" />
            <span>System RAM</span>
            <span className="ml-auto font-mono text-[var(--text-muted)]">
              {formatMb(hardware.freeMemoryMb)} free / {formatMb(hardware.totalMemoryMb)}
            </span>
          </div>
          <div className="flex items-center gap-2 min-w-0 text-[var(--text-secondary)] sm:col-span-2">
            <MonitorSmartphone className="w-3.5 h-3.5 text-[var(--accent-secondary)] shrink-0" />
            {hardware.gpu ? (
              <>
                <span className="truncate" title={hardware.gpu.name}>
                  {hardware.gpu.name}
                </span>
                <span className="ml-auto font-mono text-[var(--text-muted)] shrink-0">
                  {formatMb(hardware.gpu.memoryMb)} VRAM
                </span>
              </>
            ) : (
              <span className="text-[var(--text-muted)]">
                No NVIDIA GPU detected — sizing recommendations against {formatMb(hardware.totalMemoryMb)} system RAM
              </span>
            )}
          </div>
        </div>
        <p className="mt-3 pt-3 border-t border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
          Fit is estimated from the model&apos;s download size against your {memoryLabel} (
          {formatMb(hardware.gpu?.memoryMb ?? hardware.totalMemoryMb)}): comfortable ≤ 60%, tight ≤ 90%, otherwise too large.
          Real usage also depends on context length and quantization.
        </p>
      </div>

      {/* Ollama status */}
      {!ollama.reachable && (
        <div className="mb-4 flex items-center gap-2 px-4 py-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] text-xs text-amber-200">
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          Ollama is not reachable. Recommendations are based on your hardware, but pulling models needs Ollama running on this machine.
        </div>
      )}
      {pullError && (
        <div role="alert" className="mb-4 px-4 py-3 rounded-xl border border-red-500/35 bg-red-950/30 text-xs text-red-200">
          {pullError}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {recommendations.map((model) => {
          const badge = FIT_BADGE[model.fit];
          const BadgeIcon = badge.Icon;
          const isPulling = pulling === model.name;
          const canPull =
            ollama.reachable && !model.installed && model.fit !== 'too-large' && pulling === null;

          return (
            <div
              key={model.name}
              className={`flex flex-col p-4 rounded-2xl border transition-colors ${
                model.recommended
                  ? 'border-[var(--border-active)] bg-[var(--accent-primary)]/10'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
              } ${model.fit === 'too-large' && !model.installed ? 'opacity-70' : ''}`}
            >
              <div className="flex items-start justify-between gap-2 mb-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-sm font-mono text-[var(--text-primary)] truncate">
                      {model.name}
                    </span>
                    {model.recommended && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[var(--accent-primary)]/20 border border-[var(--border-active)] text-[10px] font-mono text-[var(--accent-primary)]">
                        <Sparkles className="w-2.5 h-2.5" /> Best pick
                      </span>
                    )}
                    {model.installed && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-500/12 border border-emerald-500/35 text-[10px] font-mono text-emerald-300">
                        <Check className="w-2.5 h-2.5" /> Installed
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                    {model.specialty} · ~{model.sizeGb} GB
                  </div>
                </div>

                {isPulling ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-primary)] shrink-0 mt-0.5" />
                ) : model.installed ? (
                  <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <button
                    type="button"
                    onClick={() => handlePull(model.name)}
                    disabled={!canPull}
                    title={
                      !ollama.reachable
                        ? 'Start Ollama to pull models'
                        : model.fit === 'too-large'
                        ? 'This model is larger than your available memory'
                        : `Pull ${model.name} with Ollama`
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
                  >
                    <Download className="w-3 h-3" />
                    Pull
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap mb-2">
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-mono ${badge.className}`}
                >
                  <BadgeIcon className="w-3 h-3" />
                  {badge.label}
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[var(--text-muted)]">
                  <HardDrive className="w-3 h-3" />
                  {model.sizeGb} GB
                </span>
              </div>

              <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">{model.reason}</p>

              {isPulling && pullProgress && (
                <div className="mt-3" aria-live="polite">
                  <div className="flex items-center justify-between text-[11px] font-mono text-[var(--text-muted)] mb-1">
                    <span className="truncate">{pullProgress.status}</span>
                    {typeof pullProgress.percent === 'number' && (
                      <span className="ml-2 shrink-0">{pullProgress.percent}%</span>
                    )}
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-white/[0.06] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[var(--accent-primary)] transition-all duration-300"
                      style={{ width: `${pullProgress.percent ?? 5}%` }}
                    />
                  </div>
                </div>
              )}

              {!isPulling && justInstalled === model.name && (
                <div className="mt-3 text-[11px] font-mono text-emerald-300">
                  Pulled and ready to use.
                </div>
              )}
            </div>
          );
        })}
      </div>
    </motion.section>
  );
}
