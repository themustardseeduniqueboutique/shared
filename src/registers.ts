/**
 * Register kinds. Every sale belongs to a register, so the register's kind is the sales channel:
 *  - 'store':  a till in the shop (Windows app or web register)
 *  - 'online': the website. WooCommerce sends its orders to the API with this register's key, so
 *              reports can split online from in-store sales (like Erply's e-commerce point of sale).
 */
export const REGISTER_KINDS = ['store', 'online'] as const;
export type RegisterKind = (typeof REGISTER_KINDS)[number];

export const REGISTER_KIND_LABELS: Record<RegisterKind, string> = {
  store: 'In-store register',
  online: 'Online store (website)',
};

/** Short channel names for reports. */
export const CHANNEL_LABELS: Record<RegisterKind, string> = {
  store: 'In-store',
  online: 'Online',
};

/** staffUserId the website puts on its orders (there is no cashier). */
export const WEBSITE_STAFF_ID = 'website';
