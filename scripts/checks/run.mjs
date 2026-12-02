#!/usr/bin/env node
// Repository checks run in CI after `npm run build` (see .github/workflows/ci.yml).
// FAIL = exit 1. WARN = printed, doesn't fail.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  anchorHrefs, brokenInternalLinks, duplicates, firstLoadSize, headProblems, isNoindex, jsonLdBlocks, listHtml,
  metaContent, outboundLinks, resolveInDist, sisterLinkProblems, sitemapLocs, titleOf, urlPathFor,
} from './dist-lib.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fails = [];
const warns = [];
const fail = (m) => fails.push(m);
const warn = (m) => warns.push(m);
const read = (p) => readFileSync(p, 'utf8');
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TOOL_FILES = ['logic.js', 'logic.test.js', 'ui.js', 'page.md', 'meta.json', 'tool.css'];
// tool.css may not touch these (ads, consent, header, footer, page chrome).
const FORBIDDEN_CSS = [/\.ad-slot/, /data-ad-slot/, /--ad-slot-height/, /consent/i, /\.site-header/, /\.site-footer/, /(^|[\s,{}])(header|footer|html|body|:root)\b/m];
const BANNED_TEXT = [/indexing\.googleapis\.com/i, /click (on )?(the |our |these )?ads?\b/i, /support us by clicking/i];
// Cross-links are allowed only within the calculator/directory network.
const SISTER_HOSTS = ['yardwastedropoff.com', 'hhwdropoff.com'];
const BANNED_LINK_HOSTS = /launch-?briefing|build-?atlas/i;

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '.astro' || name === '.wrangler') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const sitesDir = join(root, 'sites');
const sites = existsSync(sitesDir) ? readdirSync(sitesDir).filter((d) => statSync(join(sitesDir, d)).isDirectory()) : [];
const seenSlugs = new Map();

