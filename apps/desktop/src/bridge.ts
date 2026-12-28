import type { ClientSnapshot, LogEntry } from '@nesty/nest-client';
import type { CapabilityDeclaration } from '@nesty/protocol';
import { PROVIDER_CATALOG } from '../shared/catalog.js';
import { BUILD_HUB_URL } from './hub-config.js';
import type {
  ConnectRequest,
  DesktopState,
  EarningsReport,
  EarningsByPipeline,
  EarningsDaily,
  JobsPage,
  NestJobRow,
  NestyBridge,
} from '../shared/types.js';

declare global {
  interface Window {
    nesty?: NestyBridge;
  }
}

function declarationFor(id: string): CapabilityDeclaration | null {
  if (id === 'mock.echo') {
    return {
      capability_id: 'mock.echo',
      contract_version: '1.0',
      tools: [{ name: 'nesty-mock', version: '0.2.0', models: ['echo'] }],
      accepts: { input_max_mb: 25, formats: ['*'] },
    };
  }
  return null;
}

/**
 * Bridge mô phỏng cho `npm run dev` (mở bằng trình duyệt, không có Electron).
 * Dữ liệu dưới đây là mẫu để xem giao diện — không phải kết nối thật.
 */
function createDemoState(): DesktopState {
  const now = Date.now();
  const snapshot: ClientSnapshot = {
    hubUrl: BUILD_HUB_URL,
    name: 'Nest-Demo-01',
    state: 'online',
    sessionId: 'f3a9c2e1',
    maxConcurrentTasks: 3,
    activeSlots: 1,
    capabilities: [declarationFor('mock.echo')].filter(
      (c): c is CapabilityDeclaration => c !== null,
    ),
    activeTasks: [
      {
        taskId: 't_01HZY4M2',
        phase: 'executing',
        title: 'Sample file summary',
        capabilityId: 'mock.echo',
        updatedAt: now - 1400,
      },
    ],
    recentTasks: [
      {
        taskId: 't_01HZW8K1',
        phase: 'settled',
        title: 'Sample file summary',
        capabilityId: 'mock.echo',
        outcome: 'accepted',
        updatedAt: now - 52_000,
      },
      {
        taskId: 't_01HZV2P7',
        phase: 'settled',
        title: 'Sample file summary',
        capabilityId: 'mock.echo',
        outcome: 'rejected',
        updatedAt: now - 118_000,
      },
      {
        taskId: 't_01HZT9R4',
        phase: 'aborted',
        title: 'Sample file summary',
        capabilityId: 'mock.echo',
        error: 'cancelled: client_cancelled',
        updatedAt: now - 201_000,
      },
    ],
    lastPongAt: now - 3200,
  };

  const logs: LogEntry[] = [
    {
      at: now - 240_000,
      level: 'info',
      event: 'connected',
      message: 'connected to hub — session f3a9c2e1',
    },
    {
      at: now - 201_000,
      level: 'info',
      event: 'task_cancelled',
      message: 'hub cancelled t_01HZT9R4: client_cancelled',
    },
    {
      at: now - 118_000,
      level: 'info',
      event: 'task_settled',
      message: 't_01HZV2P7: rejected',
    },
    {
      at: now - 52_000,
      level: 'info',
      event: 'task_settled',
      message: 't_01HZW8K1: accepted',
    },
    {
      at: now - 9000,
      level: 'info',
      event: 'bid_sent',
      message: 'bid t_01HZY4M2 (mock.echo)',
    },
    {
      at: now - 7600,
      level: 'info',
      event: 'task_assigned',
      message: 'assigned t_01HZY4M2',
    },
    {
      at: now - 1400,
      level: 'info',
      event: 'result_ready',
      message: 'submitted result t_01HZY4M2 — 412 bytes',
    },
  ];

  return {
    config: {
      hubUrl: snapshot.hubUrl,
      name: snapshot.name,
      slots: 3,
      enabledProviders: ['mock.echo'],
      hasToken: true,
    },
    snapshot,
    logs,
    credits: { tasksAccepted: 1, creditsEarned: 10, updatedAt: now - 52_000 },
    availableProviders: PROVIDER_CATALOG,
    notice: 'You are viewing the UI mock — run inside Electron to connect to a real hub.',
  };
}

