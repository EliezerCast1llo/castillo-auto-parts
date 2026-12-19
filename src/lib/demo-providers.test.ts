import { afterEach, expect, it, vi } from "vitest";
import { getPaymentProvider } from "./payments";
import { isMockPaymentAvailable } from "./payments/mock-access";
import { getShippingProvider, getShippingRates, unavailableShippingProvider } from "./shipping";
import { boxfulAccessToken, boxfulHttp, boxfulRequest } from "./boxful/client";
import { confirmMockPayment } from "../app/(storefront)/[locale]/payments/mock/[externalPaymentId]/actions";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
it("disables payments and shipping even when providers are configured", async () => {
  vi.stubEnv("SITE_MODE", "demo");
  vi.stubEnv("PAYMENT_PROVIDER", "wompi");
  vi.stubEnv("SHIPPING_PROVIDER", "boxful");
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  expect(() => getPaymentProvider()).toThrow("disabled in demo");
  expect(() => getPaymentProvider("mock", "development")).toThrow("disabled in demo");
  expect(isMockPaymentAvailable()).toBe(false);
  await expect(confirmMockPayment(new FormData())).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  expect(getShippingProvider()).toBe(unavailableShippingProvider);
  const provider = { getRates: vi.fn() };
  expect(await getShippingRates({ destination: { addressLine1: "Demo", city: "Demo", department: "Demo", landmark: "Demo", latitude: 13, longitude: -89 }, packages: [], totalWeightGrams: 0 }, provider)).toEqual([]);
  expect(provider.getRates).not.toHaveBeenCalled();
  for (const operation of [() => boxfulHttp("/states"), () => boxfulAccessToken(), () => boxfulRequest("/shipment")]) {
    await expect(operation()).rejects.toThrow("disabled in demo");
  }
  expect(fetch).not.toHaveBeenCalled();
});