for (const site of sites) {
  const s = join(sitesDir, site);
  const rel = (p) => relative(root, p);

  // Site config
  const cfgPath = join(s, 'src', 'site.config.mjs');
  if (!existsSync(cfgPath)) { fail(`${site}: missing src/site.config.mjs`); continue; }
  const { default: cfg, isPlaceholderDomain } = await import(pathToFileURL(cfgPath).href);
  if (cfg.ads?.enabled && !/^pub-\d{16}$/.test(cfg.publisherId ?? '')) fail(`${site}: ads.enabled is true but publisherId is a placeholder`);
  if (isPlaceholderDomain || /<site-domain>|\.example$/.test(cfg.domain ?? '')) warn(`${site}: domain/contact email is still a placeholder (${cfg.contactEmail})`);

  // Wrangler config basics
  const wr = existsSync(join(s, 'wrangler.jsonc')) ? read(join(s, 'wrangler.jsonc')) : '';
  if (!wr) fail(`${site}: missing wrangler.jsonc`);
  else {
    if (!wr.includes(`"name": "tools-${site}"`)) fail(`${site}: wrangler.jsonc name must be "tools-${site}"`);
    if (!/"preview_urls":\s*true/.test(wr)) fail(`${site}: wrangler.jsonc must set "preview_urls": true`);
    // A thin Worker is allowed for hostname redirects (www → apex). Pages stay prebuilt assets.
    if (/^\s*"main"\s*:/m.test(wr) && !/"run_worker_first":\s*true/.test(wr)) fail(`${site}: wrangler.jsonc "main" requires assets.run_worker_first so pages stay prebuilt assets`);
  }

  // Required source files
  const adsTxt = join(s, 'public', 'ads.txt');
  if (!existsSync(adsTxt)) fail(`${site}: missing public/ads.txt`);
  else {
    // ads.txt convention: one comment line while ads are off; the go-live change is one added line
    // `google.com, pub-<16 digits>, DIRECT, f08c47fec0942fa0` (see the site README / HANDOFF-legal.md).
    const txt = read(adsTxt);
    if (/pub-X|TODO/i.test(txt)) fail(`${site}: ads.txt still has a placeholder (pub-X… or TODO)`);
    const realLine = /^google\.com,\s*pub-\d{16},\s*DIRECT,\s*f08c47fec0942fa0\s*$/m.test(txt);
    if (cfg.ads?.enabled && !realLine) fail(`${site}: ads.enabled is true but ads.txt has no google.com, pub-…, DIRECT line`);
    if (cfg.ads?.enabled && realLine && !txt.includes(cfg.publisherId)) fail(`${site}: ads.txt publisher ID does not match site.config publisherId`);
    if (!realLine) warn(`${site}: ads.txt has no publisher line yet (expected while ads are off)`);
  }
  // Legal pages: one effective date and one last-updated date, identical at top and bottom of every page.
  const legalDates = new Set();
  for (const page of ['privacy', 'terms', 'disclaimer']) {
    const p = join(s, 'src', 'content', 'pages', `${page}.md`);
    if (!existsSync(p)) continue;
    for (const m of read(p).matchAll(/^\*\*(Effective Date|Last Updated):\*\* (.+)$/gm)) legalDates.add(`${m[1]}=${m[2].trim()}`);
  }
  if (legalDates.size > 2) fail(`${site}: legal pages disagree on dates (${[...legalDates].join('; ')})`);
  for (const page of ['privacy', 'terms', 'disclaimer', 'about', 'contact']) {
    if (!existsSync(join(s, 'src', 'content', 'pages', `${page}.md`))) fail(`${site}: missing src/content/pages/${page}.md`);
  }

  // Tools
  const toolsDir = join(s, 'tools');
  const toolSlugs = existsSync(toolsDir) ? readdirSync(toolsDir).filter((d) => statSync(join(toolsDir, d)).isDirectory()) : [];
  for (const slug of toolSlugs) {
    const t = join(toolsDir, slug);
    if (slug.startsWith('_')) continue; // _template: excluded from build, tests still run
    if (!SLUG_RE.test(slug)) fail(`${rel(t)}: folder name must be kebab-case`);
    if (seenSlugs.has(slug)) fail(`duplicate tool slug "${slug}" in ${seenSlugs.get(slug)} and ${site}`);
    seenSlugs.set(slug, site);
    for (const f of TOOL_FILES) if (!existsSync(join(t, f))) fail(`${rel(t)}: missing ${f}`);
    if (!existsSync(join(s, 'src', 'pages', `${slug}.astro`))) fail(`${rel(t)}: no src/pages/${slug}.astro (run: npm run new-tool -- --site ${site} --tool ${slug} --page-only)`);
    if (existsSync(join(t, 'meta.json'))) {
      let meta;
      try { meta = JSON.parse(read(join(t, 'meta.json'))); } catch { fail(`${rel(t)}/meta.json: invalid JSON`); }
      if (meta && !(Array.isArray(meta.sources) && meta.sources.some((x) => x?.url && x?.accessed))) fail(`${rel(t)}/meta.json: needs at least one source with url and accessed date`);
    }
    for (const f of ['meta.json', 'page.md']) if (existsSync(join(t, f)) && /TODO/.test(read(join(t, f)))) fail(`${rel(t)}/${f}: still contains TODO`);
    if (existsSync(join(t, 'logic.js')) && /TEMPLATE_EXAMPLE/.test(read(join(t, 'logic.js')))) fail(`${rel(t)}/logic.js: still the template example`);
    if (existsSync(join(t, 'tool.css'))) {
      const css = read(join(t, 'tool.css')).replace(/\/\*[\s\S]*?\*\//g, '');
      for (const re of FORBIDDEN_CSS) if (re.test(css)) fail(`${rel(t)}/tool.css: targets a forbidden selector (${re})`);
      const outside = css.split('}').map((b) => b.split('{')[0].trim()).filter(Boolean).filter((sel) => sel.split(',').some((x) => !x.trim().startsWith(`[data-tool="${slug}"]`) && !x.trim().startsWith('@')));
      if (outside.length) fail(`${rel(t)}/tool.css: every rule must start with [data-tool="${slug}"] (found: ${outside[0]})`);
    }
    for (const f of walk(join(t, 'assets'))) if (statSync(f).size > 100 * 1024) warn(`${rel(f)}: larger than 100 KB`);
  }
  // Orphan page files: src/pages/<x>.astro with no tool folder
  for (const f of readdirSync(join(s, 'src', 'pages'))) {
    const m = f.match(/^([a-z0-9-]+)\.astro$/);
    if (m && !['index', '404'].includes(m[1]) && !toolSlugs.includes(m[1])) fail(`${site}: src/pages/${f} has no matching tools/${m[1]}/ folder`);
  }

  // Built output
  const dist = join(s, 'dist');
  if (!existsSync(dist)) { fail(`${site}: no dist/ (run npm run build first)`); continue; }
  for (const f of ['sitemap-index.xml', '404.html', 'robots.txt', 'ads.txt']) if (!existsSync(join(dist, f))) fail(`${site}: dist/ lacks ${f}`);
  // Security headers (HYC-10): global block in public/_headers, copied to dist/_headers.
  const headersFile = join(dist, '_headers');
  const hdrs = existsSync(headersFile) ? read(headersFile) : '';
  for (const h of ['X-Content-Type-Options: nosniff', 'Referrer-Policy: strict-origin-when-cross-origin', 'Strict-Transport-Security: max-age=31536000']) {
    if (!hdrs.includes(h)) fail(`${site}: dist/_headers lacks "${h}"`);
  }
  if (!/Permissions-Policy:[^\n]*geolocation=\(\)/.test(hdrs)) fail(`${site}: dist/_headers lacks Permissions-Policy geolocation=()`);
  if (existsSync(join(dist, 'robots.txt'))) {
    const robots = read(join(dist, 'robots.txt'));
    if (!/User-agent: Mediapartners-Google\s*\nAllow: \//.test(robots)) fail(`${site}: robots.txt must allow Mediapartners-Google`);
    if (!/^Sitemap: https:\/\/\S+\/sitemap-index\.xml$/m.test(robots)) fail(`${site}: robots.txt needs a sitemap-index.xml line`);
  }
  for (const f of walk(dist).filter((p) => p.endsWith('.html'))) {
    const html = read(f);
    const ext = [...html.matchAll(/<script\b[^>]*\bsrc=["']?(https?:)?\/\//gi)];
    if (ext.length) fail(`${rel(f)}: loads an external script`);
    if (/_template/.test(f)) fail(`${rel(f)}: _template must not be built`);
  }
  if (existsSync(join(dist, '_template'))) fail(`${site}: _template was built`);
  for (const f of walk(dist).filter((p) => /sitemap-\d+\.xml$/.test(p))) if (/_template/.test(read(f))) fail(`${site}: _template is in the sitemap`);

  // ---- SEO head tags: every built page; unique title + description on indexable pages ----
  const pages = listHtml(dist).map((f) => ({ file: f, path: urlPathFor(dist, f), html: read(f) }));
  const indexable = pages.filter((pg) => !isNoindex(pg.html));
  for (const pg of pages) {
    for (const prob of headProblems(pg.html, { urlPath: pg.path, siteUrl: cfg.siteUrl, siteName: cfg.name, locale: cfg.locale ?? 'en_US' })) {
      fail(`${site}${pg.path}: ${prob}`);
    }
    const og = metaContent(pg.html, 'og:image');
    if (og?.startsWith(`${cfg.siteUrl}/`) && !resolveInDist(dist, new URL(og).pathname)) fail(`${site}${pg.path}: og:image ${og} is not in dist/`);
  }
  for (const [kind, get] of [['<title>', titleOf], ['meta description', (h) => metaContent(h, 'description')]]) {
    for (const [value, paths] of Object.entries(duplicates(indexable.map((pg) => [pg.path, get(pg.html)])))) {
      fail(`${site}: duplicate ${kind} "${value}" on ${paths.join(', ')}`);
    }
  }
  const home = pages.find((pg) => pg.path === '/');
  if (home && !jsonLdBlocks(home.html).some((b) => b['@type'] === 'WebSite')) fail(`${site}/: home page needs WebSite JSON-LD`);
  for (const pg of pages.filter((x) => toolSlugs.includes(x.path.slice(1, -1)))) {
    const types = jsonLdBlocks(pg.html).map((b) => b['@type']);
    for (const t of ['WebApplication', 'BreadcrumbList']) if (!types.includes(t)) fail(`${site}${pg.path}: missing ${t} JSON-LD`);
  }
  // Sitemap covers exactly the indexable pages.
  const locs = new Set(walk(dist).filter((p) => /sitemap-\d+\.xml$/.test(p)).flatMap((p) => sitemapLocs(read(p))));
  for (const pg of indexable) if (!locs.has(new URL(pg.path, cfg.siteUrl).href)) fail(`${site}${pg.path}: indexable page missing from the sitemap`);
  for (const pg of pages.filter((x) => isNoindex(x.html))) if (locs.has(new URL(pg.path, cfg.siteUrl).href)) fail(`${site}${pg.path}: noindex page is in the sitemap`);
  console.log(`seo:   ${site}: ${pages.length} built pages (${indexable.length} indexable) checked for head tags, unique titles/descriptions, and sitemap coverage (${locs.size} URLs)`);

  // ---- Links: internal hrefs must resolve in dist/; sister-site links listed and shape-checked ----
  let internalCount = 0;
  const outbound = new Map();
  for (const pg of pages) {
    internalCount += anchorHrefs(pg.html).filter((h) => h && !/^(https?:|mailto:|tel:)/i.test(h)).length;
    for (const prob of brokenInternalLinks(dist, pg.file, cfg.siteUrl)) fail(`${site}${pg.path}: broken internal link ${prob}`);
    for (const href of outboundLinks(pg.html, cfg.siteUrl)) {
      outbound.set(href, [...(outbound.get(href) ?? []), pg.path]);
      for (const prob of sisterLinkProblems(href, SISTER_HOSTS)) fail(`${site}${pg.path}: sister-site link ${prob}`);
      if (BANNED_LINK_HOSTS.test(new URL(href).hostname)) fail(`${site}${pg.path}: links a site outside the calculator/directory network (${href})`);
    }
  }
  const sister = [...outbound].filter(([href]) => SISTER_HOSTS.includes(new URL(href).hostname));
  console.log(`links: ${site}: ${internalCount} internal hrefs checked against dist/; ${outbound.size} distinct outbound URLs, ${sister.length} to sister sites:`);
  for (const [href, from] of sister.sort()) console.log(`         ${href}  <- ${[...new Set(from)].join(', ')}`);
  if (process.env.CHECK_LIVE_LINKS === '1') {
    // Opt-in live check (needs network). Problems only warn.
    for (const [href] of sister) {
      try {
        const res = await fetch(href, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(10000) });
        if (res.status !== 200) warn(`${site}: sister-site link ${href} answered ${res.status}`);
      } catch (e) {
        warn(`${site}: sister-site link ${href} not reachable (${e.message})`);
      }
    }
  }

  // ---- First-load size budget (HTML + CSS + JS, gzip) ----
  const budgetPath = join(s, 'size-budget.json');
  if (existsSync(budgetPath)) {
    const budget = JSON.parse(read(budgetPath));
    const rows = [];
    for (const pg of pages) {
      const size = firstLoadSize(dist, pg.file);
      const isTool = toolSlugs.includes(pg.path.slice(1, -1));
      const max = budget.pages?.[pg.path] ?? (isTool ? budget.newTool : budget.newPage);
      rows.push(`${pg.path} ${size.gzip}/${max}`);
      if (size.gzip > max) fail(`${site}${pg.path}: first load is ${size.gzip} B gzip, over the ${max} B budget in size-budget.json`);
    }
    console.log(`size:  ${site}: ${pages.length} pages checked against size-budget.json (gzip bytes used/budget)`);
    if (process.env.CHECK_VERBOSE === '1') for (const r of rows) console.log(`         ${r}`);
  } else {
    warn(`${site}: no size-budget.json, first-load size not checked`);
  }
}

// Banned code or text anywhere in site and package sources
for (const f of [...walk(join(root, 'sites')), ...walk(join(root, 'packages'))]) {
  if (!/\.(astro|md|js|mjs|json|css|html|txt)$/.test(f)) continue;
  const text = read(f);
  for (const re of BANNED_TEXT) if (re.test(text)) fail(`${relative(root, f)}: banned text (${re})`);
}

for (const w of warns) console.log(`WARN  ${w}`);
for (const f of fails) console.log(`FAIL  ${f}`);
console.log(`\nchecks: ${sites.length} site(s), ${fails.length} failure(s), ${warns.length} warning(s)`);
process.exit(fails.length ? 1 : 0);
