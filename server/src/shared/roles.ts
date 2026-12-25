export const USER_ROLES = ['CUSTOMER', 'VENDOR', 'ADMIN_OPS', 'SUPER_ADMIN'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const ADMIN_ROLES: ReadonlyArray<UserRole> = ['ADMIN_OPS', 'SUPER_ADMIN'];

export function isAdminRole(roles: readonly UserRole[]): boolean {
  return roles.some((role) => ADMIN_ROLES.includes(role));
}

export function hasRole(roles: readonly UserRole[], target: UserRole): boolean {
  return roles.includes(target);
}

export function isOrdinaryAccountOnly(roles: readonly UserRole[]): boolean {
  return !roles.includes('ADMIN_OPS') && !roles.includes('SUPER_ADMIN');
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export function buildPaginationMeta(page: number, limit: number, total: number): PaginationMeta {
  return {
    page,
    limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}
