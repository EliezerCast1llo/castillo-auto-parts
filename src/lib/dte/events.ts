/** Vocabulario cerrado de `DteEvent.type`: la bitacora de cada documento. */
export const DTE_EVENT_TYPES = [
  "created",
  "signed",
  "sign_failed",
  "transmit_result",
  "reconcile_consulta",
  "contingency_marked",
  "contingency_event_result",
  "contingency_lot_sent",
  "contingency_lot_result",
  "void_requested",
  "void_result",
  "reversal_deferred",
  "manual_retry",
  "delivered",
  "delivery_failed",
  "void_notified",
  "superseded",
] as const;
export type DteEventType = (typeof DTE_EVENT_TYPES)[number];
