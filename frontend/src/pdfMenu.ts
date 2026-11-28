/**
 * Menu item builders for right-clicks forwarded from the PDF viewer.
 *
 * Kept separate from the React components so the action wiring can be unit
 * tested without mounting an iframe.
 */

import { isExternalHttpUrl } from "./urlSafety";

export interface PdfMenuItem {
  key: string;
  label: string;
  icon?: string;
  danger?: boolean;
  onClick: () => void;
}

export interface LinkMenuInput {
  url: string;
  internal: boolean;
  onOpenInternal: () => void;
  onOpenExternal: (url: string) => void;
  onCopy: (url: string) => void;
}

export function buildLinkMenuItems(input: LinkMenuInput): PdfMenuItem[] {
  const items: PdfMenuItem[] = [];

  if (input.internal) {
    // Jump-to-destination links only make sense inside the viewer.
    items.push({
      key: "open",
      label: "Go to Link",
      icon: "\u2197",
      onClick: input.onOpenInternal,
    });
  } else if (isExternalHttpUrl(input.url)) {
    items.push({
      key: "open",
      label: "Open Link",
      icon: "\u2197",
      onClick: () => input.onOpenExternal(input.url),
    });
  }

  // Copying is safe for any URL, including non-http schemes.
  if (input.url) {
    items.push({
      key: "copy",
      label: "Copy Link Address",
      icon: "\u29C9",
      onClick: () => input.onCopy(input.url),
    });
  }

  return items;
}

export interface TextMenuInput {
  text: string;
  onCopy: (text: string) => void;
  onHighlight: () => void;
  onSearch: (text: string) => void;
}

export function buildTextMenuItems(input: TextMenuInput): PdfMenuItem[] {
  return [
    {
      key: "copy",
      label: "Copy Text",
      icon: "\u29C9",
      onClick: () => input.onCopy(input.text),
    },
    {
      key: "highlight",
      label: "Highlight",
      icon: "\u258C",
      onClick: input.onHighlight,
    },
    {
      key: "search",
      label: "Search in PDF",
      onClick: () => input.onSearch(input.text),
    },
  ];
}

export interface ImageMenuInput {
  pageNumber: number;
  onCaptureRegion: () => void;
  onCopyImage: (pageNumber: number) => void;
  onSaveImage: (pageNumber: number) => void;
}

export function buildImageMenuItems(input: ImageMenuInput): PdfMenuItem[] {
  return [
    {
      key: "capture",
      label: "Capture Region\u2026",
      icon: "\u2316",
      onClick: input.onCaptureRegion,
    },
    {
      key: "copy",
      label: "Copy Image",
      icon: "\u29C9",
      onClick: () => input.onCopyImage(input.pageNumber),
    },
    {
      key: "save",
      label: "Save Image As\u2026",
      icon: "\u21E9",
      onClick: () => input.onSaveImage(input.pageNumber),
    },
  ];
}
