"use server";

import { isDemoMode } from "@/lib/site-mode";
import { logInfo, logError, observeOperation } from "@/lib/logger";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getActionLocale } from "@/lib/i18n/action-locale";
import { redirect as localeRedirect } from "@/lib/i18n/navigation";
import { auth } from "@/lib/auth";
import {
  CHECKOUT_RETRY_KEY_COOKIE,
  CHECKOUT_RETRY_KEY_MAX_AGE_SECONDS,
  normalizeCheckoutIdempotencyKey,
  shouldPreserveRetryKey,
} from "@/lib/checkout-idempotency";
import { db } from "@/lib/db";
import { createGuestCheckoutFromCart } from "@/lib/orders";

export async function createGuestOrder(formData: FormData) {
  if (isDemoMode()) {
    const locale = await getActionLocale();
    localeRedirect({ href: { pathname: "/checkout", query: { estado: "demo_disabled" } }, locale });
  }
  const session = await auth();
  const userId = session?.user?.id;
  const idempotencyKey = normalizeCheckoutIdempotencyKey(formData.get("idempotencyKey"));

  // Para usuarios autenticados, usamos sus datos del perfil directamente
  // para no depender de hidden inputs ni requerir que tengan teléfono cargado.
  if (userId) {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { name: true, email: true, phone: true },
    });
    if (user) {
      formData.set("customerName", user.name ?? "Cliente");
      formData.set("customerEmail", user.email);
      formData.set("customerPhone", user.phone ?? "00000000");
    }
  }

  const locale = await getActionLocale();
  const result = await observeOperation("checkout", async () => {
    const outcome = await createGuestCheckoutFromCart(formData, userId, idempotencyKey, false, locale);
    if (outcome.status === "db_unavailable" || outcome.status === "payment_unavailable") {
      await logError({ context: "checkout", outcome: "failed" });
    } else {
      await logInfo({ context: "checkout", outcome: "completed" });
    }
    return outcome;
  });
  const cookieStore = await cookies();

  // La cookie de reintento se conserva SOLO en duplicate_in_progress. En cualquier
  // otro desenlace (created, errores terminales, carrito vacío) se limpia, para que
  // una key vieja no quede colgada y el próximo checkout la adopte por error.
  if (shouldPreserveRetryKey(result.status, Boolean(idempotencyKey)) && idempotencyKey) {
    cookieStore.set(CHECKOUT_RETRY_KEY_COOKIE, idempotencyKey, {
      httpOnly: true,
      maxAge: CHECKOUT_RETRY_KEY_MAX_AGE_SECONDS,
      path: "/",
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    });
  } else {
    cookieStore.delete(CHECKOUT_RETRY_KEY_COOKIE);
  }

  if (result.status === "created") {
    // URL del proveedor de pagos: absoluta y ajena al ruteo de idiomas.
    redirect(result.checkoutUrl);
  }


  if (result.status === "empty_cart" || result.status === "stock_issue") {
    localeRedirect({ href: { pathname: "/cart", query: { estado: result.status } }, locale });
  }

  localeRedirect({ href: { pathname: "/checkout", query: { estado: result.status } }, locale });
}
