import "./styles.css";

// Guest links carry a private fragment. Strip it before loading a router,
// analytics or staff code. Guest links opened in the same tab can differ only
// by fragment, so keep handling those without a full navigation.
const eventId = window.location.pathname.match(/^\/e\/([0-9a-f-]+)$/i)?.[1];
if (eventId) {
  function takeToken() {
    const token = window.location.hash.slice(1);
    if (token) window.history.replaceState(null, "", window.location.pathname + window.location.search);
    return token;
  }
  let token = takeToken();
  let mount: ((token: string) => void) | undefined;
  window.addEventListener("hashchange", () => {
    token = takeToken();
    mount?.(token);
  });
  void import("./modules/events/guest").then(({ guestPage }) => {
    mount = guestPage(eventId);
    mount(token);
  });
} else {
  void import("./staff");
}
