import { getSessionAdminUser } from "@/lib/admin-auth";
import { auth } from "@/lib/auth";
import { renderDtePdf } from "@/lib/dte/pdf";
import { deliverableFileName, loadDeliverable, receiverJson } from "@/lib/dte/representation";
import { logError } from "@/lib/logger";
import { verifyOrderAccessToken } from "@/lib/order-access-token";

export const dynamic = "force-dynamic";

const ADMIN_ROLES = new Set(["ADMIN", "SALES", "WAREHOUSE", "SUPPORT", "ACCOUNTING"]);

/**
 * Descarga del DTE sellado, en PDF o JSON. Lo puede bajar quien puede ver la orden: el
 * personal que ve pedidos en el panel, el cliente con sesion dueno de la orden, o quien tenga
 * el enlace con token de la orden (compras como invitado). A cualquier otro se le responde
 * 404, sin revelar si el documento existe.
 */
export async function GET(request: Request, { params }: { params: Promise<{ invoiceId: string; format: string }> }) {
  const { invoiceId, format } = await params;
  const notFound = () => new Response("No encontrado", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (format !== "pdf" && format !== "json") return notFound();

  const deliverable = await loadDeliverable(invoiceId);
  if (!deliverable) return notFound();
  const { order } = deliverable.invoice;

  const token = new URL(request.url).searchParams.get("token") ?? undefined;
  const allowed = verifyOrderAccessToken(token, order.accessTokenHash)
    || verifyOrderAccessToken(token, order.emailAccessTokenHash)
    || await (async () => {
      const admin = await getSessionAdminUser();
      if (admin && ADMIN_ROLES.has(admin.role)) return true;
      const session = await auth();
      return Boolean(order.userId && session?.user?.id === order.userId);
    })();
  if (!allowed) return notFound();

  try {
    const body = format === "pdf" ? new Uint8Array(await renderDtePdf(deliverable)) : receiverJson(deliverable);
    return new Response(body, {
      headers: {
        "Content-Type": format === "pdf" ? "application/pdf" : "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${deliverableFileName(deliverable, format)}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    await logError({ context: "dte_delivery", outcome: "failed" }, error);
    return new Response("No se pudo generar el documento", { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
