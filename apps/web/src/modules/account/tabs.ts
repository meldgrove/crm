export const ACCOUNT_TABS = ["profile", "preferences", "security"] as const;
export type AccountTab = (typeof ACCOUNT_TABS)[number];
