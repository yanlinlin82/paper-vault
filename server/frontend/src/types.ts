export interface Paper {
  key: string;
  entry_type: string;
  title?: string;
  author?: string;
  year?: string;
  journal?: string;
  doi?: string;
  url?: string;
  volume?: string;
  number?: string;
  pages?: string;
  publisher?: string;
  abstract?: string;
  raw_bib: string;
  attachments: Attachment[];
}

export interface Attachment {
  name: string;
  size: number;
}

export interface Stats {
  total: number;
  by_type: Record<string, number>;
  by_year: Record<string, number>;
}
