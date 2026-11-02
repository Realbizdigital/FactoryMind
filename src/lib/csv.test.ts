import { describe, expect, it } from 'vitest';
import { csvCell, csvText, parseCsv } from './csv';

const limits = { records: 100, fields: 10 };
const cells = (text: string) =>
  parseCsv(text, limits).records.map((record) => record.cells);

describe('parseCsv', () => {
  it('reads RFC 4180 quoting: commas, doubled quotes and line breaks in cells', () => {
    const text =
      'sku,name,location\r\n' +
      'B-1,"Bearing, 6204","Aisle ""A"", bin 3"\r\n' +
      'S-2,"Seal\r\nkit",\r\n';
    expect(parseCsv(text, limits)).toEqual({
      records: [
        { row: 1, cells: ['sku', 'name', 'location'] },
        { row: 2, cells: ['B-1', 'Bearing, 6204', 'Aisle "A", bin 3'] },
        { row: 3, cells: ['S-2', 'Seal\r\nkit', ''] },
      ],
      error: null,
    });
  });

  it('accepts a byte-order mark, LF or CR line breaks and no final line break', () => {
    expect(cells('\uFEFFname\nPress 1\rPress 2')).toEqual([
      ['name'],
      ['Press 1'],
      ['Press 2'],
    ]);
    expect(cells('"quoted"')).toEqual([['quoted']]);
    expect(cells('a,')).toEqual([['a', '']]);
  });

  it('skips blank rows but keeps spreadsheet row numbers', () => {
    const parsed = parseCsv('name\n\n,, \nPress\n""\n', limits);
    expect(parsed.records).toEqual([
      { row: 1, cells: ['name'] },
      { row: 4, cells: ['Press'] },
    ]);
    expect(parseCsv('', limits)).toEqual({ records: [], error: null });
  });

  it('keeps a quote inside an unquoted cell as text', () => {
    expect(cells('1/2" valve,ok')).toEqual([['1/2" valve', 'ok']]);
  });

  it('stops at an unclosed quote, naming the row where it opened', () => {
    const parsed = parseCsv('name\nPress\n"Line 1\nstill open', limits);
    expect(parsed.error).toEqual({
      row: 3,
      code: 'UNCLOSED_QUOTE',
      message: 'Row 3 opens a quoted cell that is never closed.',
    });
    expect(parsed.records.map((record) => record.row)).toEqual([1, 2]);
  });

  it('refuses text after a closing quote', () => {
    expect(parseCsv('name\n"Press" 1', limits).error).toEqual({
      row: 2,
      code: 'TEXT_AFTER_QUOTE',
      message:
        'Row 2 has text after a closing quote. Inside a quoted cell, write a quote as two quotes ("").',
    });
  });

  it('stops at the record and cell limits', () => {
    expect(parseCsv('a\nb\nc\nd', { records: 3, fields: 1 }).error).toEqual({
      row: 4,
      code: 'TOO_MANY_RECORDS',
      message: 'The file has more than 3 rows.',
    });
    const wide = parseCsv('a,b\na,b,c', { records: 3, fields: 2 });
    expect(wide.error).toEqual({
      row: 2,
      code: 'TOO_MANY_CELLS',
      message: 'Row 2 has more than 2 cells.',
    });
    expect(wide.records).toHaveLength(1);
  });
});

describe('CSV writing', () => {
  it('quotes every cell and doubles quotes', () => {
    expect(
      csvText([
        ['sku', 'name'],
        ['B-1', 'Bearing "6204", sealed'],
        [null, 3],
      ])
    ).toBe('"sku","name"\r\n"B-1","Bearing ""6204"", sealed"\r\n"","3"');
  });

  it('neutralizes text a spreadsheet would run as a formula', () => {
    for (const value of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', ' =HYPERLINK()'])
      expect(csvCell(value)).toBe(`"'${value}"`);
    expect(csvCell('\tvalue')).toBe('"\'\tvalue"');
    expect(csvCell('\r\n=1')).toBe('"\'\r\n=1"');
    expect(csvCell('Line 1 / Press 3')).toBe('"Line 1 / Press 3"');
  });
});
