import fs from "fs";
import path from "path";

/**
 * Return true when *candidate* resolves to *root* or a path below it.
 *
 * Symlinks are resolved first, so a link inside the root that points outside
 * is rejected. Paths that do not exist are rejected.
 */
export function isPathInside(candidate: string, root: string): boolean {
  try {
    const rootReal = fs.realpathSync(root);
    const candidateReal = fs.realpathSync(candidate);
    const relative = path.relative(rootReal, candidateReal);
    return (
      relative === "" ||
      (relative !== ".." &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative))
    );
  } catch {
    return false;
  }
}

/**
 * Return true when a cookie *domain* applies to *host*: an exact match or a
 * parent-domain match. A leading dot is ignored.
 */
export function cookieMatchesHost(domain: string, host: string): boolean {
  const normalizedDomain = (domain || "")
    .replace(/^\./, "")
    .replace(/\.$/, "")
    .toLowerCase();
  const normalizedHost = (host || "").replace(/\.$/, "").toLowerCase();
  if (!normalizedDomain || !normalizedHost) return false;

  // An IP host is matched exactly; suffix matching would be meaningless.
  const isIpHost =
    /^\d{1,3}(\.\d{1,3}){3}$/.test(normalizedHost) || normalizedHost.includes(":");
  if (isIpHost) {
    return normalizedHost === normalizedDomain;
  }

  // A cookie domain must be a registrable name, not a bare top-level label:
  // otherwise domain "com" would match every .com host.
  if (!normalizedDomain.includes(".")) return false;

  return (
    normalizedHost === normalizedDomain ||
    normalizedHost.endsWith(`.${normalizedDomain}`)
  );
}
