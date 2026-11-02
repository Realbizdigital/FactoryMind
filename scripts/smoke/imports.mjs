import assert from 'node:assert/strict';
import { request, session, url } from './harness.mjs';

/** Spreadsheet onboarding of an asset tree and parts. */
export async function checkImports() {
  // Spreadsheet onboarding: preview an asset tree, apply the reviewed plan, import parts.
  const template = await fetch(url + '/api/v1/imports/assets/template', {
    headers: { Cookie: session.cookie },
  });
  assert.equal(template.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.match(
    Buffer.from(await template.arrayBuffer()).toString('utf8'),
    /^\uFEFF"name","equipment_type","location","status","parent"\r\n$/
  );
  const sheet =
    'name,equipment_type,parent\r\nSmoke press,Press,Smoke line\r\nSmoke line,Line,\r\n';
  const preview = await request('/imports/assets', {
    method: 'POST',
    body: { csv: sheet },
  });
  assert.equal(preview.data.summary.create, 2);
  const imported = await request('/imports/assets', {
    method: 'POST',
    body: { csv: sheet, dryRun: false, planHash: preview.data.planHash },
  });
  assert.equal(imported.data.applied, true);
  const registry = (await request('/assets?limit=100')).data.items;
  const line = registry.find((item) => item.name === 'Smoke line');
  assert.equal(
    registry.find((item) => item.name === 'Smoke press').parentId,
    line.id
  );
  // The reviewed plan was used up: applying it again is refused, not repeated.
  const replayedImport = await request('/imports/assets', {
    method: 'POST',
    body: { csv: sheet, dryRun: false, planHash: preview.data.planHash },
  });
  assert.equal(replayedImport.error.code, 'PLAN_CHANGED');
  const stocked = await request('/imports/parts', {
    method: 'POST',
    body: {
      csv: 'sku,name,unit_cost,initial_quantity\r\nSMOKE-3,Smoke seal,2.5,6\r\n',
      dryRun: false,
    },
  });
  assert.equal(stocked.data.summary.create, 1);
  const seal = (await request('/parts?search=SMOKE-3')).data.items[0];
  assert.equal(seal.onHand, 6);
  assert.equal(seal.unitCost, 2.5);
}
