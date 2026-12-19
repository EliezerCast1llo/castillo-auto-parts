import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const f = vi.hoisted(() => ({
  db: vi.fn(() => { throw new Error("Unexpected database operation"); }),
  account: vi.fn(), auth: vi.fn(), cart: vi.fn(), provider: vi.fn(),
  admin: vi.fn(async () => ({ id: "demo-admin", role: "ADMIN", email: "demo@example.com" })),
}));
vi.mock("./db", () => ({ db: new Proxy({}, { get: (_target, key) => {
  if (key === "account") return { findUnique: f.account };
  if (String(key).startsWith("$")) return f.db;
  return new Proxy({}, { get: () => f.db });
} }) }));
vi.mock("next-auth", () => ({ AuthError: class extends Error {} }));
vi.mock("./auth", () => ({ auth: f.auth, signIn: vi.fn() }));
vi.mock("./cart", () => ({ getCart: f.cart, clearCart: vi.fn() }));
vi.mock("./payments", () => ({ getPaymentProvider: f.provider }));
vi.mock("./admin-auth", () => ({ requireAdminRole: f.admin, getAdminUserForHandler: async () => ({ user: await f.admin() }) }));
vi.mock("./i18n/action-locale", () => ({ getActionLocale: async () => "en" }));
vi.mock("./i18n/navigation", () => ({ redirect: (value: unknown) => { throw new Error(JSON.stringify(value)); } }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`); }, notFound: () => { throw new Error("404"); } }));

import { createGuestCheckoutFromCart } from "./orders";
import { createGuestOrder } from "../app/(storefront)/[locale]/checkout/actions";
import { registerCustomer } from "./auth-user";
import { registerAction } from "./actions/auth-register";
import { createStockAlertRequest } from "./stock-alerts";
import { isDemoOAuthSignInAllowed } from "./demo-oauth";
import { POST as wompi } from "../app/api/webhooks/wompi/route";
import { POST as boxful } from "../app/api/webhooks/boxful/route";
import { POST as rates } from "../app/api/shipping/rates/route";
import { POST as upload } from "../app/api/admin/upload-image/route";
import { DELETE as removeImage } from "../app/api/admin/delete-image/route";
import * as products from "../app/(admin)/admin/products/actions";
import * as imports from "../app/(admin)/admin/products/import/actions";
import * as orders from "../app/(admin)/admin/orders/[orderNumber]/actions";
import * as users from "../app/(admin)/admin/users/actions";
import * as settings from "../app/(admin)/admin/settings/actions";
import * as fiscal from "../app/(admin)/admin/settings/fiscal/actions";
import * as dte from "../app/(admin)/admin/dte/actions";
import * as shipping from "../app/(admin)/admin/boxful/actions";
import * as alerts from "../app/(admin)/admin/stock-alerts/actions";

beforeEach(() => { vi.clearAllMocks(); vi.stubEnv("SITE_MODE", "demo"); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("demo rejects mutations at server boundaries", () => {
  it("blocks checkout before even reading the cart, resolving a provider or writing data", async () => {
    expect(await createGuestCheckoutFromCart(new FormData(), "existing-user", "replayed-key")).toEqual({ status: "demo_disabled" });
    await expect(createGuestOrder(new FormData())).rejects.toThrow("demo_disabled");
    expect(f.auth).not.toHaveBeenCalled();
    expect(f.cart).not.toHaveBeenCalled();
    expect(f.provider).not.toHaveBeenCalled();
    expect(f.db).not.toHaveBeenCalled();
  });
  it("rejects registration and stock alerts before validation, personal-data writes or login", async () => {
    expect(await registerCustomer({ name: "Demo", email: "demo@example.com", password: "fictional-password" })).toEqual({ status: "demo_disabled" });
    await expect(registerAction(new FormData())).rejects.toThrow("demo_disabled");
    expect(await createStockAlertRequest(new FormData())).toBe("demo_disabled");
    expect(f.db).not.toHaveBeenCalled();
  });
  it("OAuth accepts only already linked, active accounts in demo", async () => {
    f.account.mockResolvedValue(null);
    expect(await isDemoOAuthSignInAllowed("google", "new-profile")).toBe(false);
    f.account.mockResolvedValue({ user: { isActive: true } });
    expect(await isDemoOAuthSignInAllowed("google", "existing-profile")).toBe(true);
    f.account.mockResolvedValue({ user: { isActive: false } });
    expect(await isDemoOAuthSignInAllowed("google", "disabled-profile")).toBe(false);
    f.account.mockClear();
    expect(await isDemoOAuthSignInAllowed("credentials")).toBe(true);
    vi.stubEnv("SITE_MODE", "");
    expect(await isDemoOAuthSignInAllowed("google", "new-profile")).toBe(true);
    expect(f.account).not.toHaveBeenCalled();
  });
  it("webhooks and quotes return before parsing, credentials or database access", async () => {
    for (const handler of [wompi, boxful]) {
      const response = await handler(new Request("https://shop.example.com/api/webhooks/demo", { method: "POST", body: "invalid" }));
      expect(response.status).toBe(404);
    }
    const response = await rates(new Request("https://shop.example.com/api/shipping/rates", { method: "POST", body: "invalid" }));
    expect(await response.json()).toEqual({ rates: [], reason: "demo_disabled" });
    expect(f.provider).not.toHaveBeenCalled();
    expect(f.db).not.toHaveBeenCalled();
  });
  it.each(Object.entries({ ...products, ...imports, ...orders, ...users, ...settings, ...fiscal, ...dte, ...shipping, ...alerts }))(
    "blocks authenticated admin action %s before side effects", async (_name, action) => {
      await expect(Reflect.apply(action, undefined, [new FormData(), new FormData()])).rejects.toThrow("demo_read_only");
      expect(f.admin).toHaveBeenCalled();
      expect(f.db).not.toHaveBeenCalled();
    },
  );
  it("blocks both image mutation endpoints for an authenticated admin", async () => {
    for (const handler of [upload, removeImage]) {
      const response = await handler(new NextRequest("https://shop.example.com/api/admin/image", { method: "POST" }));
      expect(response.status).toBe(403);
    }
    expect(f.db).not.toHaveBeenCalled();
  });
});
