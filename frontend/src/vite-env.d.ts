/// <reference types="vite/client" />

declare global {
  interface Window {
    electronAPI?: {
      platform: string;
      isElectron: boolean;
      showItemInFolder: (filePath: string) => void;
      openFile: (filePath: string) => void;
      openFileDialog: (
        defaultPath?: string,
      ) => Promise<{ name: string; dir: string; data: string }[]>;
      quitApp: () => void;
      saveUiState: (key: string, data: unknown) => Promise<void>;
      loadUiState: (key: string) => Promise<unknown>;
    };
  }
}

export {};
