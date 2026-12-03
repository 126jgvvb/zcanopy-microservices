import { TYPE_SIMILARITY } from './constants';

export function normalizeToken(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

export function typeSimilarity(wanted: string, actual: string): number {
  const a = normalizeToken(wanted);
  const b = normalizeToken(actual);
  if (!a || !b) return 0;
  if (a === b) return 1;
  return TYPE_SIMILARITY[`${a}|${b}`] ?? TYPE_SIMILARITY[`${b}|${a}`] ?? 0;
}
