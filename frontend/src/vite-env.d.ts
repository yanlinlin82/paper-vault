/// <reference types="vite/client" />

declare global {
  interface Window {
    electronAPI?: {
      platform: string;
      isElectron: boolean;
      showItemInFolder: (filePath: string) => void;
      quitApp: () => void;
    };
  }
}

export {};
