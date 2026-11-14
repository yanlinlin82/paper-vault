import { useEffect, useState } from "react";

import { fetchFileUrl } from "./api";

/**
 * Resolve a short-lived URL for a file.
 *
 * Returns `null` until the signed URL is available (and for an empty target).
 * The effect re-runs whenever the paper or filename changes, and discards a
 * stale response.
 */
export function useFileUrl(
  key: string | null | undefined,
  filename: string | null | undefined,
): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setUrl(null);
    if (!key || !filename) {
      return;
    }

    fetchFileUrl(key, filename)
      .then((next) => {
        if (!cancelled) setUrl(next);
      })
      .catch(() => {
        if (!cancelled) setUrl(null);
      });

    return () => {
      cancelled = true;
    };
  }, [key, filename]);

  return url;
}
