import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

/** Resolve an operator-managed secret without exposing its contents or file path. */
export function secretValue(
  name: string,
  environment: Record<string, string | undefined> = process.env
) {
  const direct = environment[name] || '';
  const filename = environment[name + '_FILE'] || '';
  if (direct && filename)
    throw new Error(`Configure ${name} or ${name}_FILE, not both.`);
  if (!filename) return validate(direct, name);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(/* turbopackIgnore: true */ filename, 'r');
    if (!fstatSync(descriptor).isFile()) throw new Error('Not a regular file');
    const buffer = Buffer.alloc(4097);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(
        descriptor,
        buffer,
        length,
        buffer.length - length,
        null
      );
      if (!count) break;
      length += count;
    }
    if (length > 4096) throw new Error('Secret file too large');
    const value = new TextDecoder('utf-8', { fatal: true })
      .decode(buffer.subarray(0, length))
      .replace(/\r?\n$/, '');
    if (!value) throw new Error('Empty secret file');
    return validate(value, name);
  } catch {
    throw new Error(
      `Cannot load ${name}_FILE. Use a readable UTF-8 file with one bounded secret.`
    );
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}
function validate(value: string, name: string) {
  if (value.length > 256 || /[\r\n\0]/.test(value))
    throw new Error(`Invalid ${name} secret configuration.`);
  return value;
}
