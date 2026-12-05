/// <reference types="vite/client" />

declare global {
  interface Window {
    electronAPI?: {
      platform: string;
      isElectron: boolean;
      apiUrl: string;
      apiToken?: string;
      scaleFactor: number;
      showItemInFolder: (filePath: string) => void;
      openFile: (filePath: string) => void;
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
