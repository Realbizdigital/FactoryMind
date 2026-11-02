/**
 * Energy isolation (lockout/tagout) and permits to work. An asset may carry an isolation
 * procedure: the ordered points where its hazardous energy is isolated, each with how to
 * isolate it and how to prove it is. Work on such an asset runs under a permit issued for
 * its work order, which copies the procedure and records, point by point, who applied,
 * verified and later removed each isolation, and when.
 *
 * The records support a site's lockout/tagout practice; they do not replace physical locks,
 * tags or the people who check them. The schema itself (migrations 23 and 26) refuses to
 * start work that is not isolated, to complete, cancel or move work under a permit in force,
 * and to close or cancel a permit with an isolation still applied, so no code path can skip
 * those checks.
 */
export {
  type EnergyType,
  type IsolationPoint,
  type IsolationProcedure,
  type IsolationStepName,
  type IsolationStep,
  type PermitIsolation,
  type PermitStatus,
  type Permit,
  permitNumber,
  permitIsolation,
  type PermitRecord,
} from './records';
export {
  ISOLATION_POINT_LIMIT,
  getIsolationProcedure,
  patchIsolationProcedure,
} from './procedures';
export {
  ORDER_PERMIT_LIMIT,
  PERMIT_LIMIT,
  getPermit,
  listPermits,
  allPermits,
  issuePermit,
} from './permits';
export { recordIsolationStep, closePermit } from './steps';
export {
  ORDER_ISOLATION_COLUMNS,
  type OrderIsolation,
  orderIsolation,
  assertPermitAllows,
  type PermitAuthority,
  cancelOrderPermit,
} from './order-guard';
