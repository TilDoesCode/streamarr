/** Card layout of a failed start: the card never outgrows the window; a tight window gets the dense layout. */
export function failureCardFrame({
  large,
  window,
  insets,
  s,
  pad,
}: {
  large: boolean;
  window: { width: number; height: number };
  insets: { top: number; bottom: number; left: number; right: number };
  /** Large-shell scale (1920 × 1080 points → dp). */
  s: (value: number) => number;
  /** Space between the card and the safe area. */
  pad: number;
}): { tight: boolean; maxHeight: number; maxWidth: number } {
  const height = window.height - insets.top - insets.bottom;
  const tight = large ? height < s(900) : height < 560;
  return {
    tight,
    maxHeight: Math.max(0, Math.floor(height - 2 * pad)),
    maxWidth: Math.max(0, Math.floor(window.width - insets.left - insets.right - 2 * pad)),
  };
}

/** One line for the card: the AVPlayer error log (`{…}`) and line breaks go, long text ends in an ellipsis. */
export function technicalSummary(text: string, max = 160): { summary: string; clipped: boolean } {
  const summary = text
    .replace(/\s*\{[\s\S]*\}(?=:|$)/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (summary.length <= max) return { summary, clipped: summary !== text.trim() };
  const cut = summary.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return {
    summary: `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`,
    clipped: true,
  };
}

/** The newest `limit` entries on the card; the rest are counted and listed under Details. */
export function recentEntries<T>(
  entries: readonly T[],
  limit: number
): { shown: T[]; hidden: number } {
  const hidden = Math.max(0, entries.length - Math.max(0, limit));
  return { shown: entries.slice(hidden), hidden };
}

/** Technical text as short lines: on TV every line is a focus stop the remote scrolls through. */
export function detailLines(text: string, width = 72): string[] {
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trimEnd();
    if (!line.trim()) continue;
    while (line.length > width) {
      const space = line.lastIndexOf(' ', width);
      const at = space > width * 0.5 ? space : width;
      lines.push(line.slice(0, at).trimEnd());
      line = line.slice(at).trimStart();
    }
    if (line) lines.push(line);
  }
  return lines;
}
