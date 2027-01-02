import { useTranslation } from 'react-i18next';
import type { ReportNode, ReportSpec } from '@ologicdb/shared/model';
import type { formatter } from './format';

/** Au-delà, les barres et la ligne deviennent illisibles : seules les premières sont tracées. */
const MAX_BARS = 40;
/** Une teinte par part, dans un ordre fixe ; le reste est regroupé. */
const SLICES = 7;

interface Point { label: string; value: number; text: string }

export function ReportChart({ spec, root, format }: { spec: ReportSpec; root: ReportNode; format: ReturnType<typeof formatter> }) {
  const { t } = useTranslation();
  const chart = spec.chart;
  const measure = chart && spec.measures[chart.measure];
  const group = spec.groups[0];
  if (!chart || !measure || !group) return null;
  const title = t('reports.chartTitle', { measure: format.measureLabel(measure), group: format.columnLabel(group) });

  const all: Point[] = root.groups.flatMap((node) => {
    const value = node.values[chart.measure];
    // Une valeur vide ou non numérique (un minimum de texte) n'a pas de longueur.
    const n = value === null || value === undefined ? NaN : Number(value);
    return Number.isFinite(n) ? [{ label: format.group(node.key, group), value: n, text: format.measure(value!, measure) }] : [];
  });
  const note = (key: string, count?: number) => <p className="report-note">{t(key, { count })}</p>;
  if (!all.length) return note('reports.chartEmpty');

  if (chart.type === 'pie') {
    const positive = all.filter((p) => p.value > 0);
    if (positive.length !== all.filter((p) => p.value !== 0).length) return note('reports.chartNegative');
    if (!positive.length) return note('reports.chartEmpty');
    const total = positive.reduce((sum, p) => sum + p.value, 0);
    const rest = positive.slice(SLICES);
    const restValue = rest.reduce((sum, p) => sum + p.value, 0);
    const slices = rest.length > 1
      ? [...positive.slice(0, SLICES), { label: t('reports.other'), value: restValue, text: format.measure(restValue, { ...measure, fn: measure.fn === 'count' ? 'count' : 'sum' }) }]
      : positive;
    let turned = 0;
    const at = (fraction: number) => `${100 * Math.sin(2 * Math.PI * fraction)} ${-100 * Math.cos(2 * Math.PI * fraction)}`;
    const percent = (p: Point) => (p.value / total).toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 1 });
    return (
      <figure className="report-chart pie">
        <figcaption>{title}</figcaption>
        <svg viewBox="-102 -102 204 204" role="img" aria-label={title}>
          {slices.map((p, i) => {
            const start = turned;
            turned += p.value / total;
            const tip = <title>{`${p.label} : ${p.text} (${percent(p)})`}</title>;
            return slices.length === 1
              ? <circle key={i} className={`slice slice-${i}`} r="100">{tip}</circle>
              : <path key={i} className={`slice slice-${i}`} d={`M0 0 L${at(start)} A100 100 0 ${turned - start > 0.5 ? 1 : 0} 1 ${at(turned)} Z`}>{tip}</path>;
          })}
        </svg>
        <ul>
          {slices.map((p, i) => (
            <li key={i}><span className={`swatch slice-${i}`} />{p.label} : {p.text} ({percent(p)})</li>
          ))}
        </ul>
      </figure>
    );
  }

  const points = all.slice(0, MAX_BARS);
  const low = Math.min(0, ...points.map((p) => p.value));
  const high = Math.max(0, ...points.map((p) => p.value));
  const span = high - low || 1;
  const short = (text: string) => (text.length > 24 ? `${text.slice(0, 23)}…` : text);
  const cut = all.length > MAX_BARS && note('reports.chartCut', MAX_BARS);

  if (chart.type === 'bar') {
    const left = 180;
    const plot = 420;
    const x = (v: number) => left + ((v - low) / span) * plot;
    return (
      <figure className="report-chart">
        <figcaption>{title}</figcaption>
        <svg viewBox={`0 0 720 ${points.length * 24 + 4}`} role="img" aria-label={title}>
          {points.map((p, i) => (
            <g key={i}>
              <title>{`${p.label} : ${p.text}`}</title>
              <text x={left - 10} y={i * 24 + 16} textAnchor="end">{short(p.label)}</text>
              <rect className="bar" x={Math.min(x(0), x(p.value))} y={i * 24 + 5} width={Math.max(Math.abs(x(p.value) - x(0)), p.value ? 1 : 0)} height="14" rx="3" />
              <text x={Math.max(x(0), x(p.value)) + 8} y={i * 24 + 16}>{p.text}</text>
            </g>
          ))}
          <line className="axis" x1={x(0)} x2={x(0)} y1="0" y2={points.length * 24 + 4} />
        </svg>
        {cut}
      </figure>
    );
  }

  const x = (i: number) => (points.length === 1 ? 360 : 60 + (i * 600) / (points.length - 1));
  const y = (v: number) => 20 + ((high - v) / span) * 180;
  // Assez d'étiquettes pour situer, sans qu'elles se chevauchent.
  const every = Math.ceil(points.length / 6);
  const extremes = new Set([0, points.length - 1, points.findIndex((p) => p.value === Math.max(...points.map((q) => q.value)))]);
  return (
    <figure className="report-chart">
      <figcaption>{title}</figcaption>
      <svg viewBox="0 0 720 240" role="img" aria-label={title}>
        <line className="axis" x1="30" x2="690" y1={y(0)} y2={y(0)} />
        <polyline className="line" points={points.map((p, i) => `${x(i)},${y(p.value)}`).join(' ')} />
        {points.map((p, i) => (
          <g key={i}>
            <title>{`${p.label} : ${p.text}`}</title>
            <circle className="dot" cx={x(i)} cy={y(p.value)} r="4" />
            {extremes.has(i) && <text x={x(i)} y={y(p.value) - 9} textAnchor="middle">{p.text}</text>}
            {i % every === 0 && <text x={x(i)} y="228" textAnchor="middle">{short(p.label)}</text>}
          </g>
        ))}
      </svg>
      {cut}
    </figure>
  );
}
