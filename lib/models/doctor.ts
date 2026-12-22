import { execFile } from 'child_process';
import os from 'os';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/**
 * Model Doctor: hardware scan + fit-based Ollama model recommendations.
 *
 * Fit rules are deliberately conservative and labeled as such:
 * a model's on-disk size is a floor for resident memory (weights +
 * KV cache + runtime overhead), so "comfortable" means the download
 * is at most ~60% of effective memory (GPU VRAM when present,
 * otherwise system RAM; Apple Silicon unified memory counts as RAM).
 */

export interface GpuInfo {
  name: string;
  memoryMb: number;
  source: 'nvidia-smi' | 'apple-silicon';
}

export interface HardwareScan {
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  totalMemoryMb: number;
  freeMemoryMb: number;
  appleSilicon: boolean;
  gpu: GpuInfo | null;
}

export interface CatalogModel {
  /** Exact Ollama pull tag. */
  name: string;
  /** Approximate quantized download size in GB (Ollama library, Q4-class quants). */
  sizeGb: number;
  /** Rough quality score for sorting only (not a benchmark claim). */
  quality: number;
  specialty: string;
}

export const MODEL_CATALOG: CatalogModel[] = [
  { name: 'llama3.2:1b', sizeGb: 1.3, quality: 4, specialty: 'Tiny/fast general chat' },
  { name: 'llama3.2:3b', sizeGb: 2.0, quality: 6, specialty: 'Lightweight general chat' },
  { name: 'gemma3:4b', sizeGb: 3.3, quality: 7, specialty: 'General + vision' },
  { name: 'mistral:7b', sizeGb: 4.1, quality: 7, specialty: 'General chat' },
  { name: 'llama3.1:8b', sizeGb: 4.7, quality: 8, specialty: 'General chat' },
  { name: 'qwen2.5:7b', sizeGb: 4.7, quality: 8, specialty: 'General chat' },
  { name: 'qwen2.5-coder:7b', sizeGb: 4.7, quality: 9, specialty: 'Coding' },
  { name: 'deepseek-r1:7b', sizeGb: 4.7, quality: 8, specialty: 'Reasoning (thinking)' },
  { name: 'qwen2.5:14b', sizeGb: 9.0, quality: 9, specialty: 'Strong general chat' },
  { name: 'deepseek-r1:14b', sizeGb: 9.0, quality: 9, specialty: 'Reasoning (thinking)' },
  { name: 'phi4:14b', sizeGb: 9.1, quality: 9, specialty: 'General + math/reasoning' },
  { name: 'llama3.1:70b', sizeGb: 40, quality: 10, specialty: 'Frontier-class general chat' },
];

export type Fit = 'comfortable' | 'tight' | 'too-large';

export interface Recommendation extends CatalogModel {
  fit: Fit;
  installed: boolean;
  recommended: boolean;
  reason: string;
}

export function scanHardware(): Omit<HardwareScan, 'gpu'> {
  const cpus = os.cpus();
  const totalMemoryMb = Math.round(os.totalmem() / (1024 * 1024));
  return {
    platform: os.platform(),
    arch: os.arch(),
    cpuModel: (cpus[0]?.model ?? 'Unknown CPU').trim(),
    cpuCores: cpus.length,
    totalMemoryMb,
    freeMemoryMb: Math.round(os.freemem() / (1024 * 1024)),
    appleSilicon: os.platform() === 'darwin' && os.arch() === 'arm64',
  };
}

export async function detectGpu(scan: Omit<HardwareScan, 'gpu'>): Promise<GpuInfo | null> {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
      { timeout: 3000 }
    );
    const firstLine = stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    if (firstLine) {
      const [name, mb] = firstLine.split(',').map((s) => s.trim());
      const memoryMb = Number.parseInt(mb ?? '', 10);
      if (name && Number.isFinite(memoryMb) && memoryMb > 0) {
        return { name, memoryMb, source: 'nvidia-smi' };
      }
    }
  } catch {
    // nvidia-smi absent or no NVIDIA GPU: fall through to the Apple Silicon case.
  }

  if (scan.appleSilicon) {
    return {
      name: 'Apple Silicon GPU (unified memory)',
      memoryMb: scan.totalMemoryMb,
      source: 'apple-silicon',
    };
  }

  return null;
}

export async function scanFullHardware(): Promise<HardwareScan> {
  const scan = scanHardware();
  const gpu = await detectGpu(scan);
  return { ...scan, gpu };
}

export function effectiveMemoryMb(scan: HardwareScan): number {
  return scan.gpu?.memoryMb ?? scan.totalMemoryMb;
}

export function fitFor(scan: HardwareScan, sizeGb: number): Fit {
  const sizeMb = sizeGb * 1024;
  const effective = effectiveMemoryMb(scan);
  if (sizeMb <= effective * 0.6) return 'comfortable';
  if (sizeMb <= effective * 0.9) return 'tight';
  return 'too-large';
}

function isInstalled(installedNames: string[], catalogName: string): boolean {
  const target = catalogName.toLowerCase();
  const targetBase = target.split(':')[0];
  return installedNames.some((raw) => {
    const name = raw.toLowerCase();
    if (name === target) return true;
    if (name === `${targetBase}:latest` && !target.includes(':')) return true;
    if (target === `${name}:latest`) return true;
    return false;
  });
}

const FIT_RANK: Record<Fit, number> = { comfortable: 0, tight: 1, 'too-large': 2 };

export function recommendModels(
  scan: HardwareScan,
  installedNames: string[],
  catalog: CatalogModel[] = MODEL_CATALOG
): Recommendation[] {
  const recommendations: Recommendation[] = catalog.map((model) => {
    const fit = fitFor(scan, model.sizeGb);
    const installed = isInstalled(installedNames, model.name);
    const memoryLabel = scan.gpu
      ? `${scan.gpu.memoryMb} MB GPU memory`
      : `${scan.totalMemoryMb} MB system RAM`;
    const reason =
      fit === 'comfortable'
        ? `Fits comfortably in ${memoryLabel} (~${model.sizeGb} GB download).`
        : fit === 'tight'
          ? `Runnable but tight against ${memoryLabel}; expect slower generation and less headroom.`
          : `Needs more memory than ${memoryLabel} (${model.sizeGb} GB download).`;
    return { ...model, fit, installed, recommended: false, reason };
  });

  recommendations.sort((a, b) => {
    if (a.installed !== b.installed) return a.installed ? -1 : 1;
    if (FIT_RANK[a.fit] !== FIT_RANK[b.fit]) return FIT_RANK[a.fit] - FIT_RANK[b.fit];
    return b.quality - a.quality;
  });

  const best = recommendations.find((r) => r.fit === 'comfortable' && !r.installed);
  if (best) {
    best.recommended = true;
  } else {
    const bestAny = recommendations.find((r) => r.fit === 'comfortable');
    if (bestAny) bestAny.recommended = true;
  }

  return recommendations;
}

/** Ollama pull tags: lowercase name with optional :tag. Rejects flags/shell tricks outright. */
const MODEL_NAME_PATTERN = /^[a-z0-9]+([._-][a-z0-9]+)*(:[a-z0-9]+([._-][a-z0-9]+)*)?$/;

export function isValidOllamaModelName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 100 && MODEL_NAME_PATTERN.test(name);
}
