# HTTPS (HSTS) and security headers

The SEO audit (heycatch.ai, Dec 10, 2026) flagged two things the repo can't fix by itself:

- **t_https:** no `Strict-Transport-Security` header.
- **t_security_headers:** the homepage sends 0 of 4 security headers (Content-Security-Policy, X-Content-Type-Options, X-Frame-Options, Referrer-Policy).

GitHub Pages hosts the site, and GitHub Pages doesn't let a site set its own response headers. These have to be added where the site is served. Houston does these steps; nothing in this repo turns them on.

## 1. Check GitHub Pages first

Settings → Pages → tick **Enforce HTTPS**. That makes `http://` redirect to `https://` with a 301.

## 2. Put Cloudflare in front of the site

Cloudflare already runs the Rewards and alert Workers, so the account exists.

1. Add `magiccitynights.com` to Cloudflare and switch the nameservers at the registrar.
2. Keep the GitHub Pages DNS records, proxied (orange cloud). Set SSL/TLS mode to **Full**.
3. SSL/TLS → Edge Certificates: turn on **Always Use HTTPS**, then **HSTS** with `max-age` 12 months and include subdomains. That sends:
   `Strict-Transport-Security: max-age=31536000; includeSubDomains`
4. Rules → Transform Rules → **Modify Response Header**, for all requests to the site, **Set static**:

| Header | Value |
| --- | --- |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `SAMEORIGIN` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Content-Security-Policy-Report-Only` | the draft below |

## 3. Start the CSP in Report-Only mode

The audit says to start CSP in Report-Only. A strict policy on day one can break the site's own scripts. Report-Only only logs problems in the browser console; it blocks nothing.

Draft, built from the hosts the pages load today (Kit, GoatCounter, HeyCatch via esm.sh, Leaflet via unpkg, OpenStreetMap tiles, Google Fonts, Formspree):

```
default-src 'self'; script-src 'self' 'unsafe-inline' https://esm.sh https://gc.zgo.at https://magic-7.kit.com https://unpkg.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https:; frame-src https:; form-action 'self' https://formspree.io https://*.kit.com; base-uri 'self'; object-src 'none'
```

Use the site for a week (plan a night, open the map, join the list, sign in, turn on alerts) and watch the console for `Content-Security-Policy-Report-Only` warnings. Add any host it reports, then rename the header to `Content-Security-Policy`.
