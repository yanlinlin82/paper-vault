/**
 * Keyboard target helpers.
 *
 * A global Enter shortcut must not fire while the user is typing in a form
 * control: Enter there belongs to the control (typing, toggling a checkbox).
 */

export function isEditableTarget(
  tagName: string | null | undefined,
  isContentEditable: boolean,
): boolean {
  if (isContentEditable) return true;
  const tag = (tagName || "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}
