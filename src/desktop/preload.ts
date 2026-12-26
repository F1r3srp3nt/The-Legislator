/**
 * Preload bridge: exposes a fixed set of IPC calls to the sandboxed renderer. No Node APIs, no
 * credentials and no generic ipcRenderer access cross this boundary.
 */
import { contextBridge, ipcRenderer } from 'electron';

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('legislatorDesktop', {
  request: (method: string, path: string, body?: unknown) => invoke('api:request', method, path, body),
  requestPublic: (method: string, path: string, body?: unknown) => invoke('api:public', method, path, body),
  serverUrl: () => invoke('server:get'),
  setServerUrl: (url: string) => invoke('server:set', url),
  signInDevelopment: (email: string, passcode?: string) => invoke('auth:dev', email, passcode),
  signedIn: () => invoke('auth:signedIn'),
  signOut: () => invoke('auth:signOut'),
  setOrganization: (org: string) => invoke('org:set', org),
  organization: () => invoke('org:get'),
  saveReport: (filename: string, mime: string, content: string) => invoke('report:save', filename, mime, content),
  pickRepository: () => invoke('desktop:pick'),
  removeRoot: (dir: string) => invoke('desktop:removeRoot', dir),
  runnerStatus: () => invoke('desktop:status'),
  enableRunner: () => invoke('desktop:enable'),
  disableRunner: () => invoke('desktop:disable'),
  cancelCurrentJob: () => invoke('desktop:cancel'),
  info: () => invoke('desktop:info'),
});
