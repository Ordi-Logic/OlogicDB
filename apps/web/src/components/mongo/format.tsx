import i18n from '../../i18n';
import { wrapperOf } from '@ologicdb/shared/model';

export type Json = Record<string, unknown>;
export const isDocument = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v) && !wrapperOf(v);

export function bytes(n: number): string {
  const units = i18n.language === 'fr' ? ['o', 'Ko', 'Mo', 'Go', 'To'] : ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = n > 0 ? Math.min(Math.floor(Math.log2(n) / 10), units.length - 1) : 0;
  return `${(n / 1024 ** i).toLocaleString(undefined, { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`;
}

const BADGES: Record<string, string> = {
  $oid: 'ObjectId', $date: 'date', $numberLong: 'long', $numberDouble: 'double', $numberInt: 'int', $numberDecimal: 'decimal',
  $binary: 'binary', $uuid: 'uuid', $timestamp: 'timestamp', $regularExpression: 'regex', $minKey: 'minKey', $maxKey: 'maxKey',
};

/** Texte d'une valeur, et la pastille de son type quand il ne se devine pas. */
export function describeValue(value: unknown): { text: string; badge?: string } {
  const wrapper = wrapperOf(value);
  if (wrapper) {
    const inner = (value as Json)[wrapper];
    if (wrapper === '$binary') {
      const { base64 = '' } = inner as { base64?: string };
      return { badge: 'binary', text: `${Math.floor((base64.length * 3) / 4) - (base64.match(/=*$/)?.[0].length ?? 0)} o` };
    }
    return { badge: BADGES[wrapper], text: typeof inner === 'string' ? inner : JSON.stringify(inner) };
  }
  if (Array.isArray(value)) return { badge: `[${value.length}]`, text: JSON.stringify(value) };
  if (value !== null && typeof value === 'object') return { text: JSON.stringify(value) };
  return { text: String(value) };
}

export function Value({ value }: { value: unknown }) {
  if (value === undefined) return null;
  if (value === null) return <em className="muted">null</em>;
  const { text, badge } = describeValue(value);
  return (
    <>
      {badge && <small className="badge">{badge}</small>} {text.length > 500 ? `${text.slice(0, 500)}…` : text}
    </>
  );
}
