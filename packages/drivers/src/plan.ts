import type { PlanNode } from '@ologicdb/shared/model';
import { DataError } from './types';

const EXPLAINABLE = new Set(['select', 'with', 'insert', 'update', 'delete', 'replace']);

/**
 * Seule une instruction de données est admise : un `ANALYZE` saisi après `EXPLAIN` exécuterait la requête.
 * Retourne le texte sans ses commentaires de tête ni son point-virgule final.
 */
export function explainable(text: string): string {
  const statement = text.replace(/^(\s+|--[^\n]*(\n|$)|\/\*[\s\S]*?\*\/)+/, '').replace(/[\s;]+$/, '');
  if (!EXPLAINABLE.has(/^[a-z]+/i.exec(statement)?.[0].toLowerCase() ?? '')) throw new DataError('not_explainable');
  return statement;
}

const number = (value: unknown) => (value === undefined || value === null || value === '' ? undefined : Number(value));

/** Écarte les valeurs absentes. */
function node(operation: string, extra: { table?: unknown; index?: unknown; rows?: unknown; cost?: unknown; fullScan?: boolean }, children: PlanNode[] = []): PlanNode {
  const rows = number(extra.rows);
  const cost = number(extra.cost);
  return {
    operation,
    ...(extra.table ? { table: String(extra.table) } : {}),
    ...(extra.index ? { index: String(extra.index) } : {}),
    ...(rows === undefined ? {} : { rows }),
    ...(cost === undefined ? {} : { cost }),
    fullScan: !!extra.fullScan,
    children,
  };
}

type Json = Record<string, unknown>;

export function postgresPlan(plan: Json): PlanNode {
  const operation = [plan.Operation, plan['Node Type']].filter(Boolean).join(' · ');
  return node(
    operation,
    { table: plan['Relation Name'], index: plan['Index Name'], rows: plan['Plan Rows'], cost: plan['Total Cost'], fullScan: plan['Node Type'] === 'Seq Scan' },
    ((plan.Plans ?? []) as Json[]).map(postgresPlan),
  );
}

/** Clés du JSON de MySQL et MariaDB qui désignent une opération ; les autres ne font que les contenir. */
const OPERATION = /_operation$|^(filesort|temporary_table|union_result|materialized|read_sorted_file|block-nl-join|duplicates_removal)$/;

export function mysqlPlan(value: unknown): PlanNode[] {
  if (Array.isArray(value)) return value.flatMap(mysqlPlan);
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value as Json).flatMap(([key, child]) => {
    if (key === 'table' && child && typeof child === 'object') {
      const t = child as Json;
      const cost = (t.cost_info as Json | undefined)?.prefix_cost ?? t.cost;
      return [node(
        String(t.access_type ?? t.message ?? 'table'),
        { table: t.table_name, index: t.key, rows: t.rows_examined_per_scan ?? t.rows, cost, fullScan: t.access_type === 'ALL' || t.access_type === 'index' },
        mysqlPlan(t),
      )];
    }
    const children = mysqlPlan(child);
    return OPERATION.test(key) ? [node(key, {}, children)] : children;
  });
}

const unescape = (text: string) =>
  text.replace(/&(lt|gt|quot|apos|amp);/g, (_, e: 'lt') => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' } as Record<string, string>)[e]!);
/** `[dbo].[client]` : les crochets du plan SQL Server. */
const unbracket = (name: string | undefined) => name?.replace(/^\[(.*)\]$/, '$1');

/** Le plan de SQL Server est du XML : seules les opérations (`RelOp`) et leur objet sont retenus. */
export function mssqlPlan(xml: string): PlanNode[] {
  const roots: PlanNode[] = [];
  const open: PlanNode[] = [];
  for (const [, closing, tag, attributes, empty] of xml.matchAll(/<(\/?)([\w:]+)((?:\s+[\w:]+="[^"]*")*)\s*(\/?)>/g)) {
    if (tag !== 'RelOp' && tag !== 'Object') continue;
    if (closing) {
      if (tag === 'RelOp') open.pop();
      continue;
    }
    const found = Object.fromEntries([...attributes!.matchAll(/([\w:]+)="([^"]*)"/g)].map((m) => [m[1]!, unescape(m[2]!)]));
    const current = open.at(-1);
    if (tag === 'Object') {
      if (current && !current.table) {
        const table = unbracket(found.Table);
        const index = unbracket(found.Index);
        if (table) current.table = table;
        if (index) current.index = index;
      }
      continue;
    }
    const operation = found.PhysicalOp ?? '?';
    const step = node(operation, { rows: found.EstimateRows, cost: found.EstimatedTotalSubtreeCost, fullScan: /^(Table Scan|Clustered Index Scan|Index Scan)$/.test(operation) });
    (current ? current.children : roots).push(step);
    if (!empty) open.push(step);
  }
  return roots;
}

export interface OraclePlanRow {
  id: number;
  parent: number | null;
  operation: string;
  options: string | null;
  object: string | null;
  type: string | null;
  rows: number | null;
  cost: number | null;
}

/** Lignes de `PLAN_TABLE`, dans l'ordre de leurs identifiants. */
export function oraclePlan(rows: OraclePlanRow[]): PlanNode[] {
  const roots: PlanNode[] = [];
  const byId = new Map<number, PlanNode>();
  for (const r of rows) {
    const operation = [r.operation, r.options].filter(Boolean).join(' ');
    const index = r.operation === 'INDEX' || !!r.type?.startsWith('INDEX');
    const step = node(operation, {
      [index ? 'index' : 'table']: r.object,
      rows: r.rows,
      cost: r.cost,
      // « STORAGE FULL » sur Exadata, « FAST FULL SCAN » pour un index.
      fullScan: /^TABLE ACCESS (\w+ )*FULL\b|^INDEX (FAST )?FULL SCAN/.test(operation),
    });
    byId.set(r.id, step);
    (byId.get(r.parent ?? -1)?.children ?? roots).push(step);
  }
  return roots;
}

/** Lignes d'`EXPLAIN QUERY PLAN` : identifiant, parent, inutilisé, description. */
export function sqlitePlan(rows: unknown[][]): PlanNode[] {
  const roots: PlanNode[] = [];
  const byId = new Map<number, PlanNode>();
  for (const [id, parent, , detail] of rows) {
    const text = String(detail);
    const step = node(text, { fullScan: /^SCAN (?!CONSTANT)/.test(text) });
    byId.set(Number(id), step);
    (byId.get(Number(parent))?.children ?? roots).push(step);
  }
  return roots;
}
