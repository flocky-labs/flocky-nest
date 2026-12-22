import { contextBridge, ipcRenderer } from 'electron';
import type { ProvisionResult } from '@nesty/nest-client';
import type { ConnectRequest, DesktopState, NestyBridge } from '../shared/types.js';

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
  provision: (request: { apiKey: string; name: string }) =>
    ipcRenderer.invoke('nesty:provision', request) as Promise<ProvisionResult>,
};

contextBridge.exposeInMainWorld('nesty', bridge);
