/**
 * Permisos del panel por prefijo. El más específico va primero: el comodín
 * `/admin` dejaría pasar a cualquier rol del panel.
 */
export const ADMIN_ROUTE_ROLES: Array<{ prefix: string; roles: string[] }> = [
  { prefix: "/admin/users", roles: ["ADMIN"] },
  { prefix: "/admin/settings", roles: ["ADMIN"] },
  { prefix: "/admin/boxful", roles: ["ADMIN", "ACCOUNTING"] },
  { prefix: "/admin/dte", roles: ["ADMIN", "ACCOUNTING"] },
  { prefix: "/admin/audit", roles: ["ADMIN"] },
  { prefix: "/admin/products", roles: ["ADMIN", "MARKETING"] },
  { prefix: "/admin/stock-alerts", roles: ["ADMIN", "SUPPORT", "WAREHOUSE"] },
  { prefix: "/admin/orders", roles: ["ADMIN", "SALES", "WAREHOUSE", "SUPPORT", "ACCOUNTING"] },
  {
    prefix: "/admin",
    roles: ["ADMIN", "SALES", "WAREHOUSE", "SUPPORT", "ACCOUNTING", "MARKETING"],
  },
];

export function isRoleAllowedForAdminPath(role: string, pathname: string): boolean {
  for (const entry of ADMIN_ROUTE_ROLES) {
    if (pathname.startsWith(entry.prefix)) return entry.roles.includes(role);
  }
  return false;
}
