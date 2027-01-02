import type { TFunction } from 'i18next';
import { toCsvText, type Cell, type ReportColumn, type ReportGroup, type ReportMeasure, type ReportNode, type ReportSpec, type Scalar } from '@ologicdb/shared/model';

const DECIMAL = /^-?\d+(\.\d+)?$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})/;

export function formatter(spec: ReportSpec, language: string, t: TFunction) {
  const utc = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day));
  const number = (value: Scalar, options: Intl.NumberFormatOptions) => {
    // Le texte est formaté tel quel : un grand décimal ne passe pas par un flottant.
    if (typeof value === 'number' || (typeof value === 'string' && DECIMAL.test(value))) {
      return new Intl.NumberFormat(language, options).format(value as number);
    }
    return String(value ?? '');
  };

  function cell(value: Cell, column: ReportColumn, maxDigits = 4): string {
    if (value === null) return '';
    if (typeof value === 'object') return 'binary' in value ? t('data.binary', { size: value.binary }) : `${value.truncated}…`;
    if (column.format === 'number') return number(value, { maximumFractionDigits: maxDigits });
    if (column.format === 'currency') return number(value, { style: 'currency', currency: spec.currency });
    if (column.format === 'date') {
      const match = DATE.exec(String(value));
      return match ? utc(Number(match[1]), Number(match[2]), Number(match[3])).toLocaleDateString(language, { timeZone: 'UTC' }) : String(value);
    }
    return typeof value === 'boolean' ? t(value ? 'common.yes' : 'common.no') : String(value);
  }

  return {
    cell,
    measure(value: Scalar, m: ReportMeasure) {
      if (value === null) return '';
      if (m.fn === 'count' || m.fn === 'countDistinct') return number(value, {});
      // Sans format choisi, une somme ou une moyenne reste un nombre ; un minimum peut être un texte ou une date.
      const format = m.format === 'auto' && (m.fn === 'sum' || m.fn === 'avg') ? 'number' : m.format;
      return cell(value, { ...m, format }, m.fn === 'avg' ? 2 : 4);
    },
    group(key: Scalar, group: ReportGroup) {
      if (key === null) return t('reports.blank');
      const text = String(key);
      if (group.bucket === 'quarter') return t('reports.quarterKey', { quarter: text.slice(-1), year: text.slice(0, 4) });
      if (group.bucket === 'month') {
        return utc(Number(text.slice(0, 4)), Number(text.slice(5, 7)), 1).toLocaleDateString(language, { month: 'long', year: 'numeric', timeZone: 'UTC' });
      }
      if (group.bucket === 'day') return cell(text, { ...group, format: 'date' });
      return cell(key, group);
    },
    measureLabel: (m: ReportMeasure) => m.label || `${t(`reports.fn.${m.fn}`)}${m.column === '*' ? '' : ` (${m.column})`}`,
    columnLabel: (c: ReportColumn) => c.label || c.column,
  };
}

/** Les valeurs brutes, une ligne par ligne de détail (ou par groupe en sommaire). */
export function reportCsv(spec: ReportSpec, root: ReportNode, format: ReturnType<typeof formatter>): string {
  const groups = spec.groups.map(format.columnLabel);
  const rows: unknown[][] = [];
  const plain = (value: Cell) => (value !== null && typeof value === 'object' ? ('binary' in value ? '' : value.truncated) : value);
  function walk(node: ReportNode, keys: Scalar[]) {
    for (const child of node.groups) walk(child, [...keys, child.key]);
    if (node.groups.length) return;
    if (spec.summaryOnly) rows.push([...keys, ...node.values, node.count]);
    else for (const row of node.rows) rows.push([...keys, ...row.map(plain)]);
  }
  walk(root, []);
  const columns = spec.summaryOnly
    ? [...spec.measures.map(format.measureLabel), 'count']
    : spec.columns.map(format.columnLabel);
  return toCsvText([...groups, ...columns], rows);
}
