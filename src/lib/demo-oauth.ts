import "server-only";
import { db } from "./db";
import { isDemoMode } from "./site-mode";

export async function isDemoOAuthSignInAllowed(provider?: string, providerAccountId?: string) {
  if (!isDemoMode() || provider !== "google") return true;
  if (!providerAccountId) return false;
  const account = await db.account.findUnique({
    where: { provider_providerAccountId: { provider, providerAccountId } },
    select: { user: { select: { isActive: true } } },
  });
  return account?.user.isActive === true;
}
