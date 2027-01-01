import { describe, expect, it } from 'vitest';
import type { RawExport, RawPage, RawValue } from '@ologicdb/drivers';
import { csvStream, jsonStream, toCsv, toJson } from '../src/encode';

const columns = ['id', 'text'];
const rows: RawValue[][] = [[1, '=1+1, "a"'], [2, 'deux\nlignes'], [3, null], [4, Buffer.from('ab')]];
const page: RawPage = { columns: columns.map((name) => ({ name, type: 'text', readOnly: false })), rows, rowKeys: [], hasMore: false };
const source = (batches: RawValue[][][]): RawExport => ({
  columns,
  truncated: false,
  rows: (async function* () {
    yield* batches;
  })(),
});
const join = async (chunks: AsyncIterable<string>) => {
  let text = '';
  for await (const chunk of chunks) text += chunk;
  return text;
};

describe('export en flux', () => {
  it.each([
    ['sans ligne', []],
    ['en deux paquets', [rows.slice(0, 3), rows.slice(3)]],
  ])('%s : le même texte qu’en une fois', async (_name, batches) => {
    const whole = { ...page, rows: batches.flat() };
    expect(await join(csvStream(source(batches)))).toBe(toCsv(whole));
    expect(await join(jsonStream(source(batches)))).toBe(toJson(whole));
  });
});
