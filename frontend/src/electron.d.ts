/** Metadata extracted from an article page by the Electron browser window. */
export interface BrowserPageMetadata {
  title: string;
  doi: string;
  authors: string[];
  journal: string;
  date: string;
  year: string;
  publisher: string;
  abstract: string;
  volume: string;
  issue: string;
  pages: string;
  keywords: string[];
  url: string;
}

export interface BrowserWindowResult {
  success: true;
  metadata: BrowserPageMetadata;
}

export interface BrowserWindowError {
  success: false;
  error: string;
}

export type BrowserWindowResponse = BrowserWindowResult | BrowserWindowError;

export interface ElectronAPI {
  platform: string;
  isElectron: true;
  apiUrl: string;
  showItemInFolder(filePath: string): void;
  openFile(filePath: string): void;
  openFileDialog(defaultPath?: string): Promise<{ name: string; dir: string; data: string }[]>;
  openFolderDialog(defaultPath?: string): Promise<string | null>;
  quitApp(): void;
  saveUiState(key: string, data: unknown): Promise<boolean>;
  loadUiState(key: string): Promise<unknown>;

  /** Open a browser window for the user to pass CAPTCHA/bot checks
   *  and navigate to the article page. Returns extracted metadata. */
  openBrowserWindow(url: string): Promise<BrowserWindowResponse>;
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}
