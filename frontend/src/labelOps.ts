/**
 * Compute the label set after a batch of add/remove requests.
 *
 * The backend applies each request independently, so a partial failure leaves
 * some changes saved.  Reflecting only the fulfilled operations keeps the UI
 * in step with disk instead of rolling everything back (or nothing).
 */
export function labelsAfterOps(
  currentLabels: string[],
  toAdd: string[],
  toRemove: string[],
  fulfilled: boolean[],
): string[] {
  const desired = new Set(currentLabels);

  toAdd.forEach((label, index) => {
    if (fulfilled[index]) desired.add(label);
  });
  toRemove.forEach((label, index) => {
    if (fulfilled[toAdd.length + index]) desired.delete(label);
  });

  return [...desired];
}

/** True when at least one operation in the batch failed. */
export function hasFailedOp(fulfilled: boolean[]): boolean {
  return fulfilled.some((ok) => !ok);
}
