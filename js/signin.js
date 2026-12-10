/* Optional accounts for Magic City Rewards. The API address is ACCOUNTS_CONFIG.apiUrl in accounts-config.js. */
(function () {
  "use strict";
  var SESS = "mcn-account-v1", RW = "mcn-rewards-v1", OVERRIDE = "mcn-accounts-api", REF = "mcn-ref-v1";
  function refInfo() { try { var r = JSON.parse(localStorage.getItem(REF) || "null"); return r && typeof r === "object" ? r : null; } catch (e) { return null; } }
  function todayStr() { var d = new Date(); return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2); }
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function api() { return String(lsGet(OVERRIDE) || (window.ACCOUNTS_CONFIG && ACCOUNTS_CONFIG.apiUrl) || "").trim().replace(/\/+$/, ""); }
  function session() {
    try { var s = JSON.parse(lsGet(SESS) || "null"); if (s && s.token && s.email && (!s.expires || Date.parse(s.expires) > Date.now())) return s; } catch (e) {}
    return null;
  }
  function localRw() { try { var s = JSON.parse(lsGet(RW) || "null"); return s && s.v === 1 && typeof s.points === "number" ? s : null; } catch (e) { return null; } }
  function num(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
  var $ = function (id) { return document.getElementById(id); };
  var form = $("acct-form"), email = $("email"), pw = $("password"), confirm = $("confirm"), submit = $("submit"), status = $("form-status");
  var mode = "in";
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  function setMode(m) {
    mode = m;
    $("tab-in").setAttribute("aria-selected", m === "in" ? "true" : "false");
    $("tab-up").setAttribute("aria-selected", m === "up" ? "true" : "false");
    form.setAttribute("aria-labelledby", m === "in" ? "tab-in" : "tab-up");
    $("confirm-field").hidden = m !== "up";
    confirm.required = m === "up";
    pw.setAttribute("autocomplete", m === "up" ? "new-password" : "current-password");
    submit.textContent = m === "up" ? "Create account" : "Sign in";
    $("forgot").hidden = m === "up";
    clearErrors(); status.textContent = ""; status.className = "status";
  }
  function fieldErr(input, msg) {
    var el = $(input.id + "-err");
    el.textContent = msg || "";
    if (msg) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
  }
  function clearErrors() { fieldErr(email); fieldErr(pw); fieldErr(confirm); }
  function validate() {
    clearErrors();
    var ok = true, first = null;
    var e = email.value.trim();
    if (!e) { fieldErr(email, "Enter your email."); ok = false; first = first || email; }
    else if (!EMAIL_RE.test(e) || e.length > 254) { fieldErr(email, "That doesn\u2019t look like an email. Try name@example.com."); ok = false; first = first || email; }
    if (!pw.value) { fieldErr(pw, "Enter a password."); ok = false; first = first || pw; }
    else if (pw.value.length < 8) { fieldErr(pw, "Password must be at least 8 characters."); ok = false; first = first || pw; }
    if (mode === "up") {
      if (!confirm.value) { fieldErr(confirm, "Type your password again."); ok = false; first = first || confirm; }
      else if (confirm.value !== pw.value) { fieldErr(confirm, "Passwords don\u2019t match."); ok = false; first = first || confirm; }
    }
    if (first) first.focus();
    return ok;
  }
  function say(el, msg, kind) { el.textContent = msg; el.className = "status" + (kind ? " " + kind : ""); }

  function post(path, body, token) {
    var h = { "Content-Type": "application/json" };
    if (token) h.Authorization = "Bearer " + token;
    return fetch(api() + path, { method: "POST", headers: h, body: JSON.stringify(body || {}), mode: "cors", credentials: "omit" })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j.status = r.status; return j; }); });
  }
  // After signing in: this device's points move into the account once, then the device keeps a synced copy.
  function adopt(rewards, emailAddr) {
    if (rewards && rewards.quarterId) { rewards.acct = emailAddr; rewards.pending = []; lsSet(RW, JSON.stringify(rewards)); }
    else lsDel(RW);
  }

  function paint() {
    var on = !!api(), s = session(), loc = localRw();
    $("soon").hidden = on;
    var showLocal = !s && loc && !loc.acct && loc.points > 0;
    $("local-card").hidden = !showLocal;
    if (showLocal) {
      $("local-pts").textContent = num(loc.points);
      $("local-line").textContent = on ? "When you sign in, they move into your account once, within the daily limits." : "They\u2019re saved on this device. When accounts open, signing in will move them into your account.";
    }
    $("form-card").hidden = !!(on && s);
    $("in-card").hidden = !(on && s);
    if (on && s) {
      $("title").innerHTML = "You\u2019re <em>signed in</em>";
      $("lead").textContent = "Your Magic City Rewards points are saved to your account.";
      $("in-email").textContent = "Signed in as " + s.email;
      var r = localRw();
      $("acct-pts").textContent = num(r && r.acct === s.email ? r.points : 0);
    } else {
      $("title").innerHTML = "Join <em>Rewards</em>";
    }
  }

  $("tab-in").addEventListener("click", function () { setMode("in"); });
  $("tab-up").addEventListener("click", function () { setMode("up"); });
  document.querySelector(".tabs").addEventListener("keydown", function (e) {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") { var next = mode === "in" ? "up" : "in"; setMode(next); $(next === "in" ? "tab-in" : "tab-up").focus(); e.preventDefault(); }
  });
  $("showpw").addEventListener("change", function (e) { var t = e.target.checked ? "text" : "password"; pw.type = t; confirm.type = t; });
  [email, pw, confirm].forEach(function (el) { el.addEventListener("input", function () { if (el.getAttribute("aria-invalid")) fieldErr(el); }); });

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    say(status, "");
    if (!validate()) return;
    if (!api()) { say(status, "Accounts are coming soon. Your points are saved on this device.", "good"); return; }
    var addr = email.value.trim().toLowerCase(), loc = localRw();
    submit.disabled = true; submit.textContent = mode === "up" ? "Creating account\u2026" : "Signing in\u2026";
    var refd = refInfo(), body = { email: addr, password: pw.value, quarterId: loc && loc.quarterId }, refMsg = "";
    // Signing up is what makes a referral count: send the link's code (if this device came from one) and keep this device's own code.
    if (mode === "up" && refd) { if (refd.from && !refd.member) body.ref = refd.from; if (/^MCN-[A-Z2-9]{4}$/.test(refd.code || "")) body.referral_code = refd.code; }
    post(mode === "up" ? "/api/accounts/signup" : "/api/accounts/login", body)
      .then(function (j) {
        if (!j.ok) {
          if (j.status === 409) { setMode("in"); email.value = addr; }
          throw new Error(j.error || "Something went wrong. Try again.");
        }
        lsSet(SESS, JSON.stringify({ email: j.email, token: j.token, expires: j.expires, uid: j.uid }));
        try { var hc = window.heycatch; if (hc && j.uid) { hc.setIdentity(j.uid, { email: j.email }); if (mode === "up") hc.trackEvent("signup_completed", { method: "rewards_account", referred: !!(refd && refd.from) }); } } catch (e) {}
        if (mode === "up" && refd) {
          refd.member = refd.member || todayStr(); lsSet(REF, JSON.stringify(refd));
          if (j.referral && j.referral.gained > 0) refMsg = "You got " + j.referral.gained + " referral bonus points for joining with a friend\u2019s link.";
        }
        if (loc && !loc.acct && loc.points > 0) {
          return post("/api/points/migrate", { quarterId: loc.quarterId, local: loc }, j.token).then(function (m) {
            if (!m.ok) throw new Error(m.error || "Signed in, but your points didn\u2019t sync. Reload to try again.");
            adopt(m.rewards, j.email);
            return m.imported;
          });
        }
        adopt(j.rewards, j.email);
        return 0;
      })
      .then(function (moved) {
        pw.value = ""; confirm.value = "";
        paint();
        var note = (moved > 0 ? num(moved) + " points moved from this device into your account. " : "") + refMsg;
        say($("in-status"), note.trim(), note.trim() ? "good" : "");
        $("in-title").focus && $("in-title").setAttribute("tabindex", "-1");
        $("in-title").focus();
      })
      .catch(function (err) {
        var msg = err && err.message && !/Failed to fetch|NetworkError|Load failed/i.test(err.message) ? err.message : "Couldn\u2019t reach the Rewards server. Check your connection and try again.";
        say(status, msg, "bad");
      })
      .then(function () { submit.disabled = false; submit.textContent = mode === "up" ? "Create account" : "Sign in"; });
  });

  $("signout").addEventListener("click", function () {
    var s = session(), btn = this;
    btn.disabled = true;
    var done = function () {
      lsDel(SESS);
      try { window.heycatch && window.heycatch.resetIdentity(); } catch (e) {}
      lsDel(RW); // the account keeps the points; this device starts a fresh on-device count
      btn.disabled = false;
      paint(); setMode("in");
      say(status, "Signed out. Your points are safe in your account. Sign in again to see them.", "good");
    };
    if (s && api()) post("/api/accounts/logout", {}, s.token).then(done, done); else done();
  });

  if (/[?&]mode=signup\b/.test(location.search)) setMode("up"); else setMode("in");
  paint();
  window.addEventListener("storage", function (e) { if (e.key === SESS || e.key === RW) paint(); });
})();
