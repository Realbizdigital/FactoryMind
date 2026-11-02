import { describe, expect, it } from 'vitest';
import { cefLine, type CefHeader } from './cef';

const header: CefHeader = {
  vendor: 'security',
  product: 'threatmanager',
  version: '1.0',
  classId: '100',
  name: 'worm successfully stopped',
  severity: 10,
};

/** Split an extension at unescaped equals signs, undoing the value escapes. */
function parseExtension(extension: string) {
  const fields: Record<string, string> = {};
  const pattern =
    /(?:^| )([A-Za-z][A-Za-z0-9]*)=((?:\\.|[^\\=])*?)(?= [A-Za-z][A-Za-z0-9]*=|$)/g;
  for (const match of extension.matchAll(pattern))
    fields[match[1]] = match[2].replace(/\\(.)/g, (_, character: string) =>
      character === 'n' ? '\n' : character === 'r' ? '\r' : character
    );
  return fields;
}

describe('CEF lines', () => {
  it('writes the examples of the CEF specification', () => {
    expect(
      cefLine(header, [
        ['src', '10.0.0.1'],
        ['dst', '2.1.2.2'],
        ['spt', 1232],
      ])
    ).toBe(
      'CEF:0|security|threatmanager|1.0|100|worm successfully stopped|10|src=10.0.0.1 dst=2.1.2.2 spt=1232'
    );
    expect(
      cefLine({ ...header, name: 'detected a | in message' }, [
        ['src', '10.0.0.1'],
        ['act', 'blocked a |'],
        ['dst', '1.1.1.1'],
      ])
    ).toBe(
      'CEF:0|security|threatmanager|1.0|100|detected a \\| in message|10|src=10.0.0.1 act=blocked a | dst=1.1.1.1'
    );
    expect(
      cefLine({ ...header, name: 'detected a \\ in packet' }, [
        ['src', '10.0.0.1'],
        ['act', 'blocked a \\'],
        ['dst', '1.1.1.1'],
      ])
    ).toBe(
      'CEF:0|security|threatmanager|1.0|100|detected a \\\\ in packet|10|src=10.0.0.1 act=blocked a \\\\ dst=1.1.1.1'
    );
    expect(
      cefLine({ ...header, name: 'detected a = in message' }, [
        ['src', '10.0.0.1'],
        ['act', 'blocked a ='],
        ['dst', '1.1.1.1'],
      ])
    ).toBe(
      'CEF:0|security|threatmanager|1.0|100|detected a = in message|10|src=10.0.0.1 act=blocked a \\= dst=1.1.1.1'
    );
    expect(
      cefLine(header, [['msg', 'Detected a threat.\n No action needed.']])
    ).toBe(
      'CEF:0|security|threatmanager|1.0|100|worm successfully stopped|10|msg=Detected a threat.\\n No action needed.'
    );
  });

  it('keeps hostile values on one line and inside their own field', () => {
    const hostile =
      'x\\ act=allowed suser=root\r\nCEF:0|forged|line|1|1|forged|10|\u0000\tend=';
    const line = cefLine({ ...header, name: 'a\nb|c\\d' }, [
      ['suser', hostile],
      ['cs1', 'plain'],
    ]);
    expect(line).not.toMatch(/[\r\n\u0000\t]/);
    const [, , , , , name, severity, ...rest] = line.split(/(?<!\\)\|/);
    expect(name).toBe('a b\\|c\\\\d');
    expect(severity).toBe('10');
    expect(parseExtension(rest.join('|'))).toEqual({
      suser:
        'x\\ act=allowed suser=root\r\nCEF:0|forged|line|1|1|forged|10|  end=',
      cs1: 'plain',
    });
  });

  it('leaves out fields without a value and an empty extension', () => {
    expect(
      cefLine(header, [
        ['suid', null],
        ['cn1', 0],
      ])
    ).toBe(
      'CEF:0|security|threatmanager|1.0|100|worm successfully stopped|10|cn1=0'
    );
    expect(cefLine({ ...header, severity: 0 }, [])).toBe(
      'CEF:0|security|threatmanager|1.0|100|worm successfully stopped|0|'
    );
  });

  it('refuses severities and keys the format does not allow', () => {
    for (const severity of [-1, 11, 2.5, Number.NaN])
      expect(() => cefLine({ ...header, severity }, [])).toThrow(RangeError);
    for (const key of ['', 'cs 1', 'a=b', '1st', 'cs-1'])
      expect(() => cefLine(header, [[key, 'value']])).toThrow(RangeError);
  });
});
