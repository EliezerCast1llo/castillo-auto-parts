import "server-only";
import { redirect } from "next/navigation";
import { isDemoMode } from "./site-mode";

/** Call after role authorization, before any admin mutation or provider operation. */
export function assertAdminWriteEnabled() {
  if (isDemoMode()) redirect("/admin/orders?estado=demo_read_only");
}
