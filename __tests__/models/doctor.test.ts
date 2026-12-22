import { describe, it, expect } from 'vitest';

import { GET as doctorGET } from '@/app/api/models/doctor/route';
import { POST as pullPOST } from '@/app/api/models/pull/route';
import {
  fitFor,
  isValidOllamaModelName,
  recommendModels,
  type HardwareScan,
} from '@/lib/models/doctor';

function fakeScan(overrides: Partial<HardwareScan> = {}): HardwareScan {
  return {
    platform: 'linux',
    arch: 'x64',
    cpuModel: 'Test CPU',
    cpuCores: 8,
    totalMemoryMb: 16384,
    freeMemoryMb: 8192,
    appleSilicon: false,
    gpu: null,
    ...overrides,
  };
}

describe('Model Doctor fit logic', () => {
  it('marks small models comfortable and huge ones too-large on 16 GB RAM', () => {
    const scan = fakeScan();
    expect(fitFor(scan, 2.0)).toBe('comfortable');
    expect(fitFor(scan, 40)).toBe('too-large');
  });

  it('uses GPU VRAM as the effective budget when a GPU is present', () => {
    const scan = fakeScan({
      totalMemoryMb: 32768,
      gpu: { name: 'Test GPU', memoryMb: 8192, source: 'nvidia-smi' },
    });
    expect(fitFor(scan, 4.7)).toBe('comfortable');
    expect(fitFor(scan, 9.0)).toBe('too-large');
  });

  it('classifies borderline sizes as tight', () => {
    const scan = fakeScan({ totalMemoryMb: 8192 });
    // 6 GB against 8 GB: above 60% but within 90%.
    expect(fitFor(scan, 6)).toBe('tight');
  });

  it('flags exactly one comfortable, not-installed model as recommended', () => {
    const scan = fakeScan();
    const recs = recommendModels(scan, ['llama3.2:3b']);
    const recommended = recs.filter((r) => r.recommended);
    expect(recommended).toHaveLength(1);
    expect(recommended[0].fit).toBe('comfortable');
    expect(recommended[0].installed).toBe(false);
  });

  it('detects installed models by exact tag without conflating sibling tags', () => {
    const scan = fakeScan();
    const recs = recommendModels(scan, ['llama3.2:3b', 'llama3.2:latest']);
    expect(recs.find((r) => r.name === 'llama3.2:3b')?.installed).toBe(true);
    expect(recs.find((r) => r.name === 'llama3.2:1b')?.installed).toBe(false);
  });

  it('matches an untagged catalog entry against an installed :latest name', () => {
    const catalog = [{ name: 'mistral', sizeGb: 4.1, quality: 7, specialty: 'test' }];
    const recs = recommendModels(fakeScan(), ['mistral:latest'], catalog);
    expect(recs[0].installed).toBe(true);
  });

  it('sorts installed models first', () => {
    const recs = recommendModels(fakeScan(), ['qwen2.5-coder:7b']);
    expect(recs[0].name).toBe('qwen2.5-coder:7b');
    expect(recs[0].installed).toBe(true);
  });
});

describe('Ollama model name validation', () => {
  it('accepts normal pull tags', () => {
    expect(isValidOllamaModelName('llama3.2:3b')).toBe(true);
    expect(isValidOllamaModelName('qwen2.5-coder:7b')).toBe(true);
    expect(isValidOllamaModelName('mistral')).toBe(true);
  });

  it('rejects traversal, flags, and shell metacharacters', () => {
    expect(isValidOllamaModelName('../etc/passwd')).toBe(false);
    expect(isValidOllamaModelName('-flag')).toBe(false);
    expect(isValidOllamaModelName('model; rm -rf /')).toBe(false);
    expect(isValidOllamaModelName('')).toBe(false);
    expect(isValidOllamaModelName(42)).toBe(false);
  });
});

describe('Model Doctor routes', () => {
  it('GET /api/models/doctor returns a scan and recommendations even without Ollama', async () => {
    const response = await doctorGET();
    expect(response.status).toBe(200);

    const data = await response.json();
    expect(data.hardware.cpuCores).toBeGreaterThan(0);
    expect(data.hardware.totalMemoryMb).toBeGreaterThan(0);
    expect(Array.isArray(data.recommendations)).toBe(true);
    expect(data.recommendations.length).toBeGreaterThan(0);
    expect(data.ollama).toHaveProperty('reachable');
  });

  it('POST /api/models/pull rejects invalid model names before any network call', async () => {
    for (const model of ['', '../etc/passwd', 'a;id', '-x']) {
      const response = await pullPOST(
        new Request('http://localhost:3000/api/models/pull', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model }),
        })
      );
      expect(response.status).toBe(400);
    }
  });
});
