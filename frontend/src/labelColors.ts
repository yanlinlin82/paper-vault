const LABEL_COLORS = 10;

function hashString(s: string): number {
  let hash = 0;
  for (let i = 0; i < s.length; i++) {
    hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

export function labelColorClass(name: string): string {
  const idx = hashString(name) % LABEL_COLORS;
  return `label-color-${idx}`;
}
