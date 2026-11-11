/*
 * Security check of public forms: a self-hosted proof of work, no third-party
 * service. The server issues a signed challenge "salt.challenge.max.expires.signature";
 * the browser finds the number n (0 ≤ n ≤ max) with SHA-256(salt + n) = challenge
 * and submits "challenge-token.n" in the hidden input.
 *
 * Plain JavaScript without dependencies and without inline code (CSP-safe).
 * The same file runs as the Web Worker that does the hashing; without workers
 * it hashes in small chunks on the page. Forms opt in with `data-captcha`;
 * see src/public/captcha.ts and captcha-field.tsx.
 */
/* global self, document, window, Worker, fetch, setTimeout, clearTimeout */
(function () {
  "use strict";

  var K = new Int32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  var W = new Int32Array(64);
  var H = new Int32Array(8);
  var block = new Int32Array(32);

  /** SHA-256 of an ASCII string into H (eight big-endian words). */
  function sha256(text) {
    var length = text.length;
    var words = ((length + 9 + 63) >> 6) << 4;
    if (block.length < words) block = new Int32Array(words);
    var i;
    for (i = 0; i < words; i++) block[i] = 0;
    for (i = 0; i < length; i++) block[i >> 2] |= (text.charCodeAt(i) & 0xff) << (24 - (i & 3) * 8);
    block[length >> 2] |= 0x80 << (24 - (length & 3) * 8);
    block[words - 1] = length * 8;
    H[0] = 0x6a09e667;
    H[1] = 0xbb67ae85;
    H[2] = 0x3c6ef372;
    H[3] = 0xa54ff53a;
    H[4] = 0x510e527f;
    H[5] = 0x9b05688c;
    H[6] = 0x1f83d9ab;
    H[7] = 0x5be0cd19;
    for (var offset = 0; offset < words; offset += 16) {
      var t;
      for (t = 0; t < 16; t++) W[t] = block[offset + t];
      for (t = 16; t < 64; t++) {
        var x = W[t - 15];
        var y = W[t - 2];
        var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
      }
      var a = H[0];
      var b = H[1];
      var c = H[2];
      var d = H[3];
      var e = H[4];
      var f = H[5];
      var g = H[6];
      var h = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[t] + W[t]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g;
        g = f;
        f = e;
        e = (d + t1) | 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0;
      H[1] = (H[1] + b) | 0;
      H[2] = (H[2] + c) | 0;
      H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0;
      H[5] = (H[5] + f) | 0;
      H[6] = (H[6] + g) | 0;
      H[7] = (H[7] + h) | 0;
    }
  }

  function hexWords(hex) {
    var words = new Int32Array(8);
    for (var i = 0; i < 8; i++) words[i] = parseInt(hex.slice(i * 8, i * 8 + 8), 16) | 0;
    return words;
  }

  /** The number in [from, to] whose hash matches, or -1. */
  function search(salt, challenge, from, to) {
    var expected = hexWords(challenge);
    for (var n = from; n <= to; n++) {
      sha256(salt + n);
      if (
        H[0] === expected[0] &&
        H[1] === expected[1] &&
        H[2] === expected[2] &&
        H[3] === expected[3] &&
        H[4] === expected[4] &&
        H[5] === expected[5] &&
        H[6] === expected[6] &&
        H[7] === expected[7]
      ) {
        return n;
      }
    }
    return -1;
  }

  // Worker: hash the whole range and report the number.
  if (typeof document === "undefined") {
    if (typeof self !== "undefined" && typeof self.postMessage === "function") {
      self.onmessage = function (event) {
        var data = event.data || {};
        try {
          self.postMessage({
            number: search(String(data.salt), String(data.challenge), 0, Number(data.max) || 0),
          });
        } catch {
          self.postMessage({ number: -1 });
        }
      };
    }
    return;
  }

  var scriptUrl = document.currentScript ? document.currentScript.src : "";

  function parseChallenge(token) {
    var parts = String(token || "").split(".");
    if (parts.length !== 5 || !/^[0-9a-f]{64}$/.test(parts[1])) return null;
    var max = parseInt(parts[2], 10);
    if (!(max >= 0)) return null;
    return { token: token, salt: parts[0], challenge: parts[1], max: max };
  }

  /** Hashes in chunks on the page so it stays responsive. */
  function solveInChunks(challenge, done) {
    var next = 0;
    var cancelled = false;
    var timer = null;
    function step() {
      if (cancelled) return;
      var end = Math.min(next + 3000, challenge.max);
      var found = search(challenge.salt, challenge.challenge, next, end);
      if (found >= 0 || end >= challenge.max) {
        done(found);
        return;
      }
      next = end + 1;
      timer = setTimeout(step, 0);
    }
    timer = setTimeout(step, 0);
    return {
      cancel: function () {
        cancelled = true;
        clearTimeout(timer);
      },
    };
  }

  function solve(challenge, done) {
    var worker = null;
    if (scriptUrl && typeof Worker === "function") {
      try {
        worker = new Worker(scriptUrl);
      } catch {
        worker = null;
      }
    }
    if (!worker) return solveInChunks(challenge, done);
    var finished = false;
    var fallback = null;
    worker.onmessage = function (event) {
      if (finished) return;
      finished = true;
      worker.terminate();
      var number = event.data && typeof event.data.number === "number" ? event.data.number : -1;
      done(number);
    };
    worker.onerror = function (event) {
      if (event && event.preventDefault) event.preventDefault();
      worker.terminate();
      if (finished) return;
      finished = true;
      fallback = solveInChunks(challenge, done);
    };
    worker.postMessage({ salt: challenge.salt, challenge: challenge.challenge, max: challenge.max });
    return {
      cancel: function () {
        finished = true;
        worker.terminate();
        if (fallback) fallback.cancel();
      },
    };
  }

  function setup(form) {
    var field = form.querySelector("[data-captcha-field]");
    if (!field) return;
    var input = field.querySelector("[data-captcha-input]");
    var status = field.querySelector("[data-captcha-status]");
    var refreshUrl = field.getAttribute("data-refresh-url") || "/public/captcha/challenge";
    var messages = {
      solving: field.getAttribute("data-msg-solving") || "",
      done: field.getAttribute("data-msg-done") || "",
      failed: field.getAttribute("data-msg-failed") || "",
    };
    var state = { solved: false, solving: false, expiresAt: 0, job: null, timer: null, pending: null };

    function buttons() {
      return form.querySelectorAll('button[type="submit"], button:not([type]), input[type="submit"]');
    }
    function setBusy(busy) {
      var list = buttons();
      for (var i = 0; i < list.length; i++) list[i].disabled = busy;
      if (busy) form.setAttribute("aria-busy", "true");
      else form.removeAttribute("aria-busy");
    }
    function say(text) {
      if (status) status.textContent = text;
    }
    function stop() {
      if (state.job) state.job.cancel();
      state.job = null;
      clearTimeout(state.timer);
    }
    function fail() {
      stop();
      state.solving = false;
      state.solved = false;
      state.pending = null;
      setBusy(false);
      say(messages.failed);
    }
    function submit(submitter) {
      if (typeof form.requestSubmit === "function") {
        if (submitter && submitter.form === form) form.requestSubmit(submitter);
        else form.requestSubmit();
      } else {
        form.submit();
      }
    }
    function start(token, expiresIn) {
      stop();
      var challenge = parseChallenge(token);
      if (!challenge) {
        fail();
        return;
      }
      state.solved = false;
      state.solving = true;
      state.expiresAt = Date.now() + Math.max(0, Number(expiresIn) || 0) * 1000;
      if (input) input.value = "";
      setBusy(true);
      say(messages.solving);
      state.job = solve(challenge, function (number) {
        state.job = null;
        state.solving = false;
        if (number < 0) {
          fail();
          return;
        }
        if (input) input.value = challenge.token + "." + number;
        state.solved = true;
        setBusy(false);
        say(messages.done);
        // Fetch a fresh challenge a minute before this one expires.
        state.timer = setTimeout(refresh, Math.max(5000, state.expiresAt - Date.now() - 60000));
        if (state.pending) {
          var submitter = state.pending;
          state.pending = null;
          submit(submitter);
        }
      });
    }
    function refresh() {
      stop();
      state.solved = false;
      state.solving = true;
      if (input) input.value = "";
      setBusy(true);
      say(messages.solving);
      fetch(refreshUrl, {
        headers: { accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
      })
        .then(function (response) {
          if (!response.ok) throw new Error("challenge request failed");
          return response.json();
        })
        .then(function (data) {
          start(data.challenge, data.expiresIn);
        })
        .catch(fail);
    }

    form.addEventListener("submit", function (event) {
      if (state.solved && Date.now() < state.expiresAt - 5000) return;
      event.preventDefault();
      state.pending = event.submitter || true;
      if (!state.solving) refresh();
    });
    // A page restored from the back/forward cache may hold a used solution.
    window.addEventListener("pageshow", function (event) {
      if (event.persisted) refresh();
    });
    start(field.getAttribute("data-challenge"), field.getAttribute("data-expires-in"));
  }

  function init() {
    var forms = document.querySelectorAll("form[data-captcha]");
    for (var i = 0; i < forms.length; i++) setup(forms[i]);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
