/**
 * A read-only security review of one workspace: what to fix, ranked, with the remedy.
 * Every check reads rows bounded by the account caps (members, tokens, webhooks,
 * invitations) or counts through an index, so a report costs a handful of small queries.
 */
export {
  type Severity,
  type PostureFinding,
  type PostureGrade,
  type PostureReport,
  postureScore,
  postureGrade,
  securityPosture,
} from './report';
export { postureCheckIds } from './checks';
