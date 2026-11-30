/**
 * Staff roles, lowest to highest. Kept apart from the zod schemas so a small app shell (the back
 * office's sign-in and menu) can check roles without loading the schemas. Re-exported by schemas.ts.
 */
export const ROLES = ['cashier', 'manager', 'admin'] as const;
export type Role = (typeof ROLES)[number];

/** Higher number = more permissions. */
export const ROLE_RANK: Record<Role, number> = { cashier: 1, manager: 2, admin: 3 };

export function roleAtLeast(role: Role, required: Role): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[required];
}
