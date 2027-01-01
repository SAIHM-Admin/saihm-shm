import { createHash } from "node:crypto";
import type { Parts } from "../inject/parts.js";

interface Shown {
  readonly text: string;
  readonly epoch: number;
  readonly partial?: boolean;
}

function comparable(text: string): string {
  if (!/^---\r?\n/.test(text)) return text;
  const end = text.indexOf("\n---", 3);
  return end < 0 ? text : text.slice(0, end).replace(/\nupdated:[^\n]*/gi, "") + text.slice(end);
}
const digestOf = (text: string): string => createHash("sha256").update(text).digest("base64url");

const MAX_PARTS_KEPT = 8;
const BESIDE = ",beside";

export function versionShown(m: Shown, parts: Parts | undefined, before?: string): string {
  if (m.partial === true) return `${m.epoch}`;
  const text = comparable(m.text), less = m.text.length - text.length;
  if (parts === undefined) return `${m.epoch}:${digestOf(text)}:${text.length}:whole`;
  const had = before !== undefined && hasShown(m, before) ? before.split(":") : [];
  if (had[3] === "whole") return `${m.epoch}:${had.slice(1).join(":")}`;
  const { own = parts, also = [] } = parts, n = Math.max(0, own.kept - less, Number(had[2] ?? 0));
  const mark = ({ from = 0, to = 0 }: { readonly from?: number; readonly to?: number }, said = ""): readonly string[] => { const [a, b] = [Math.max(0, from - less), Math.max(0, to - less)]; return b > a ? [`${a},${b},${digestOf(text.slice(a, b))}${said}`] : []; };
  const shown = [...mark(own), ...[...(own === parts ? [] : [{ to: parts.kept }, parts]), ...also.filter((p) => p.cut !== true)].flatMap((p) => mark(p, BESIDE))];
  const all = [...had.slice(4).filter((p) => !shown.includes(p) && holds(text, p)), ...shown], last = (beside: boolean): readonly string[] => all.filter((p) => p.endsWith(BESIDE) === beside).slice(-MAX_PARTS_KEPT);
  return [m.epoch, digestOf(text.slice(0, n)), n, "cut", ...last(true), ...last(false)].join(":");
}

function holds(text: string, part: string): boolean {
  const [from, to, digest] = part.split(",");
  return digestOf(text.slice(Number(from), Number(to))) === digest;
}

export function hasShown(m: Shown, version: string): boolean {
  const [hour, digest, n, how] = version.split(":");
  if (m.partial === true) return hour === String(m.epoch);
  if (digest === undefined) return false;
  const text = comparable(m.text);
  const chars = Number(n);
  return (how === "cut" ? text.length >= chars : text.length === chars) && digestOf(text.slice(0, chars)) === digest;
}

export function hasSeen(m: Shown, version: string, passage: string, beside = false): boolean {
  const [, , n, how, ...parts] = version.split(":"), text = comparable(m.text), at = text.indexOf(passage), end = at + passage.length;
  return m.partial === true || how !== "cut" || at < 0 || end <= Number(n) || parts.some((p) => (beside || !p.endsWith(BESIDE)) && Number(p.split(",")[0]) <= at && end <= Number(p.split(",")[1]) && holds(text, p));
}
export const inPart = (version: string): boolean => version.split(":")[3] === "cut";
