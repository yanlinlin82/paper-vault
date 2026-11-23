import { useCallback, useState } from "react";

import { translateInboxAbstract, translateInboxTitle } from "./api";
import type { InboxEntry } from "./types";

/** Fields the translation calls write back onto an entry. */
export interface EntryTranslationPatch {
  translated_title?: string;
  translated_abstract?: string;
}

export interface InboxTranslationDeps {
  /** Patch the inbox entry list. */
  updateEntry: (id: number, patch: EntryTranslationPatch) => void;
  /** Patch the entry shown in the detail dialog, if it is that entry. */
  updateDetailEntry: (id: number, patch: EntryTranslationPatch) => void;
}

export interface InboxTranslation {
  translatingIds: Set<number>;
  pendingTranslateIds: Set<number>;
  translatingError: Record<number, string>;
  abstractTranslatingId: number | null;
  abstractTranslatingError: string | null;
  translateTitle: (entry: InboxEntry) => Promise<void>;
  reTranslateTitle: (entry: InboxEntry) => Promise<void>;
  dismissTitleError: (id: number) => void;
  translateAbstract: (entry: InboxEntry) => Promise<void>;
  reTranslateAbstract: (entry: InboxEntry) => Promise<void>;
  dismissAbstractError: () => void;
  /** Translate the titles of *entries*, at most three requests at a time. */
  translateMany: (entries: InboxEntry[]) => Promise<void>;
}

/** Concurrency limit for the bulk title translation. */
export const TRANSLATE_CONCURRENCY = 3;

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : "Translation failed";
}

/**
 * Title and abstract translation for the inbox, including the per-entry
 * progress and error state the list and the detail dialog render.
 *
 * The hook owns the async bookkeeping; where a finished translation is stored
 * stays with the caller, which passes `updateEntry`/`updateDetailEntry`.
 */
export function useInboxTranslation({
  updateEntry,
  updateDetailEntry,
}: InboxTranslationDeps): InboxTranslation {
  const [translatingIds, setTranslatingIds] = useState<Set<number>>(new Set());
  const [pendingTranslateIds, setPendingTranslateIds] = useState<Set<number>>(
    new Set(),
  );
  const [translatingError, setTranslatingError] = useState<
    Record<number, string>
  >({});
  // Abstract translation runs one entry at a time and only in the detail view.
  const [abstractTranslatingId, setAbstractTranslatingId] = useState<
    number | null
  >(null);
  const [abstractTranslatingError, setAbstractTranslatingError] = useState<
    string | null
  >(null);

  const translateTitle = useCallback(
    async (entry: InboxEntry) => {
      setTranslatingIds((prev) => new Set(prev).add(entry.id));
      setTranslatingError((prev) => {
        const next = { ...prev };
        delete next[entry.id];
        return next;
      });

      try {
        const result = await translateInboxTitle(entry.id, entry.title);
        updateEntry(entry.id, { translated_title: result.translated_title });
      } catch (err) {
        setTranslatingError((prev) => ({
          ...prev,
          [entry.id]: messageOf(err),
        }));
      } finally {
        setTranslatingIds((prev) => {
          const next = new Set(prev);
          next.delete(entry.id);
          return next;
        });
      }
    },
    [updateEntry],
  );

  const reTranslateTitle = useCallback(
    async (entry: InboxEntry) => {
      updateEntry(entry.id, { translated_title: "" });
      await translateTitle(entry);
    },
    [updateEntry, translateTitle],
  );

  const dismissTitleError = useCallback((id: number) => {
    setTranslatingError((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const translateAbstract = useCallback(
    async (entry: InboxEntry) => {
      if (entry.translated_abstract) return;

      setAbstractTranslatingId(entry.id);
      setAbstractTranslatingError(null);
      try {
        const result = await translateInboxAbstract(entry.id, entry.abstract);
        updateEntry(entry.id, { translated_abstract: result.translated_abstract });
        // The dialog renders its own copy of the entry, so patch it too or the
        // result would only appear after reopening it.
        updateDetailEntry(entry.id, {
          translated_abstract: result.translated_abstract,
        });
      } catch (err) {
        setAbstractTranslatingError(messageOf(err));
      } finally {
        setAbstractTranslatingId(null);
      }
    },
    [updateEntry, updateDetailEntry],
  );

  const reTranslateAbstract = useCallback(
    async (entry: InboxEntry) => {
      updateEntry(entry.id, { translated_abstract: "" });
      updateDetailEntry(entry.id, { translated_abstract: "" });
      setAbstractTranslatingError(null);
      // Clear the field on the copy handed to translateAbstract, otherwise its
      // "already translated" guard would skip the work.
      await translateAbstract({ ...entry, translated_abstract: "" });
    },
    [updateEntry, updateDetailEntry, translateAbstract],
  );

  const dismissAbstractError = useCallback(() => {
    setAbstractTranslatingError(null);
  }, []);

  const translateMany = useCallback(
    async (entries: InboxEntry[]) => {
      const toTranslate = entries.filter((e) => !e.translated_title);
      if (toTranslate.length === 0) return;

      // Mark every entry as waiting up front, then clear each id as its chunk
      // starts so the list shows what is actually in flight.
      setPendingTranslateIds(new Set(toTranslate.map((e) => e.id)));
      for (let i = 0; i < toTranslate.length; i += TRANSLATE_CONCURRENCY) {
        const chunk = toTranslate.slice(i, i + TRANSLATE_CONCURRENCY);
        setPendingTranslateIds((prev) => {
          const next = new Set(prev);
          for (const e of chunk) next.delete(e.id);
          return next;
        });
        await Promise.all(chunk.map((entry) => translateTitle(entry)));
      }
    },
    [translateTitle],
  );

  return {
    translatingIds,
    pendingTranslateIds,
    translatingError,
    abstractTranslatingId,
    abstractTranslatingError,
    translateTitle,
    reTranslateTitle,
    dismissTitleError,
    translateAbstract,
    reTranslateAbstract,
    dismissAbstractError,
    translateMany,
  };
}
