# Home & Yard Calcs: legal and pre-AdSense handoff

Last updated: 2026-12-02 (pre-AdSense quick fixes PR). Operator: Cosmodrome Digital. Refer to the owner only as "the owner".

## What this PR changed

| Finding / gate | Change |
|---|---|
| HYC-02 / A2 | `public/ads.txt` is one comment line: `# Advertising is not enabled on this site.` The `TODO(adsense)` line and the commented `pub-XXXXXXXXXXXXXXXX` line are gone. |
| HYC-04 / A5 | Privacy 7.4 now has the network GPC commitment (operative once personalized ads are on; no claim that a CMP runs today). Article 11 (Do Not Track) cross-references it. Same wording YWD and HHW already publish. |
| HYC-05 | One date pair on every legal page, top and bottom: Effective and Last Updated December 2, 2026 (was Nov 10 at the top, Oct 21 at the bottom of Privacy). |
| HYC-06 (part) | Section 1.1 of Privacy, Terms and Disclaimer: "owned and operated by Cosmodrome Digital" (network default D-01; YWD and HHW already say this). |
| HYC-10 | Global security headers in `public/_headers`: nosniff, strict-origin-when-cross-origin, Permissions-Policy (geolocation, camera, microphone off), HSTS `max-age=31536000` (no includeSubDomains, no preload). The Worker only handles www and sitemap redirects; every page comes from `env.ASSETS`, so `_headers` applies. |
| Checks | `scripts/checks/run.mjs` now fails on `pub-X`/`TODO` in ads.txt, on ads enabled without a real publisher line (or with a mismatched ID), on legal pages that disagree on dates, and on a `dist/_headers` missing any of the headers above. |

Not in this PR (still in the queued legal-fixes pass, RUN 24): the full v0.6.1 policy port, Terms cap/venue/30-day step (HYC-03, HYC-11), Disclaimer notices (HYC-12), About pen name (HYC-07), Organization JSON-LD, accessibility statement, PII guard.

## ads.txt convention (decided 2026-12-02)

While ads are off, ads.txt is a single comment line. This is the common choice for a site with no ad sellers: crawlers find a valid file with no records, and nothing hints at an unfinished ID. Do not ship a commented or `XXXX` placeholder again.

Go-live is a one-line change in the release that turns ads on: add this line to `public/ads.txt` (and delete the comment line), using the real 16-digit ID from AdSense > Account > Settings:

```
google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0
```

In the same PR, set `publisherId` to the same `pub-…` value in `src/site.config.mjs`. `npm run check` fails if `ads.enabled` is true and these two don't match.

## Consent (CMP) plan: Google Privacy & messaging

Recommendation: Google Privacy & messaging, Google's own certified CMP (TCF CMP ID 300). It's free and is built into the AdSense account. Its messages come through the AdSense tag, so no extra CMP script is needed. It covers:
- EEA/UK/Switzerland: a TCF v2.3 European regulations message (required for personalized ads there, AdSense help answer 13554116).
- US states: a US state regulations message with a "Do Not Sell or Share My Personal Information" link that writes GPP (AdSense help answer 10961479).
- GPC: in states with universal opt-out laws, Google reads GPC itself and puts those ad requests into restricted data processing (AdSense help answers 14182916 and 18818765).

Fallback if a non-Google ad network is ever added: InMobi CMP Essentials (free, Google-certified, TCF CMP ID 10, TCF v2.3 + GPP + GPC; InMobi branding on the free tier).

Nothing can be staged before approval: the messages exist only inside an AdSense account, and `packages/consent/src/ConsentHead.astro` throws if `ads.enabled` is true without the snippet. Steps right after AdSense approval:
1. In AdSense > Privacy & messaging, create a European regulations message for homeandyardcalcs.com (consent + manage options; link the privacy page `https://homeandyardcalcs.com/privacy/`), and publish it.
2. Create a US state regulations message for the site and publish it. Keep "Do Not Sell or Share My Personal Information" as the link text.
3. In a compliance PR: put the AdSense `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-…" crossorigin="anonymous">` in `ConsentHead.astro`, rendered only when `ads.enabled` is true and the ID is real. Allow that host in `run.mjs`'s external-script check for this file only. Add the ads.txt line and `publisherId`, and flip `ads.enabled` in the same PR.
4. Before merging that PR, on its preview: confirm the EEA message shows with a VPN or the `?fc=alwaysshow&fctype=gdpr` debug parameter, confirm the US message link renders, confirm `navigator.globalPrivacyControl === true` browsers get no personalized ads (look for the `rdp=1` or `npa=1` ad request parameter), and update Privacy Article 7 from "uses, or may use" / "When advertising is enabled" to the "uses" form.

## Draft CSP (not enabled; Report-Only first)

The pages load no external scripts. The zone injects the Cloudflare Web Analytics beacon.

```
Content-Security-Policy-Report-Only: default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; connect-src 'self' https://cloudflareinsights.com; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'
```

When AdSense goes on, this needs the Google ad hosts (pagead2.googlesyndication.com, googleads.g.doubleclick.net, tpc.googlesyndication.com, fundingchoicesmessages.google.com, and frames), so keep it Report-Only until a full ads preview runs clean.
