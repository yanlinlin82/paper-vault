/// <reference types="vite/client" />

import type { AgentSessionSummary, AgentStatus } from "./useAgentSession";

/** Bridge to the in-app agent child process (electron/preload.js). */
export interface AgentBridge {
  start: () => Promise<AgentStatus | null>;
  status: () => Promise<AgentStatus | null>;
  prompt: (text: string) => Promise<boolean>;
  abort: () => Promise<boolean>;
  respondApproval: (id: string, confirmed: boolean) => Promise<boolean>;
  newSession: () => Promise<AgentStatus | null>;
  messages: () => Promise<unknown[]>;
  sessions: () => Promise<AgentSessionSummary[]>;
  openSession: (
    sessionPath: string,
  ) => Promise<
    | { messages: unknown[]; sessionId?: string }
    | { error: string }
    | null
  >;
  stop: () => Promise<boolean>;
  onRecord: (
    callback: (record: Record<string, unknown>) => void,
  ) => () => void;
  onStatus: (callback: (status: AgentStatus) => void) => () => void;
}

declare global {
  interface Window {
    electronAPI?: {
      platform: string;
      isElectron: boolean;
      apiUrl: string;
      apiToken?: string;
      scaleFactor: number;
      agent?: AgentBridge;
      showItemInFolder: (filePath: string) => void;
      openFile: (filePath: string) => void;
      openFolder: (folderPath: string) => void;
      openFileDialog: (
        defaultPath?: string,
      ) => Promise<{ name: string; dir: string; data: string }[]>;
      openFolderDialog: (defaultPath?: string) => Promise<string | null>;
      openAuthWindow: (
        url: string,
      ) => Promise<
        {
          name: string;
          value: string;
          domain?: string;
          path?: string;
          secure?: boolean;
        }[]
      >;
      quitApp: () => void;
      captureWindow?: () => Promise<{
        mime: string;
        data_base64: string;
        width: number;
        height: number;
      } | null>;
      focusWindow?: () => Promise<boolean>;
      saveUiState: (key: string, data: unknown) => Promise<void>;
      loadUiState: (key: string) => Promise<unknown>;
      getExtensionInfo?: () => Promise<{
        token: string;
        apiUrl: string;
        installDir: string;
        installed: boolean;
        ports: number[];
      } | null>;
      installExtension?: () => Promise<{
        ok: boolean;
        path: string;
        error?: string;
      }>;
      onCloseActiveTab?: (callback: () => void) => () => void;
      onBackendExited?: (
        callback: (info: { code: number | null; signal: string | null }) => void,
      ) => () => void;
    };
  }
}

export {};
