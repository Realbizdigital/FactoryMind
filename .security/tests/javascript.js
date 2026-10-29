// Parsed by Semgrep rule tests only; this file is never executed.
function unsafeEvaluation(code) {
  // ruleid: factorymind-no-dynamic-code
  return eval(code);
}
function unsafeConstruction(code) {
  // ruleid: factorymind-no-dynamic-code
  return new Function(code);
}
function safeParsing(text) {
  // ok: factorymind-no-dynamic-code
  return JSON.parse(text);
}
async function unsafeQuery(request, db) {
  const input = await request.json();
  // ruleid: factorymind-request-to-raw-sql
  db.exec(input.query);
}
async function safeQuery(request, db) {
  const input = await request.json();
  // ok: factorymind-request-to-raw-sql
  db.prepare('SELECT id FROM assets WHERE id = ?').get(input.id);
}
function unsafeTls() {
  // ruleid: factorymind-no-disabled-tls
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}
function secureTls() {
  // ok: factorymind-no-disabled-tls
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '1';
}
