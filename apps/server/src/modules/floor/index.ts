/** Public interface of the floor module (other modules import only from here). */
export {
  customerFloorRoutes,
  resolveEntry,
  setGuestCookie,
  type CustomerFloorOptions,
} from './customer.ts';
export { locationChoices, setSessionLocation } from './locations.ts';
export { KITCHEN_STATE_SQL, type KitchenState } from './view.ts';
export { floorRoutes, type FloorRouteOptions } from './routes.ts';
export {
  expireSession,
  guestFromToken,
  lockActiveSession,
  openOrJoinFromQr,
  selfOrderEntry,
  openStaffSession,
  requestBill,
  cancelSession,
  openTakeawaySession,
  scanStaleSessions,
  setCheckoutLocked,
  settleSession,
  type EntryPoint,
  type GuestContext,
  type SessionRow,
} from './sessions.ts';
export { ENTRY_COOKIE, GUEST_COOKIE, GUEST_TTL_SECONDS, looksLikeToken } from './tokens.ts';
