#!/usr/bin/env node
/**
 * stamp_social.cjs — give every exported page its own link preview, after `next build`.
 *
 * Without this, every route inherited one site-wide og:title and no image, so a shared link showed
 * the same words whatever the page was, and no picture. The words here are the page's own: its
 * <title> and its description (or, where a page only inherits the site description, its first
 * paragraph). Cards are 1200x630, committed in public/og/: one per page, except that wiki sub-pages
 * share the Wiki card. A page with no card yet gets the default one and is named in the output.
 *
 *   node postbuild/stamp_social.cjs          stamp out/ (run by the Vercel build)
 *   node postbuild/stamp_social.cjs --draw   first draw the cards from out/, using the renderer in
 *                                             the local Precision clone (needs Python Playwright)
 *
 * Only out/ is edited. public/ keeps the vendored pages byte-identical to their pins.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "out");
const CARDS = path.join(ROOT, "public", "og");
const ORIGIN = "https://universalnaturalintelligence.com";
const SITE = "Universal Natural Intelligence";
const DRAWN = path.join(CARDS, "cards.json"); // what each card says, so an outdated one is not shown
const cardKey = (d) => crypto.createHash("sha256").update(JSON.stringify([d.route === "/" ? SITE : d.headline, d.description])).digest("hex").slice(0, 16);
let current = new Set(); // slugs whose committed card still says what the page says

const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name.startsWith("_") || e.name === "404" ? [] : walk(p);
    return e.name.endsWith(".html") && e.name !== "404.html" ? [p] : [];
  });

const attr = (s) => s.replace(/"/g, "&quot;").replace(/\s+/g, " ").trim();
const meta = (html, name) => (html.match(new RegExp(`<meta name="${name}" content="([^"]*)"`)) || [])[1] || "";

function firstParagraph(html) {
  const main = html.slice(Math.max(html.indexOf("<main"), 0)).replace(/<(script|style|nav)\b[\s\S]*?<\/\1>/g, "");
  for (const m of main.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)) {
    const text = m[1].replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    const linked = [...m[1].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)].reduce((n, l) => n + l[1].replace(/<[^>]+>/g, "").length, 0);
    if (linked > text.length * 0.4) continue; // a row of links, not a description
    if (text.length >= 60) return text.length <= 180 ? text : text.slice(0, 179).replace(/\s+\S*$/, "") + "…";
  }
  return "";
}

function section(route) {
  const first = route.split("/")[1] || "";
  const names = { wiki: "Wiki", articles: "Articles", labs: "Labs", play: "Labs", course: "The course" };
  return names[first] || "Documentation";
}

function describe(file, siteDescription) {
  const html = fs.readFileSync(file, "utf8");
  const rel = path.relative(OUT, file).split(path.sep).join("/");
  const route = "/" + rel.replace(/(^|\/)index\.html$/, "").replace(/\.html$/, "");
  const slug = route === "/" ? "home" : route.slice(1).replace(/\//g, "-").slice(0, 120);
  const title = attr((html.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || SITE);
  let description = meta(html, "description");
  if (!description || (route !== "/" && description === siteDescription)) description = firstParagraph(html) || description || siteDescription;
  const canonical = (html.match(/<link rel="canonical" href="([^"]+)"/) || [])[1];
  // The home page of this site is served on the apex as /docs.
  const url = canonical || ORIGIN + (route === "/" ? "/docs" : route);
  return { file, html, route, slug, title, description: attr(description), url,
    headline: title.replace(new RegExp(`\\s*(—|–|\\||·)\\s*${SITE}\\s*$`), "") };
}

function stamp(d) {
  // Hundreds of wiki pages share the Wiki card; their headline and description stay their own.
  const shared = d.route.startsWith("/wiki/") ? "wiki" : "home";
  const name = current.has(d.slug) ? d.slug : current.has(shared) ? shared : "home";
  const bytes = fs.readFileSync(path.join(CARDS, `${name}.jpg`));
  // /docs/:path* on the apex is rewritten to this site's root, so these files resolve there.
  const image = `${ORIGIN}/docs/og/${name}.jpg?v=${crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 8)}`;
  const tag = (key, a, value) => `<meta ${a}="${key}" content="${value}"/>`;
  const block = [
    '<link rel="icon" href="/favicon.ico" sizes="48x48"/>',
    '<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png"/>',
    tag("og:type", "property", "website"), tag("og:site_name", "property", SITE),
    tag("og:title", "property", d.title), tag("og:description", "property", d.description), tag("og:url", "property", d.url),
    tag("og:image", "property", image), tag("og:image:width", "property", "1200"), tag("og:image:height", "property", "630"),
    tag("og:image:alt", "property", d.title),
    tag("twitter:card", "name", "summary_large_image"), tag("twitter:title", "name", d.title),
    tag("twitter:description", "name", d.description), tag("twitter:image", "name", image),
  ].join("");
  // The hand-written standalone pages have an implied head: the block goes after their title.
  const close = d.html.indexOf("</head>");
  const end = close >= 0 ? close : d.html.indexOf("</title>") + "</title>".length;
  const head = d.html.slice(0, end)
    .replace(/<meta (?:property|name)="(?:og|twitter):[^"]*"[^>]*>/g, "")
    .replace(/<link rel="(?:shortcut icon|icon|apple-touch-icon)"[^>]*>/g, "");
  fs.writeFileSync(d.file, head + block + d.html.slice(end));
  return name === d.slug || (d.route.startsWith("/wiki/") && name === "wiki");
}

function main() {
  if (!fs.existsSync(OUT)) { console.error("stamp_social: out/ is missing — run `next build` first"); process.exit(1); }
  const files = walk(OUT).sort();
  const siteDescription = meta(fs.readFileSync(path.join(OUT, "index.html"), "utf8"), "description");
  const all = files.map((f) => describe(f, siteDescription)).filter((d) => d.html.includes("</title>"));
  const skipped = files.length - all.length;
  if (skipped) console.log(`stamp_social: ${skipped} file(s) have no <title> and are not pages with a preview`);

  if (process.argv.includes("--draw")) {
    const roots = JSON.parse(fs.readFileSync(path.join(ROOT, "generators", "roots.local.json"), "utf8")).roots;
    const spec = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "og-")), "cards.json");
    fs.rmSync(CARDS, { recursive: true, force: true });
    fs.writeFileSync(spec, JSON.stringify(all.filter((d) => !d.route.startsWith("/wiki/")).map((d) => ({
      out: `public/og/${d.slug}.jpg`, eyebrow: section(d.route), accent: "#6aa8ff", art: null,
      title: d.route === "/" ? SITE : d.headline, description: d.description,
    }))));
    execFileSync(process.env.PYTHON || "python",
      [path.join(roots["uni-precision"], "scripts", "render-og-cards.py"), spec, ROOT], { stdio: "inherit" });
    fs.writeFileSync(DRAWN, JSON.stringify(Object.fromEntries(all.filter((d) => !d.route.startsWith("/wiki/")).map((d) => [d.slug, cardKey(d)])), null, 1) + "\n");
    fs.cpSync(CARDS, path.join(OUT, "og"), { recursive: true });
  }

  if (!fs.existsSync(path.join(CARDS, "home.jpg"))) { console.error("stamp_social: public/og/home.jpg is missing"); process.exit(1); }
  const drawn = fs.existsSync(DRAWN) ? JSON.parse(fs.readFileSync(DRAWN, "utf8")) : {};
  current = new Set(all.filter((d) => drawn[d.slug] === cardKey(d) && fs.existsSync(path.join(CARDS, `${d.slug}.jpg`))).map((d) => d.slug));
  const without = all.filter((d) => !stamp(d)).map((d) => d.route);
  console.log(`stamp_social: ${all.length} pages stamped; ${without.length} on the default card` +
    (without.length ? ` (${without.slice(0, 8).join(", ")})` : ""));
}

main();
