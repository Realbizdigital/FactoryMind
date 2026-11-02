/**
 * Who does the maintenance work. Crafts are the trades a workspace plans by (mechanical,
 * electrical, instrumentation...); technicians are workspace members or named contractors,
 * with the crafts they hold and the hours they are available each week. Neither is
 * deleted: retiring one keeps it on the work orders and history that name it.
 */
export {
  CRAFT_LIMIT,
  type Craft,
  listCrafts,
  getCraft,
  craftId,
  nextCraftId,
  createCraft,
  patchCraft,
} from './crafts';
export {
  TECHNICIAN_LIMIT,
  type Technician,
  getTechnician,
  listTechnicians,
  workspacePeople,
  memberTechnician,
  allTechnicians,
  activeTechnician,
  assertHoldsCraft,
  createTechnician,
  patchTechnician,
  retireMemberTechnician,
} from './roster';
