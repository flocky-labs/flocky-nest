import os from 'node:os';
import type { HardwareManifest } from '@nesty/protocol';

/** Dò phần cứng cơ bản từ OS để khai báo trong `hello` (doc 07 §2). */
export function detectHardware(nestName: string, maxConcurrentTasks: number): HardwareManifest {
  const cpus = os.cpus();
  return {
    nest_name: nestName,
    os: `${os.platform()} ${os.release()}, ${os.arch()}`,
    cpu: {
      model: cpus[0]?.model.trim() ?? 'unknown',
      cores: cpus.length,
    },
    gpu: { present: false, model: null, vram_gb: null },
    ram_gb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    max_concurrent_tasks: maxConcurrentTasks,
    availability: { always: true },
  };
}
