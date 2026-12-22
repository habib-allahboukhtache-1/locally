'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import RuntimeStatus, { ProviderScanState } from '@/components/RuntimeStatus';
import ModelList, { ModelInfo } from '@/components/ModelList';
import ModelDoctor from '@/components/ModelDoctor';
import NeuralField from '@/components/NeuralField';
import ModeSwitchBar from '@/components/ModeSwitchBar';

export default function ModelsScannerPage() {
  const [phase, setPhase] = useState<'scanning' | 'offline' | 'empty' | 'ready'>('scanning');
  const [providers, setProviders] = useState<ProviderScanState[]>([]);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const scanIdRef = useRef(0);

  const scanRuntimes = useCallback(async () => {
    const currentScan = ++scanIdRef.current;
    setPhase('scanning');
    setModels([]);

    try {
      const listRes = await fetch('/api/providers');
      if (!listRes.ok) {
        if (currentScan === scanIdRef.current) setPhase('offline');
        return;
      }

      const listData = await listRes.json();
      const registered: Array<{ id: string; name: string }> = listData.providers || [];
      if (currentScan !== scanIdRef.current) return;

      setProviders(
        registered.map((p) => ({
          id: p.id,
          name: p.name,
          status: 'pending',
          modelCount: 0,
        }))
      );

      let collectedModels: ModelInfo[] = [];
      let onlineCount = 0;

      for (const p of registered) {
        if (currentScan !== scanIdRef.current) return;
        setProviders((prev) =>
          prev.map((item) => (item.id === p.id ? { ...item, status: 'scanning' } : item))
        );

        try {
          const probeRes = await fetch(`/api/providers?id=${encodeURIComponent(p.id)}`);
          const probeData = probeRes.ok ? await probeRes.json() : { online: false, models: [] };
          if (currentScan !== scanIdRef.current) return;

          const isOnline = Boolean(probeData.online);
          const foundModels: ModelInfo[] = Array.isArray(probeData.models) ? probeData.models : [];
          if (isOnline) onlineCount++;
          collectedModels = collectedModels.concat(foundModels);

          setProviders((prev) =>
            prev.map((item) =>
              item.id === p.id
                ? { ...item, status: isOnline ? 'online' : 'offline', modelCount: foundModels.length }
                : item
            )
          );
        } catch {
          if (currentScan !== scanIdRef.current) return;
          setProviders((prev) =>
            prev.map((item) => (item.id === p.id ? { ...item, status: 'offline', modelCount: 0 } : item))
          );
        }
      }

      if (currentScan !== scanIdRef.current) return;
      setModels(collectedModels);

      if (onlineCount === 0) setPhase('offline');
      else if (collectedModels.length === 0) setPhase('empty');
      else setPhase('ready');
    } catch {
      if (currentScan === scanIdRef.current) setPhase('offline');
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      scanRuntimes();
    }, 0);
    return () => clearTimeout(timer);
  }, [scanRuntimes]);

  const orbState = phase === 'scanning' ? 'loading' : phase === 'ready' ? 'idle' : 'offline';

  return (
    <main className="relative flex min-h-screen flex-col items-center justify-between p-6 bg-[var(--bg-base)] selection:bg-[var(--accent-primary)]/30 overflow-hidden">
      <NeuralField state={orbState} variant="hero" />

      <header className="relative z-10 w-full max-w-5xl flex items-center justify-between gap-3">
        <Link href="/" className="text-sm font-semibold text-[var(--text-primary)] tracking-wide">
          Locally
        </Link>

        <ModeSwitchBar />

        <Link
          href="/chat"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] hover:border-[var(--border-strong)] transition-colors"
        >
          <span>Open Chat</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </header>

      <div className="relative z-10 w-full max-w-4xl mx-auto flex flex-col items-center my-auto py-8">
        <RuntimeStatus
          phase={phase}
          providers={providers}
          totalModels={models.length}
          onRetry={scanRuntimes}
        />

        {phase === 'ready' && <ModelList models={models} />}

        <ModelDoctor onModelInstalled={scanRuntimes} />
      </div>

      <footer className="relative z-10 text-xs font-mono text-[var(--text-muted)]">
        Zero cloud telemetry · Runs on localhost
      </footer>
    </main>
  );
}