function createDemoBridge(): NestyBridge {
  let state = createDemoState();
  const listeners = new Set<(next: DesktopState) => void>();
  const emit = () => {
    const copy = structuredClone(state);
    for (const listener of listeners) listener(copy);
  };
  const log = (level: LogEntry['level'], event: string, message: string) => {
    state.logs = [...state.logs.slice(-299), { at: Date.now(), level, event, message }];
  };

  return {
    async getState() {
      return structuredClone(state);
    },
    onState(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async getTheme() {
      return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    },
    onThemeChanged(listener) {
      const mq = matchMedia('(prefers-color-scheme: dark)');
      const wrapped = () => listener(mq.matches ? 'dark' : 'light');
      mq.addEventListener('change', wrapped);
      return () => mq.removeEventListener('change', wrapped);
    },
    async connect(request: ConnectRequest) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      const capabilities = request.enabledProviders
        .map(declarationFor)
        .filter((c): c is CapabilityDeclaration => c !== null);
      state = {
        ...state,
        config: {
          hubUrl: BUILD_HUB_URL,
          name: request.name,
          slots: request.slots,
          enabledProviders: request.enabledProviders,
          hasToken: true,
        },
        snapshot: {
          hubUrl: BUILD_HUB_URL,
          name: request.name,
          state: 'online',
          sessionId: Math.random().toString(16).slice(2, 10),
          maxConcurrentTasks: request.slots,
          activeSlots: 0,
          capabilities,
          activeTasks: [],
          recentTasks: [],
          lastPongAt: Date.now(),
        },
        logs: [],
      };
      log('info', 'connected', `connected to hub (mock) — ${BUILD_HUB_URL}`);
      emit();
    },
    async disconnect() {
      if (state.snapshot) {
        state.snapshot = {
          ...state.snapshot,
          state: 'stopped',
          sessionId: null,
          activeTasks: [],
          activeSlots: 0,
        };
      }
      log('info', 'stopped', 'Disconnected (mock)');
      emit();
    },
    async setProvider(id: string, enabled: boolean) {
      const set = new Set(state.config.enabledProviders);
      if (enabled) set.add(id);
      else set.delete(id);
      state.config = { ...state.config, enabledProviders: [...set] };
      if (state.snapshot) {
        const capabilities = [...set]
          .map(declarationFor)
          .filter((c): c is CapabilityDeclaration => c !== null);
        state.snapshot = { ...state.snapshot, capabilities };
      }
      log('info', 'capability_update', `${enabled ? 'enabled' : 'disabled'} ${id} (mock)`);
      emit();
    },
    async provision() {
      throw new Error('Provisioning is only available in the desktop app (Electron) — the mock bridge does not support it.');
    },
    async getEarnings() {
      // Dữ liệu mẫu đúng shape GET /nests/me/earnings (doc 11 §9.4) — chỉ để xem UI.
      const today = new Date();
      const daily: EarningsDaily[] = Array.from({ length: 14 }, (_, i) => {
        const d = new Date(today);
        d.setDate(d.getDate() - (13 - i));
        const date = d.toISOString().slice(0, 10);
        // P1/P2 riêng — đúng shape daily[].by_pipeline của hub (wave 15).
        const split: Array<[number, number]> = [
          [0, 0], [0, 0], [10, 0], [0, 0], [0, 0], [15, 5], [0, 0],
          [0, 0], [10, 0], [0, 0], [10, 15], [0, 0], [10, 0], [5, 0],
        ];
        const [p1, p2] = split[i] ?? [0, 0];
        const earned = p1 + p2;
        const byPipeline: EarningsByPipeline[] = [];
        if (p1 > 0) byPipeline.push({ capability_id: 'bg_remove', earned: p1, jobs: Math.round(p1 / 10) });
        if (p2 > 0) byPipeline.push({ capability_id: 'upscale_4x', earned: p2, jobs: Math.round(p2 / 25) });
        return {
          date,
          earned,
          jobs: p1 > 0 || p2 > 0 ? (Math.round(p1 / 10) + Math.round(p2 / 25)) : 0,
          by_pipeline: byPipeline,
        };
      });
      const report: EarningsReport = {
        totals: { earned_all_time: 80, earned_7d: 50, jobs_completed: 6, jobs_failed: 1 },
        by_pipeline: [
          { capability_id: 'bg_remove', earned: 60, jobs: 6 },
          { capability_id: 'upscale_2x', earned: 5, jobs: 1 },
          { capability_id: 'upscale_4x', earned: 20, jobs: 1 },
        ],
        daily,
        balance: { available: 80, pending: 0 },
        payout_history: [],
      };
      return { ok: true, report, error: null };
    },
    async getJobs(cursor) {
      // Sample đúng shape GET /nests/me/jobs (wave 15) — 2 trang để xem Load more.
      const now = Date.now();
      const page1: NestJobRow[] = [
        // Newest first (hub thứ tự) — in-flight trước, chưa có settled_at_ms.
        ['t_01JDEMO0K', 'upscale_2x', 'Menu board 2× for the cafe', 'created', 'queued', 15, 0, now - 20_000, null],
        ['t_01JDEMO0F', 'bg_remove', 'Portrait subject cut', 'executing', 'running', 10, 0, now - 40_000, null],
        ['t_01JDEMO0A', 'bg_remove', 'Cut out the product shot', 'completed', 'done', 10, 8, now - 3_600_000, now - 3_500_000],
        ['t_01JDEMO0B', 'upscale_4x', 'Enlarge the banner 4×', 'completed', 'done', 25, 20, now - 7_200_000, now - 7_100_000],
        ['t_01JDEMO0C', 'bg_remove', 'Clean scan background', 'failed', 'failed', 10, 0, now - 26_000_000, now - 25_900_000],
        ['t_01JDEMO0D', 'upscale_2x', 'Poster 2× for print', 'completed', 'done', 15, 12, now - 52_000_000, now - 51_900_000],
        ['t_01JDEMO0E', 'bg_remove', 'Avatar cutout batch 1', 'completed', 'done', 10, 8, now - 90_000_000, now - 89_900_000],
      ].map(([taskId, capabilityId, title, status, state, price, reward, created, settled]) => ({
        task_id: taskId as string,
        capability_id: capabilityId as string,
        title: title as string,
        status: status as string,
        state: state as NestJobRow['state'],
        nest_id: 'nest_demo01',
        price_credits: price as number,
        reward_credits: reward as number,
        created_at_ms: created as number,
        settled_at_ms: settled as number | null,
      }));
      const page2: NestJobRow[] = ([
        ['t_01JDEMO0G', 'bg_remove', 'Cutout for the shop grid', 'completed', 'done', 10, 8, now - 120_000_000, now - 119_900_000],
        ['t_01JDEMO0H', 'upscale_2x', 'Icon set 2×', 'completed', 'done', 15, 12, now - 150_000_000, now - 149_900_000],
        ['t_01JDEMO0I', 'bg_remove', 'Profile photo clean-up', 'completed', 'done', 10, 8, now - 180_000_000, now - 179_900_000],
        ['t_01JDEMO0J', 'bg_remove', 'Hero image subject cut', 'completed', 'done', 10, 8, now - 210_000_000, now - 209_900_000],
      ] as Array<[string, string, string, string, string, number, number, number, number | null]>).map(
        ([taskId, capabilityId, title, status, state, price, reward, created, settled]) => ({
          task_id: taskId,
          capability_id: capabilityId,
          title,
          status,
          state: state as NestJobRow['state'],
          nest_id: 'nest_demo01',
          price_credits: price,
          reward_credits: reward,
          created_at_ms: created,
          settled_at_ms: settled,
        }),
      );
      return { ok: true, page: { jobs: cursor ? page2 : page1, next_cursor: cursor ? null : 't_01JDEMO0E' }, error: null };
    },
    async getAppVersion() {
      return '0.2.0 (demo)';
    },
  };
}

const demoBridge = createDemoBridge();

export function getBridge(): NestyBridge {
  return window.nesty ?? demoBridge;
}

export function isDesktop(): boolean {
  return Boolean(window.nesty);
}
