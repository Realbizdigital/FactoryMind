/**
 * Lines in ArcSight's Common Event Format (CEF), which many SIEMs ingest:
 * `CEF:0|vendor|product|version|class id|name|severity|key=value key=value`.
 * Header fields escape backslashes and pipes; extension values escape backslashes, equals
 * signs and line breaks (as `\n` and `\r`), so no value can end the line or start a field
 * of its own. CEF has no escape for other control characters, so they become spaces, as
 * do line breaks in the header, where the format allows none.
 */
export type CefHeader = {
  vendor: string;
  product: string;
  version: string;
  classId: string;
  name: string;
  /** 0 (lowest) to 10. */
  severity: number;
};
/** Extension fields in order; fields whose value is null are left out. */
export type CefField = [key: string, value: string | number | null];

const HEADER_ESCAPES: Record<string, string> = { '\\': '\\\\', '|': '\\|' };
const VALUE_ESCAPES: Record<string, string> = {
  '\\': '\\\\',
  '=': '\\=',
  '\n': '\\n',
  '\r': '\\r',
};

function isControl(character: string) {
  const code = character.charCodeAt(0);
  return code < 0x20 || code === 0x7f;
}
function escape(value: string, escapes: Record<string, string>) {
  let result = '';
  for (const character of value)
    result += escapes[character] ?? (isControl(character) ? ' ' : character);
  return result;
}

export function cefLine(header: CefHeader, fields: CefField[]) {
  if (
    !Number.isInteger(header.severity) ||
    header.severity < 0 ||
    header.severity > 10
  )
    throw new RangeError('CEF severity must be an integer from 0 to 10.');
  const extension = fields
    .filter(([, value]) => value !== null)
    .map(([key, value]) => {
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(key))
        throw new RangeError(`Invalid CEF extension key: ${key}`);
      return key + '=' + escape(String(value), VALUE_ESCAPES);
    })
    .join(' ');
  return [
    'CEF:0',
    ...[
      header.vendor,
      header.product,
      header.version,
      header.classId,
      header.name,
    ].map((field) => escape(field, HEADER_ESCAPES)),
    String(header.severity),
    extension,
  ].join('|');
}
