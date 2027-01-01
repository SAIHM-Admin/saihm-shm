export function hourlyEpoch(ms: number): number {
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 3_600_000) : 0;
}

export function dayOf(epoch: number): string {
  const at = new Date(epoch * 3_600_000), two = (n: number): string => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

export const EPOCH_KEYS = ["updated", "date"] as const;

export function epochFromFrontmatter(frontmatter: ReadonlyMap<string, string>): number | undefined {
  for (const k of EPOCH_KEYS) {
    const v = frontmatter.get(k)?.trim();
    if (v === undefined || v === "") continue;
    const ms = Date.parse(v), day = /^(\d{4})-(\d\d)-(\d\d)$/.exec(v);
    if (!Number.isFinite(ms) || ms <= 0) continue;
    return day === null ? hourlyEpoch(ms) : Math.max(1, Math.ceil(new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime() / 3_600_000));
  }
  return undefined;
}
