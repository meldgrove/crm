export const MAILING_STEPS = ["content", "audience", "review"] as const;
export type MailingStep = (typeof MAILING_STEPS)[number];
