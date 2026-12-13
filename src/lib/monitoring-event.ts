import { isOperationalErrorCode, OperationalError } from "./operational-error";

/** The complete telemetry schema. Never copy an Error, request or caller object. */
export const MONITORING_OPERATIONS = [
  "checkout", "wompi_webhook", "boxful_webhook", "boxful_label", "boxful_alert", "reconciliation",
  "reservation_cron", "server_unhandled", "client_unhandled", "unknown",
  "admin-action", "admin-settings-action", "sendPasswordResetEmail", "catalog-data-source",
  "createGuestCheckoutFromCart", "clearGuestCartAfterPendingOrder", "createStockAlertRequest",
  "paymentWebhookRejected", "paidOrderRequiresManualReview", "logFailedEmail", "sendOrderConfirmationEmail",
  "rate_limit_provider", "shipping_rates", "dte_issue", "dte_reconcile", "dte_delivery",
] as const;
const outcomes = ["started", "completed", "failed", "rejected", "manual_review", "invalid_signature", "invalid", "not_found", "processed", "duplicate", "already_processed", "client_error", "client_rejection", "client_boundary", "pending_overdue"];
export type MonitoringOperation = typeof MONITORING_OPERATIONS[number];
export type MonitoringLevel = "error" | "warn" | "info";
export type SafeMonitoringEvent = ReturnType<typeof sanitizeMonitoringEvent>;

export function sanitizeMonitoringEvent(level: MonitoringLevel, input: Record<string, unknown>) {
  const context = MONITORING_OPERATIONS.includes(input.context as MonitoringOperation)
    ? input.context as MonitoringOperation : "unknown";
  // IDs come from our process, never user/order/provider IDs or request headers.
  const correlationId = typeof input.correlationId === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(input.correlationId)
    ? input.correlationId : crypto.randomUUID();
  return {
    level, context, correlationId, timestamp: new Date().toISOString(),
    outcome: typeof input.outcome === "string" && outcomes.includes(input.outcome) ? input.outcome : "failed",
    ...(isOperationalErrorCode(input.errorCode) ? { errorCode: input.errorCode } : {}),
  };
}

/** Known integration codes may reach telemetry; generic diagnostic codes stay local. */
export function localErrorCode(error: unknown) {
  if (error instanceof OperationalError && isOperationalErrorCode(error.code)) return error.code;
  if (error === undefined) return "UNCLASSIFIED_ERROR";
  if (!(error instanceof Error)) return "NON_ERROR_THROWN";
  switch (error.name) {
    case "TypeError": return "TYPE_ERROR";
    case "RangeError": return "RANGE_ERROR";
    case "SyntaxError": return "SYNTAX_ERROR";
    case "ReferenceError": return "REFERENCE_ERROR";
    case "PrismaClientKnownRequestError": return "DATABASE_REQUEST_ERROR";
    case "PrismaClientInitializationError": return "DATABASE_INITIALIZATION_ERROR";
    default: return "INTERNAL_ERROR";
  }
}
