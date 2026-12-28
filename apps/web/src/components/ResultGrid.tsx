import { useVirtualizer } from '@tanstack/react-virtual';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toCsvText, type ResultSet } from '@ologicdb/shared/model';
import { saveFile } from '../api';
import { CellValue, cellText } from './CellValue';

const ROW_HEIGHT = 29;

function exportSet({ columns, rows }: ResultSet, format: 'csv' | 'json') {
  const plain = rows.map((r) => r.map((c) => (c !== null && typeof c === 'object' ? cellText(c) : c)));
  const text =
    format === 'csv' ? toCsvText(columns, plain) : JSON.stringify(plain.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]]))), null, 2);
  saveFile(new Blob([text], { type: format === 'csv' ? 'text/csv' : 'application/json' }), `result.${format}`);
}

/** Résultat d'une requête : en lecture seule, seules les lignes visibles sont dans la page. */
export function ResultGrid({ set }: { set: ResultSet }) {
  const { t } = useTranslation();
  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({ count: set.rows.length, getScrollElement: () => scroller.current, estimateSize: () => ROW_HEIGHT, overscan: 15 });
  const visible = virtual.getVirtualItems();
  const before = visible[0]?.start ?? 0;
  const after = visible.length ? virtual.getTotalSize() - visible[visible.length - 1]!.end : 0;

  if (!set.columns.length) return <p className="success">{t('query.affected', { count: set.affected ?? 0 })}</p>;
  return (
    <section className="result">
      <div className="actions">
        <span>{t('query.rows', { count: set.rows.length })}</span>
        {set.truncated && <span className="error">{t('query.truncated')}</span>}
        <span className="spacer" />
        <button onClick={() => exportSet(set, 'csv')}>{t('data.exportCsv')}</button>
        <button onClick={() => exportSet(set, 'json')}>{t('data.exportJson')}</button>
      </div>
      <div className="grid" ref={scroller}>
        <table>
          <colgroup>{set.columns.map((_, i) => <col key={i} />)}</colgroup>
          <thead><tr>{set.columns.map((c, i) => <th key={i}><span>{c}</span></th>)}</tr></thead>
          <tbody>
            {before > 0 && <tr style={{ height: before }} />}
            {visible.map(({ index }) => (
              <tr key={index} style={{ height: ROW_HEIGHT }}>
                {set.rows[index]!.map((cell, j) => (
                  <td key={j} title={cellText(cell).slice(0, 500)}><CellValue cell={cell} /></td>
                ))}
              </tr>
            ))}
            {after > 0 && <tr style={{ height: after }} />}
          </tbody>
        </table>
      </div>
    </section>
  );
}
