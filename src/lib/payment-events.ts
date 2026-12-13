import {
  OrderStatus,
  PaymentStatus as PrismaPaymentStatus,
  Prisma,
} from "@prisma/client";
import { ensureBoxfulShipment } from "./boxful/shipments";
import { db } from "./db";
import { sendOrderConfirmationEmail } from "./email/transactional";
import type { OrderConfirmationEmailInput } from "./email/templates";
import { buildAbsoluteAppUrl } from "./email/templates";
import { confirmInventoryReservation } from "./inventory-reservations";
import { logWarn } from "./logger";
import {
  buildOrderAccessHref,
  createOrderAccessToken,
  hashOrderAccessToken,
} from "./order-access-token";
import type { PaymentWebhookEvent } from "./payments";
import { ensureOrderDte } from "./dte/emit";
import { defaultLocale } from "@/lib/i18n/config";
import { isLocale } from "@/lib/i18n/params";

export type ProcessPaymentEventResult =
  | { status: "already_processed" | "duplicate" | "manual_review" | "processed" }
  | { reason: string; status: "invalid" | "not_found" | "rejected" };

export async function processPaymentWebhookEvent(
  event: PaymentWebhookEvent,
  { expectedProduction }: { expectedProduction?: boolean } = {},
): Promise<ProcessPaymentEventResult> {
  const structuralError = validateEventStructure(event);
  if (structuralError) return { reason: structuralError, status: "invalid" };

  const payment = await db.payment.findFirst({
    include: {
      order: {
        select: {
          id: true,
          orderNumber: true,
          totalCents: true,
        },
      },
    },
    where: {
      OR: [
        { externalPaymentId: event.externalPaymentId },
        { order: { orderNumber: event.externalReference } },
      ],
      provider: event.provider,
    },
  });

  if (!payment) return { reason: "payment_not_found", status: "not_found" };

  const validationError = validateEventAgainstPayment(event, payment, expectedProduction);
  if (validationError) {
    logWarn({
      context: "paymentWebhookRejected",
      outcome: "rejected",
      orderId: payment.order.id,
      reason: validationError,
    });
    return recordRejectedPaymentEvent(payment.id, event, validationError);
  }

  if (event.status !== "PAID") {
    return recordRejectedPaymentEvent(payment.id, event, "unsupported_payment_status");
  }

  const emailAccessToken = createOrderAccessToken();
  try {
    const result = await db.$transaction(async (tx) => {
      await tx.paymentEvent.create({
        data: {
          eventType: event.eventType,
          externalEventId: event.externalEventId,
          isValid: true,
          payloadJson: toJsonPayload(event.rawPayload),
          paymentId: payment.id,
          provider: event.provider,
        },
      });

      const currentPayment = await tx.payment.findUniqueOrThrow({
        include: {
          order: {
            include: {
              // Las snapshots y no el producto vivo: el correo tiene que decir
              // qué se compró y a qué precio, aunque el producto cambie después.
              items: {
                select: {
                  lineTotalCents: true,
                  productId: true,
                  productNameSnapshot: true,
                  quantity: true,
                  skuSnapshot: true,
                },
              },
              shipment: { select: { method: true } },
            },
          },
        },
        where: { id: payment.id },
      });

      if (
        currentPayment.status === PrismaPaymentStatus.PAID ||
        currentPayment.status === PrismaPaymentStatus.REFUNDED
      ) {
        return { status: "already_processed" as const };
      }

      if (currentPayment.order.status !== OrderStatus.PAYMENT_PROCESSING) {
        await tx.payment.update({
          data: {
            externalPaymentId: event.externalPaymentId,
            externalReference: event.externalReference,
            paidAt: event.occurredAt ?? new Date(),
            rawStatus: "PAID_AFTER_RESERVATION_RELEASED",
            status: PrismaPaymentStatus.PAID,
          },
          where: { id: currentPayment.id },
        });
        return { status: "manual_review" as const };
      }

      const paidAt = event.occurredAt ?? new Date();
      const orderClaim = await tx.order.updateMany({
        data: {
          emailAccessTokenHash: hashOrderAccessToken(emailAccessToken),
          paidAt,
          reservationExpiresAt: null,
          status: OrderStatus.PAID_PENDING_SHIPMENT,
        },
        where: {
          id: currentPayment.order.id,
          status: OrderStatus.PAYMENT_PROCESSING,
        },
      });
      if (orderClaim.count !== 1) {
        return { status: "already_processed" as const };
      }

      await confirmInventoryReservation(tx, currentPayment.order.items);
      await tx.payment.update({
        data: {
          externalPaymentId: event.externalPaymentId,
          externalReference: event.externalReference,
          paidAt,
          rawStatus: event.status,
          status: PrismaPaymentStatus.PAID,
        },
        where: { id: currentPayment.id },
      });
      await tx.shipment.updateMany({
        data: { status: "PENDING" },
        where: { orderId: currentPayment.order.id },
      });

      // El idioma sale de la orden y no del request: este camino nace en el
      // webhook del proveedor de pagos, que no trae ni segmento de idioma ni
      // cookie del cliente.
      const orderLocale = isLocale(currentPayment.order.locale)
        ? currentPayment.order.locale
        : defaultLocale;

      return {
        email: {
          customerEmail: currentPayment.order.customerEmail,
          customerName: currentPayment.order.customerName,
          locale: orderLocale,
          fulfillmentMethod: toFulfillmentMethod(currentPayment.order.shipment?.method),
          items: currentPayment.order.items.map((item) => ({
            lineTotalCents: item.lineTotalCents,
            name: item.productNameSnapshot,
            quantity: item.quantity,
            sku: item.skuSnapshot,
          })),
          orderNumber: currentPayment.order.orderNumber,
          orderUrl: buildAbsoluteAppUrl(
            buildOrderAccessHref(currentPayment.order.orderNumber, emailAccessToken),
            orderLocale,
          ),
          shippingCents: currentPayment.order.shippingCents,
          subtotalCents: currentPayment.order.subtotalCents,
          totalCents: currentPayment.order.totalCents,
        },
        status: "processed" as const,
      };
    });

    if (result.status === "processed") {
      await ensureBoxfulShipment(payment.order.orderNumber);
      // Nunca lanza y no bloquea la orden: un DTE pendiente lo retoma el cron.
      await ensureOrderDte(payment.order.orderNumber);
      await sendOrderConfirmationEmail(result.email);
    }
    if (result.status === "manual_review") {
      logWarn({
        context: "paidOrderRequiresManualReview",
        outcome: "manual_review",
        orderId: payment.order.id,
      });
    }
    return { status: result.status };
  } catch (error) {
    if (isUniqueConstraintError(error)) return { status: "duplicate" };
    throw error;
  }
}


