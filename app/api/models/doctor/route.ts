import { NextResponse } from 'next/server';

import { recommendModels, scanFullHardware } from '@/lib/models/doctor';
import { providerManager } from '@/lib/providers';

export async function GET() {
  try {
    const hardware = await scanFullHardware();

    let ollamaReachable = false;
    let installedModels: string[] = [];
    const ollama = providerManager.getProvider('ollama');
    if (ollama) {
      ollamaReachable = await ollama.detect().catch(() => false);
      if (ollamaReachable) {
        installedModels = await ollama
          .listModels()
          .then((models) => models.map((m) => m.id))
          .catch(() => []);
      }
    }

    return NextResponse.json({
      hardware,
      ollama: { reachable: ollamaReachable, installedModels },
      recommendations: recommendModels(hardware, installedModels),
      generatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Error running model doctor:', error);
    return NextResponse.json({ error: 'Failed to scan hardware' }, { status: 500 });
  }
}
