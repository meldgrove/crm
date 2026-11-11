/** The administrator the global setup creates in an empty database. */
export const ADMIN = {
  organizationName: "Example Nonprofit",
  name: "Avery Admin",
  email: "admin@example.org",
  password: "e2e-admin-password",
};

const baseURL = new URL(process.env.E2E_BASE_URL ?? "http://localhost:3000");

/**
 * Saved sign-in of the administrator; use with `test.use({ storageState: ADMIN_STATE })`.
 * One file per application port, so test runs against different stacks don't overwrite
 * each other's session.
 */
export const ADMIN_STATE = `e2e/.auth/admin-${baseURL.port || "default"}.json`;
