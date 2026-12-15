import { useCallback, useEffect, useState } from "react";
import { fetchLabels } from "./api";

/**
 * Label styling maps used by the paper list.
 *
 * - ``labelColors``: label name → badge/dot palette name (``label_colors``).
 * - ``labelTextColors``: label name → row-text palette name
 *   (``label_text_colors``), which makes a paper's row text take that colour.
 *
 * Both come from ``GET /api/labels``; the maps are fetched once and refreshed
 * through ``refreshLabelStyles`` whenever labels change (``handleRefreshAll``
 * in App.tsx).
 */
export function useLabelStyles(): {
  labelColors: Record<string, string>;
  labelTextColors: Record<string, string>;
  refreshLabelStyles: () => Promise<void>;
} {
  const [labelColors, setLabelColors] = useState<Record<string, string>>({});
  const [labelTextColors, setLabelTextColors] = useState<
    Record<string, string>
  >({});

  const refreshLabelStyles = useCallback(async (): Promise<void> => {
    try {
      const labels = await fetchLabels();
      const colors: Record<string, string> = {};
      const textColors: Record<string, string> = {};
      for (const label of labels) {
        if (label.color) colors[label.name] = label.color;
        if (label.text_color) textColors[label.name] = label.text_color;
      }
      setLabelColors(colors);
      setLabelTextColors(textColors);
    } catch {
      // Keep the previous maps: a failed fetch must not strip row colours.
    }
  }, []);

  useEffect(() => {
    void refreshLabelStyles();
  }, [refreshLabelStyles]);

  return { labelColors, labelTextColors, refreshLabelStyles };
}
