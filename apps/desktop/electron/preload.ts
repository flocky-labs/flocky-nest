import { contextBridge, ipcRenderer } from 'electron';
import type { ProvisionResult } from '@nesty/nest-client';
import type { ConnectRequest, DesktopState, EarningsResult, JobsResult, NestyBridge, ProvisionRequest, ThemeName } from '../shared/types.js';

const bridge: NestyBridge = {
  getState: () => ipcRenderer.invoke('nesty:get-state') as Promise<DesktopState>,
  onState: (listener) => {
    const wrapped = (_event: unknown, state: DesktopState) => listener(state);
    ipcRenderer.on('nesty:state', wrapped);
    return () => {
      ipcRenderer.removeListener('nesty:state', wrapped);
    };
  },
  connect: (request: ConnectRequest) => ipcRenderer.invoke('nesty:connect', request) as Promise<void>,
  disconnect: () => ipcRenderer.invoke('nesty:disconnect') as Promise<void>,
  setProvider: (id: string, enabled: boolean) =>
    ipcRenderer.invoke('nesty:set-provider', id, enabled) as Promise<void>,
  provision: (request: ProvisionRequest) =>
    ipcRenderer.invoke('nesty:provision', request) as Promise<ProvisionResult>,
  getEarnings: () => ipcRenderer.invoke('nesty:get-earnings') as Promise<EarningsResult>,
  getJobs: (cursor: string | null) =>
    ipcRenderer.invoke('nesty:get-jobs', cursor) as Promise<JobsResult>,
  getAppVersion: () => ipcRenderer.invoke('nesty:get-version') as Promise<string>,
  getTheme: () => ipcRenderer.invoke('nesty:get-theme') as Promise<ThemeName>,
  onThemeChanged: (listener: (theme: ThemeName) => void) => {
    const wrapped = (_event: unknown, theme: ThemeName) => listener(theme);
    ipcRenderer.on('nesty:theme', wrapped);
    return () => {
      ipcRenderer.removeListener('nesty:theme', wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('nesty', bridge);
