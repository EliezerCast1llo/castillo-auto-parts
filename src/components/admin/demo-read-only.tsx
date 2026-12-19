import type { ComponentProps, ReactNode } from "react";
import { isDemoMode } from "@/lib/site-mode";

export function DemoReadOnly({ children }: { children: ReactNode }) {
  if (!isDemoMode()) return <>{children}</>;
  return <fieldset disabled className="contents">{children}</fieldset>;
}

export function AdminMutationForm({ children, ...props }: ComponentProps<"form">) {
  // Keep the form's direct children: grid/space utilities depend on that structure.
  return <DemoReadOnly><form {...props}>{children}</form></DemoReadOnly>;
}
