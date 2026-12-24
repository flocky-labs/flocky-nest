import type { ClientSnapshot, LogEntry } from '@nesty/nest-client';
import type { CapabilityDeclaration } from '@nesty/protocol';
import { PROVIDER_CATALOG } from '../shared/catalog.js';
import type { ConnectRequest, DesktopState, NestyBridge } from '../shared/types.js';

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
      tools: [{ name: 'nesty-mock', version: '0.1.0', models: ['echo'] }],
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
    hubUrl: 'ws://127.0.0.1:8080/nest/ws',
    name: 'Nest-Triệu-Tứ-01',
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
    async connect(request: ConnectRequest) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      const capabilities = request.enabledProviders
        .map(declarationFor)
        .filter((c): c is CapabilityDeclaration => c !== null);
      state = {
        ...state,
        config: {
          hubUrl: request.hubUrl,
          name: request.name,
          slots: request.slots,
          enabledProviders: request.enabledProviders,
          hasToken: true,
        },
        snapshot: {
          hubUrl: request.hubUrl,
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
      log('info', 'connected', `connected to hub (mock) — ${request.hubUrl}`);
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
  };
}

const demoBridge = createDemoBridge();

export function getBridge(): NestyBridge {
  return window.nesty ?? demoBridge;
}

export function isDesktop(): boolean {
  return Boolean(window.nesty);
}
