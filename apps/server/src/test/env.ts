/**
 * Environment of every test process. Integration tests use TEST_DATABASE_URL
 * (default: the crm_test database of compose.dev.yaml). Run concurrent test
 * suites against different databases by setting TEST_DATABASE_URL.
 */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://crm:crm@localhost:55433/crm_test";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.APP_URL = "http://localhost:3000";
process.env.AUTH_SECRET ??= "test-secret-test-secret-test-secret-1234";
process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.LOG_LEVEL = "silent";
process.env.SMTP_URL ??= "smtp://localhost:1025";
process.env.MAIL_FROM ??= "CRM Test <crm@example.org>";
