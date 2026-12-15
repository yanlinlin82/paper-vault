import { useCallback, useRef, useState } from "react";
import { runManualRefresh } from "./manualRefresh";
import type {
  ManualRefreshActions,
  ManualRefreshSnapshot,
} from "./manualRefresh";
import type { View } from "./urlState";

export interface ManualRefreshFlatInput extends ManualRefreshActions {
  view: View;
  currentPage: number;
  selectedKey: string | null;
  checkedKeys: Set<string>;
  onSelectionChange: (
    selectedKey: string | null,
    checkedKeys: Set<string>,
  ) => void;
}

export interface ManualRefreshNestedInput {
  snapshot: ManualRefreshSnapshot;
  actions: ManualRefreshActions;
  onSelectionChange: (
    selectedKey: string | null,
    checkedKeys: Set<string>,
  ) => void;
}

export type UseManualRefreshInput =
  | ManualRefreshFlatInput
  | ManualRefreshNestedInput;

function splitInput(input: UseManualRefreshInput): {
  snapshot: ManualRefreshSnapshot;
  actions: ManualRefreshActions;
  onSelectionChange?: (
    selectedKey: string | null,
    checkedKeys: Set<string>,
  ) => void;
} {
  if ("snapshot" in input && "actions" in input) {
    return {
      snapshot: input.snapshot,
      actions: input.actions,
      onSelectionChange: input.onSelectionChange,
    };
  }
  const {
    view,
    currentPage,
    selectedKey,
    checkedKeys,
    onSelectionChange,
    ...actions
  } = input;
  return {
    snapshot: { view, currentPage, selectedKey, checkedKeys },
    actions,
    onSelectionChange,
  };
}

/**
 * Manual refresh state: owns the busy flag and runs the refresh orchestration
 * with the latest snapshot/actions. The returned `refresh` callback has a
 * stable identity so it is safe in button props and effect dependencies.
 */
export function useManualRefresh(input: UseManualRefreshInput): {
  refreshing: boolean;
  refresh: () => Promise<void>;
} {
  const [refreshing, setRefreshing] = useState(false);
  const inputRef = useRef(input);
  inputRef.current = input;

  const refresh = useCallback(async () => {
    const { snapshot, actions, onSelectionChange } = splitInput(
      inputRef.current,
    );
    setRefreshing(true);
    try {
      const outcome = await runManualRefresh(snapshot, actions);
      onSelectionChange?.(outcome.selectedKey, outcome.checkedKeys);
    } catch (e) {
      // Never leave the button stuck disabled if an unexpected error escapes.
      console.error("Manual refresh failed:", e);
    } finally {
      setRefreshing(false);
    }
  }, []);

  return { refreshing, refresh };
}
