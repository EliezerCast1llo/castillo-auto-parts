import { isDemoMode } from "../site-mode";
import { assertPaymentProviderAllowed } from ".";

export function isMockPaymentAvailable() {
  if (isDemoMode()) return false;
  if ((process.env.PAYMENT_PROVIDER?.trim() || "mock") !== "mock") return false;

  try {
    assertPaymentProviderAllowed("mock");
    return true;
  } catch {
    return false;
  }
}
