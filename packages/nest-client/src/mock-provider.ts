import { sleep } from './util.js';
import type { CapabilityProvider, ProviderResult, TaskContext } from './provider.js';

export interface MockProviderOptions {
  capabilityId?: string;
  /** Độ trễ giả lập khi execute (mặc định 20ms). */
  latencyMs?: number;
}

/**
 * Provider mẫu cho dev/test: nhận mọi file, trả về một JSON tóm tắt task.
 * KHÔNG dùng cho production — chỉ để chạy end-to-end khi chưa có tool thật.
 */
export function createMockProvider(options: MockProviderOptions = {}): CapabilityProvider {
  const capabilityId = options.capabilityId ?? 'mock.echo';
  const latencyMs = options.latencyMs ?? 20;

  return {
    capabilityId,
    contractVersion: '1.0',
    tools: [{ name: 'nesty-mock', version: '0.1.0', models: ['echo'] }],
    accepts: { input_max_mb: 25, formats: ['*'] },
    estimate: () => ({ est_wait_ms: 50, est_exec_ms: latencyMs, model_variant: 'echo' }),
    async execute(ctx: TaskContext): Promise<ProviderResult> {
      await sleep(latencyMs, ctx.signal);
      const summary = {
        echo: true,
        capability_id: ctx.capabilityId,
        task_id: ctx.taskId,
        params: ctx.params,
        inputs: ctx.inputs.map((input) => ({
          name: input.name,
          bytes: input.bytes,
          sha256: input.sha256,
        })),
      };
      const data = new TextEncoder().encode(JSON.stringify(summary, null, 2));
      return {
        output: { data, filename: 'result.json', contentType: 'application/json' },
        metrics: { provider: 'nesty-mock', input_count: ctx.inputs.length },
        selfCheck: { passed: true, details: `mock.echo: ${ctx.inputs.length} input(s)` },
      };
    },
  };
}
