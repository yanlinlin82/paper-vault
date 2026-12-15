/**
 * Sidebar Notification - Hides the green notification dot that pdf.js renders
 * on the sidebar toggle button when annotations are available while the
 * sidebar is closed.
 *
 * Only the `::after` pseudo-element is styled; the toggle button itself,
 * its tooltip/l10n attributes and its click behavior remain untouched.
 */

export const SIDEBAR_NOTIFICATION_STYLE_ID = "pv-sidebar-notification-style";

export const SIDEBAR_NOTIFICATION_CSS =
  ".pdfSidebarNotification::after { display: none !important; }";

export function hideSidebarNotification(doc: Document = document): void {
  if (doc.getElementById(SIDEBAR_NOTIFICATION_STYLE_ID)) {
    return;
  }

  const style = doc.createElement("style");
  style.id = SIDEBAR_NOTIFICATION_STYLE_ID;
  style.textContent = SIDEBAR_NOTIFICATION_CSS;
  (doc.head ?? doc.documentElement).appendChild(style);
}