/**
 * Angosta el método de envío al union que espera el correo.
 *
 * `Shipment.method` es `String` en el schema, así que una fila escrita a mano
 * podría traer cualquier cosa. Lo desconocido vuelve `null` y el correo omite
 * la línea en vez de mostrar un valor crudo al cliente.
 */
function toFulfillmentMethod(
  method: string | null | undefined,
): OrderConfirmationEmailInput["fulfillmentMethod"] {
  if (method === "PICKUP" || method === "LOCAL_DELIVERY" || method === "NATIONAL_SHIPPING") {
    return method;
  }

  return null;
}

function validateEventStructure(event: PaymentWebhookEvent) {
  if (!event.isValid) return "invalid_payload";
  if (!event.externalEventId) return "missing_event_id";
  if (!event.externalPaymentId) return "missing_payment_id";
  if (!event.externalReference) return "missing_reference";
  if (event.amountCents === undefined) return "missing_amount";
  return undefined;
}

function validateEventAgainstPayment(
  event: PaymentWebhookEvent,
  payment: {
    amountCents: number;
    order: { orderNumber: string; totalCents: number };
  },
  expectedProduction: boolean | undefined,
) {
  if (event.externalReference !== payment.order.orderNumber) return "reference_mismatch";
  if (
    event.amountCents !== payment.amountCents ||
    event.amountCents !== payment.order.totalCents
  ) {
    return "amount_mismatch";
  }
  if (
    expectedProduction !== undefined &&
    event.isProduction !== expectedProduction
  ) {
    return "environment_mismatch";
  }
  return undefined;
}

async function recordRejectedPaymentEvent(
  paymentId: string,
  event: PaymentWebhookEvent,
  reason: string,
): Promise<ProcessPaymentEventResult> {
  try {
    await db.paymentEvent.create({
      data: {
        eventType: event.eventType,
        externalEventId: event.externalEventId,
        isValid: false,
        payloadJson: {
          payload: toJsonPayload(event.rawPayload),
          rejectionReason: reason,
        },
        paymentId,
        provider: event.provider,
      },
    });
    return { reason, status: "rejected" };
  } catch (error) {
    if (isUniqueConstraintError(error)) return { status: "duplicate" };
    throw error;
  }
}

function isUniqueConstraintError(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function toJsonPayload(value: unknown) {
  return (value ?? {}) as Prisma.InputJsonValue;
}
