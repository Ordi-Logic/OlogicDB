import { describe, expect, it } from 'vitest';
import type { SchemaTable } from '@ologicdb/shared/model';
import { layout } from '../src/components/sql/diagramLayout';

const table = (name: string, keys: SchemaTable['keys'] = []): SchemaTable => ({
  name, keys, indexes: [], columns: [{ name: 'id', type: 'int', nullable: false, default: null, primaryKey: true }],
});
const fk = (refTable: string): SchemaTable['keys'][number] => ({ name: `fk_${refTable}`, kind: 'foreign', columns: ['ref'], refTable, refColumns: ['id'] });

describe('diagramme relationnel', () => {
  it('place une table à gauche de celle qu’elle référence', () => {
    const { boxes, links } = layout([table('invoice', [fk('Customer')]), table('customer')]);
    expect(links).toHaveLength(1);
    expect(boxes[0]!.x).toBeLessThan(boxes[1]!.x);
  });

  it('dessine les auto-références et ignore les tables absentes', () => {
    const { links } = layout([table('node', [fk('node'), fk('ailleurs')])]);
    expect(links).toHaveLength(1);
    expect(links[0]!.points.length).toBeGreaterThan(1);
  });

  it('accepte une base vide', () => {
    expect(layout([])).toMatchObject({ boxes: [], links: [] });
  });
});
