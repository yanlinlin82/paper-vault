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
  const normalizedDomain = (domain || "").replace(/^\./, "").toLowerCase();
  const normalizedHost = (host || "").toLowerCase();
  return (
    normalizedDomain !== "" &&
    normalizedHost !== "" &&
    (normalizedHost === normalizedDomain ||
      normalizedHost.endsWith(`.${normalizedDomain}`))
  );
}
