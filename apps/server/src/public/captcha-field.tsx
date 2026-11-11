import type { Locale } from "@crm/shared/locales";
import { publicT } from "./i18n";
import { CAPTCHA_FIELD, CAPTCHA_REFRESH_PATH, type CaptchaChallenge, type CaptchaFailure } from "./captcha";

/**
 * The security check of a public form. Place it inside `<form data-captcha>`
 * and load the solver with `PublicLayout scripts={[CAPTCHA_SCRIPT]}`. The
 * script solves the challenge in the background, keeps the submit button
 * disabled meanwhile and announces progress in the status line. Without
 * JavaScript, the `<noscript>` notice explains why the form can't be sent.
 */
export function CaptchaField(props: { challenge: CaptchaChallenge; locale: Locale; error?: string }) {
  const t = publicT(props.locale);
  return (
    <div
      class="captcha"
      data-captcha-field
      data-challenge={props.challenge.token}
      data-expires-in={String(props.challenge.expiresIn)}
      data-refresh-url={CAPTCHA_REFRESH_PATH}
      data-msg-solving={t("captchaSolving")}
      data-msg-done={t("captchaDone")}
      data-msg-failed={t("captchaFailed")}
    >
      <input type="hidden" name={CAPTCHA_FIELD} value="" data-captcha-input />
      <p class="hint captcha-status" role="status" data-captcha-status></p>
      {props.error ? <p class="error">{props.error}</p> : null}
      <noscript>
        <p class="alert">{t("captchaNoscript")}</p>
      </noscript>
    </div>
  );
}

/** The message for a failed check, for the form's error summary. */
export function captchaErrorMessage(locale: Locale, reason: CaptchaFailure): string {
  return publicT(locale)(reason === "expired" ? "captchaExpired" : "captchaInvalid");
}
