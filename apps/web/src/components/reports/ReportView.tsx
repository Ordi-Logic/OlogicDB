import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ReportNode, ReportSpec } from '@ologicdb/shared/model';
import type { formatter } from './format';
import { ReportChart } from './ReportChart';

const PAGES = { letter: 'letter', a4: 'A4' } as const;

/** La feuille du rapport : c'est elle seule qui s'imprime. Toutes les lignes sont dans la page. */
export function ReportView({ spec, root, format }: { spec: ReportSpec; root: ReportNode; format: ReturnType<typeof formatter> }) {
  const { t, i18n } = useTranslation();
  const { columns, groups, measures, summaryOnly } = spec;
  const width = summaryOnly ? 1 + Math.max(measures.length, 1) : columns.length;

  // Une colonne de nombres s'aligne à droite, en-tête compris.
  let sample = root;
  while (sample.groups.length) sample = sample.groups[0]!;
  const right = columns.map((c, i) => c.format === 'number' || c.format === 'currency' || typeof sample.rows.find((r) => r[i] !== null)?.[i] === 'number');

  /** Les calculs sous leur colonne ; ceux dont la colonne n'est pas affichée suivent le libellé. */
  function totals(node: ReportNode, label: string, className: string) {
    if (summaryOnly) {
      return (
        <tr className={className}>
          <th scope="row">{label}</th>
          {measures.length
            ? measures.map((m, i) => <td key={i} className="number">{format.measure(node.values[i]!, m)}</td>)
            : <td className="number">{node.count}</td>}
        </tr>
      );
    }
    const place = measures.map((m) => columns.findIndex((c) => c.source === m.source && c.column === m.column));
    const text = (i: number) => `${format.measureLabel(measures[i]!)} : ${format.measure(node.values[i]!, measures[i]!)}`;
    const loose = measures.map((_, i) => i).filter((i) => place[i]! < 1);
    // La première colonne porte le libellé, qui s'étend jusqu'au premier résultat aligné.
    const first = Math.min(columns.length, ...place.filter((p) => p > 0));
    return (
      <tr className={className}>
        <th scope="row" colSpan={first}>
          {label}
          {loose.map((i) => <span key={i} className="loose">{text(i)}</span>)}
          {!measures.length && <span className="loose">{t('reports.rowCount', { count: node.count })}</span>}
        </th>
        {columns.slice(first).map((_, n) => (
          <td key={n} className="number">
            {measures.map((m, i) => (place[i] === first + n ? (
              <div key={i}><small>{t(`reports.fn.${m.fn}`)}</small> {format.measure(node.values[i]!, m)}</div>
            ) : null))}
          </td>
        ))}
      </tr>
    );
  }

  function body(node: ReportNode, level: number, path: string): ReactNode {
    if (!node.groups.length) {
      return node.rows.map((row, i) => (
        <tr key={`${path}-${i}`}>
          {row.map((value, n) => <td key={n} className={right[n] ? 'number' : undefined}>{format.cell(value, columns[n]!)}</td>)}
        </tr>
      ));
    }
    const group = groups[level]!;
    return node.groups.map((child, i) => {
      const key = `${path}-${i}`;
      const label = `${format.columnLabel(group)} : ${format.group(child.key, group)}`;
      // En sommaire, le dernier niveau tient sur une ligne.
      if (summaryOnly && !child.groups.length) return <Fragment key={key}>{totals(child, format.group(child.key, group), `leaf level-${level}`)}</Fragment>;
      return (
        <Fragment key={key}>
          <tr className={`group level-${level}`}>
            <th colSpan={width}>{label} <small>({t('reports.rowCount', { count: child.count })})</small></th>
          </tr>
          {body(child, level + 1, key)}
          {(summaryOnly || measures.length > 0) && totals(child, t('reports.subtotal', { group: format.group(child.key, group) }), `subtotal level-${level}`)}
        </Fragment>
      );
    });
  }

  const margins = `@page { size: ${PAGES[spec.paper]} ${spec.landscape ? 'landscape' : 'portrait'}; margin: 14mm 12mm 16mm;
    @bottom-right { content: counter(page) " / " counter(pages); font: 9px sans-serif; } }`;

  return (
    <div className={`report-paper ${spec.paper}${spec.landscape ? ' landscape' : ''}`}>
      <style>{margins}</style>
      <header>
        <h1>{spec.title || t('reports.untitled')}</h1>
        {spec.subtitle && <p>{spec.subtitle}</p>}
        <small>{t('reports.generated', { date: new Date().toLocaleString(i18n.language) })}</small>
      </header>
      <ReportChart spec={spec} root={root} format={format} />
      <table>
        <thead>
          <tr>
            {summaryOnly ? (
              <>
                <th>{groups.map(format.columnLabel).join(' / ')}</th>
                {measures.length
                  ? measures.map((m, i) => <th key={i} className="number">{format.measureLabel(m)}</th>)
                  : <th className="number">{t('reports.fn.count')}</th>}
              </>
            ) : columns.map((c, i) => <th key={i} className={right[i] ? 'number' : undefined}>{format.columnLabel(c)}</th>)}
          </tr>
        </thead>
        <tbody>
          {body(root, 0, 'r')}
          {totals(root, t('reports.grandTotal'), 'grand-total')}
        </tbody>
        {/* Un pied de tableau est répété sur chaque page imprimée. */}
        {spec.footer && <tfoot><tr><td colSpan={width}>{spec.footer}</td></tr></tfoot>}
      </table>
      {!root.count && <p className="report-note">{t('reports.noRows')}</p>}
    </div>
  );
}
