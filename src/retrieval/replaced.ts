const BY = "superseded|replaced|obsoleted|overruled|ersetzt|abgelöst|überholt|remplacée?s?|sustituid[oa]s?|reemplazad[oa]s?|sostituit[oaie]|superat[oaie]|substituíd[oa]s?|vervangen";
const WHOM = "by|with|durch|von|par|por|pel[oa]|da|dal|dalla|door";
const OLD = "closed|überholt|histor(?:y|ic|ical)|outdated|out of date|obsolete|deprecated|no longer (?:valid|current|in force|true)|veraltet|alt|obsolètes?|périmée?s?|ancienn?e?|obsolet[oaie]s?|superad[oa]s?|vecchi[oa]|verouderd|achterhaald";
const word = (words: string): string => `(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`;
const ON = "on|in|since|as of|am|im|seit|le|en|el|il|op|sinds|dal|desde|depuis|em", DAY = `(?:\\s+(?:(?:${ON})\\s+)?(?:\\p{L}+\\.?\\s+)?\\p{L}{0,3}\\d[\\p{L}\\d:./~-]{0,30},?|\\s+(?:${ON})\\s+\\p{L}+){0,3}`;
const ITSELF = new RegExp(`^[^\\p{L}\\p{N}]{0,12}(?:${word(OLD)}${DAY}[\\s,;:.()[\\]–—-]{1,6}){0,2}(?:this (?:note|rule|memory|page|entry|file|document|plan|list) (?:was|is|has been) )?${word(BY)}${DAY}[\\s:*_]+${word(WHOM)}\\s*(?<whom>[^!?\\n]{1,160})`, "iu");
const VERB_LAST = new RegExp(`^[^\\p{L}\\p{N}]{0,12}(?:(?:(?:diese[rs]?|deze|dit)\\s+(?:notiz|regel|seite|datei|liste|notitie|pagina|bestand|lijst)\\s+)?(?:wurde|wird|ist|werd|is)${DAY}\\s+)?${word("durch|von|door")}\\s+(?<whom>[^.,;!?\\n]{1,80}?)\\s+${word("ersetzt|abgelöst|überholt|vervangen")}`, "iu");
const A_NAME = /\[\[([^\]|#\n]+)[^\]\n]*\]\]|[\p{L}\p{N}](?:[\p{L}\p{N}_./-]*[\p{L}\p{N}])?/gu, LIKE_ONE = /[\p{L}\p{N}][_./-]+[\p{L}\p{N}]|^[0-9a-f]{32,64}$/u;
const ARTICLE = /^(?:the|our|my|an?|d(?:er|ie|as|en|em)|l[ae]s?|el|los|il|lo|[oa]s?|de|het|een)\s+/iu;

export const nameKey = (name: string): string => asId(name).normalize("NFC").toLowerCase().replace(/[\s_-]+/g, "-");
export const asId = (name: string): string => name.trim().replace(/^.*\//, "").replace(/\.(?:md|markdown|mdx)$/i, "").replace(/\s+/g, "_");

export function replacedBy(label: string, idOf: (name: string) => string | undefined): string | undefined {
  const whom = (ITSELF.exec(label) ?? VERB_LAST.exec(label))?.groups!["whom"]!.split(/[,;]|\.\s|:\s|\)/)[0]!.trim();
  if (whom === undefined) return undefined;
  for (const [name, link] of whom.matchAll(A_NAME)) {
    const id = link !== undefined || LIKE_ONE.test(name) ? idOf(link ?? name) : undefined;
    if (id !== undefined) return id;
  }
  const words = whom.replace(ARTICLE, "").split(/\s+/);
  for (let n = Math.min(5, words.length); n > 1; n--) {
    const id = idOf(words.slice(0, n).join(" ").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""));
    if (id !== undefined) return id;
  }
  return undefined;
}

export function inForceFor(id: string, next: (id: string) => string | undefined): string | undefined {
  const seen = new Set([id]);
  let now: string | undefined;
  for (let to = next(id); to !== undefined; to = next(to)) {
    if (seen.has(to)) return undefined;
    seen.add(now = to);
  }
  return now;
}

export function inForce<T extends { readonly cellId: string; readonly score?: number | undefined }>(order: readonly T[], newer: (cellId: string) => T | undefined, most: number, answers = 0): readonly T[] {
  const out: T[] = [], old = new Set<string>(), byId = new Map(order.map((h) => [h.cellId, h])), has = new Set<string>();
  const put = (h: T): void => { if (!has.has(h.cellId)) { has.add(h.cellId); out.push(h); } };
  for (const h of order) {
    const now = out.length - old.size < most && !has.has(h.cellId) ? newer(h.cellId) : undefined;
    if (now !== undefined) {
      const its = byId.get(now.cellId) ?? now;
      put(h.score === undefined || (its.score ?? -Infinity) >= h.score ? its : { ...its, score: h.score });
      old.add(h.cellId);
    }
    put(h);
  }
  if (old.size === 0) return order;
  const last = out.map((h) => !old.has(h.cellId) && (h.score ?? -Infinity) >= answers).lastIndexOf(true), head = out.slice(0, last + 1);
  return [...head.filter((h) => !old.has(h.cellId)), ...head.filter((h) => old.has(h.cellId)), ...out.slice(last + 1)];
}
