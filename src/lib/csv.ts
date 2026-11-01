/**
 * RFC 4180 CSV. Reading accepts what spreadsheet applications write: a UTF-8 byte-order
 * mark, CRLF or LF line breaks, and double-quoted fields holding commas, line breaks and
 * doubled quotes. Writing quotes every cell and neutralizes formula prefixes.
 */

export type CsvRecord = {
  /** The record's row in a spreadsheet: 1 for the first, counting blank rows. */
  row: number;
  cells: string[];
};
export type CsvParse = {
  /** Non-blank records in order; rows whose cells are all empty are left out. */
  records: CsvRecord[];
  /** The first problem; parsing stops there and `records` holds what came before. */
  error: { row: number; message: string } | null;
};

class CsvError extends Error {
  constructor(
    public row: number,
    message: string
  ) {
    super(message);
  }
}

/**
 * Split CSV text into records. Stops with an error at an unclosed quote, text after a
 * closing quote, more than `limits.records` non-blank records or more than
 * `limits.fields` cells in one record, so the work stays bounded by the limits. A quote
 * inside an unquoted field is kept as text, as spreadsheet applications do.
 */
export function parseCsv(
  text: string,
  limits: { records: number; fields: number }
): CsvParse {
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = '';
  // start: before a cell; plain: in an unquoted cell; quoted: inside quotes;
  // closed: after a closing quote, where only a comma or a line break may follow.
  let state: 'start' | 'plain' | 'quoted' | 'closed' = 'start';
  let row = 1;
  let quoteRow = 1;
  const endCell = () => {
    cells.push(cell);
    cell = '';
    state = 'start';
    if (cells.length > limits.fields)
      throw new CsvError(
        row,
        `Row ${row} has more than ${limits.fields} cells.`
      );
  };
  const endRecord = () => {
    endCell();
    if (cells.some((value) => value.trim() !== '')) {
      if (records.length === limits.records)
        throw new CsvError(
          row,
          `The file has more than ${limits.records} rows.`
        );
      records.push({ row, cells });
    }
    cells = [];
    row += 1;
  };
  try {
    for (let index = text.startsWith('﻿') ? 1 : 0; index < text.length;) {
      const character = text[index];
      if (state === 'quoted') {
        if (character === '"' && text[index + 1] === '"') {
          cell += '"';
          index += 2;
          continue;
        }
        if (character === '"') state = 'closed';
        else cell += character;
        index += 1;
        continue;
      }
      if (character === ',') endCell();
      else if (character === '\r' || character === '\n') {
        endRecord();
        if (character === '\r' && text[index + 1] === '\n') index += 1;
      } else if (state === 'closed')
        throw new CsvError(
          row,
          `Row ${row} has text after a closing quote. Inside a quoted cell, write a quote as two quotes ("").`
        );
      else if (character === '"' && state === 'start') {
        state = 'quoted';
        quoteRow = row;
      } else {
        cell += character;
        state = 'plain';
      }
      index += 1;
    }
    if (state === 'quoted')
      throw new CsvError(
        quoteRow,
        `Row ${quoteRow} opens a quoted cell that is never closed.`
      );
    if (state !== 'start' || cell !== '' || cells.length) endRecord();
    return { records, error: null };
  } catch (error) {
    if (!(error instanceof CsvError)) throw error;
    return { records, error: { row: error.row, message: error.message } };
  }
}

/**
 * One quoted CSV cell. Spreadsheet applications can execute a formula even from a quoted
 * cell, so text starting with =, +, -, @ (after any leading space), a tab or a line break
 * is prefixed with an apostrophe, which makes it plain text.
 */
export function csvCell(value: unknown) {
  let text = value == null ? '' : String(value);
  if (/^[\s]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

/** Rows of cells as CSV text with CRLF line breaks, every cell made safe by csvCell. */
export function csvText(rows: unknown[][]) {
  return rows.map((cells) => cells.map(csvCell).join(',')).join('\r\n');
}
