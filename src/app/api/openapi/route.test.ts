// @vitest-environment node
import { expect, it } from 'vitest';
import { GET } from './route';
it('serves a safe cacheable specification with resolvable local references', async () => {
  const response = GET();
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  const document = await response.json();
  expect(document.paths['/api/v1/auth/tokens']).toBeDefined();
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref') {
        expect(String(value)).toMatch(/^#\//);
        let target = document;
        for (const part of String(value).slice(2).split('/'))
          target = target?.[part];
        expect(target, String(value)).toBeDefined();
      } else walk(value);
    }
  };
  walk(document);
  expect(document.components.securitySchemes.integrationToken.scheme).toBe(
    'bearer'
  );
});
