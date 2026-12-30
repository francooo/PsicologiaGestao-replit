// Blog da página de vendas (site.useconsultapsi.com.br/blog).
// Lê content/blog/*.md e gera HTML estático em site-vendas/: blog/index.html, blog/<slug>.html,
// blog/feed.xml e sitemap.xml. A Vercel só serve os arquivos (sem build lá).
//
//   npm run blog:build                       publica (ignora os rascunhos)
//   npm run blog:build -- --drafts --out X   prévia local com os rascunhos, em outra pasta
//
// Cada .md começa com um bloco "---" com: title, description, date, updated, category
// (pacientes | psicologas), slug, draft (true/false).

import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, rmSync, cpSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { marked } from "marked";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "content", "blog");
const SITE = "https://site.useconsultapsi.com.br";
const args = process.argv.slice(2);
const withDrafts = args.includes("--drafts");
const outIdx = args.indexOf("--out");
const OUT = outIdx >= 0 ? args[outIdx + 1] : join(ROOT, "site-vendas");

const CATEGORIES = {
  pacientes: { label: "Para pacientes", plural: "pacientes" },
  psicologas: { label: "Para psicólogas", plural: "psicólogas" },
};

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const longDate = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} de ${MONTHS[m - 1]} de ${y}`;
};
const slugify = (s) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

function parse(file) {
  const raw = readFileSync(join(SRC, file), "utf8").replace(/\r\n/g, "\n");
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error(`${file}: falta o bloco --- no topo`);
  const meta = {};
  for (const line of m[1].split("\n")) {
    const i = line.indexOf(":");
    if (i < 0) continue;
    meta[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"(.*)"$/, "$1");
  }
  for (const k of ["title", "description", "date", "category", "slug"]) {
    if (!meta[k]) throw new Error(`${file}: falta "${k}"`);
  }
  if (!CATEGORIES[meta.category]) throw new Error(`${file}: categoria "${meta.category}" inválida`);
  if (meta.description.length > 160) console.warn(`aviso: ${file}: description com ${meta.description.length} caracteres (ideal até 155)`);
  const body = m[2].trim();
  const words = body.split(/\s+/).length;
  return {
    ...meta,
    updated: meta.updated || meta.date,
    draft: meta.draft === "true",
    body,
    minutes: Math.max(1, Math.round(words / 200)),
  };
}

// h2/h3 with ids (links diretos para cada parte do artigo)
const renderer = new marked.Renderer();
renderer.heading = function ({ tokens, depth }) {
  const text = this.parser.parseInline(tokens);
  const id = slugify(text.replace(/<[^>]+>/g, ""));
  return `<h${depth} id="${id}">${text}</h${depth}>\n`;
};
renderer.link = function ({ href, title, tokens }) {
  const text = this.parser.parseInline(tokens);
  const external = /^https?:\/\//.test(href) && !href.startsWith(SITE);
  return `<a href="${esc(href)}"${title ? ` title="${esc(title)}"` : ""}${external ? ' target="_blank" rel="noopener"' : ""}>${text}</a>`;
};
marked.use({ renderer, gfm: true });

const LOGO = `<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M23 33 C 16 22, 24 6, 44 1 C 48 18, 40 32, 23 33 Z" fill="#9FAE96"/><path d="M11 47 C 1 36, 5 19, 22 13 C 30 29, 25 43, 11 47 Z" fill="#A99BBB"/><path d="M22 13 C 26 21, 27 28, 25 33 C 21 30, 20 22, 22 13 Z" fill="#E9E6EE" opacity="0.9"/></svg>`;

const PIXEL = `<!-- Meta Pixel Code -->
<script>
!function(f,b,e,v,n,t,s)
{if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};
if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];
s.parentNode.insertBefore(t,s)}(window, document,'script',
'https://connect.facebook.net/en_US/fbevents.js');
fbq('init', '2283209785434845');
fbq('track', 'PageView');
</script>
<noscript><img height="1" width="1" style="display:none"
src="https://www.facebook.com/tr?id=2283209785434845&ev=PageView&noscript=1"
/></noscript>
<!-- End Meta Pixel Code -->`;

function page({ title, description, path, type = "website", jsonLd, body, noindex }) {
  const url = `${SITE}${path}`;
  return `<!doctype html>
<html lang="pt-BR" translate="no">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="google" content="notranslate">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${noindex ? '<meta name="robots" content="noindex">\n' : ""}<link rel="canonical" href="${url}">
<meta property="og:type" content="${type}">
<meta property="og:site_name" content="ConsultaPsi">
<meta property="og:locale" content="pt_BR">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${url}">
<link rel="alternate" type="application/rss+xml" title="Blog ConsultaPsi" href="${SITE}/blog/feed.xml">
<link rel="icon" type="image/png" href="/favicon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:opsz,wght@9..40,400..600&family=Playfair+Display:wght@400..600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/blog/blog.css">
${jsonLd.map((j) => `<script type="application/ld+json">${JSON.stringify(j)}</script>`).join("\n")}
${PIXEL}
</head>
<body>
<header class="top">
  <div class="wrap wrap--wide">
    <a class="logo" href="/" aria-label="ConsultaPsi, página inicial">${LOGO}<span class="brand-word">Consulta<em>Psi</em></span></a>
    <nav class="top-links" aria-label="Blog">
      <a href="/blog">Blog</a>
      <a class="back" href="/">Voltar ao site</a>
    </nav>
  </div>
</header>
${body}
<footer>
  <div class="wrap wrap--wide">
    <span>&copy; ${new Date().getFullYear()} ConsultaPsi. Todos os direitos reservados.</span>
    <span class="foot-links"><a href="/blog">Blog</a><a href="/privacidade">Política de Privacidade</a><a href="/">Voltar ao site</a></span>
  </div>
</footer>
</body>
</html>
`;
}

const ORG = { "@type": "Organization", name: "ConsultaPsi", url: SITE, logo: `${SITE}/favicon.png` };

const card = (p) => `<li class="card" data-category="${p.category}">
  <a href="/blog/${p.slug}">
    <span class="chip chip--${p.category}">${CATEGORIES[p.category].label}</span>
    <h2>${esc(p.title)}</h2>
    <p>${esc(p.description)}</p>
    <span class="meta">${longDate(p.date)} · ${p.minutes} min de leitura</span>
  </a>
</li>`;

const NOTICE_PATIENT = `<aside class="notice" role="note">
  <strong>Conteúdo informativo.</strong> Este texto não substitui uma consulta com profissional. Se você está em sofrimento intenso ou pensando em tirar a própria vida, ligue <a href="tel:188">188</a> (CVV, gratuito, 24h) ou <a href="tel:192">192</a> (SAMU).
</aside>`;

const CTA = {
  pacientes: `<section class="cta cta--pacientes">
  <h2>Procure uma psicóloga com CRP ativo</h2>
  <p>Toda psicóloga precisa estar registrada no Conselho Regional de Psicologia. Antes de começar, confira o nome ou o número do CRP no <a href="https://cadastro.cfp.org.br/" target="_blank" rel="noopener">Cadastro Nacional de Psicólogas(os) do CFP</a>.</p>
</section>`,
  psicologas: `<section class="cta cta--psicologas">
  <h2>Organize o consultório com o ConsultaPsi</h2>
  <p>Agenda, confirmação de sessão pelo WhatsApp, prontuário e fechamento do mês em um só lugar. Teste grátis por 7 dias, sem cartão.</p>
  <a class="button" href="https://www.useconsultapsi.com.br/auth">Testar grátis por 7 dias</a>
</section>`,
};

function articlePage(p, all) {
  // Same category first; while a category is small, the newest of the others fill the gap
  const others = all.filter((o) => o.slug !== p.slug);
  const related = [...others.filter((o) => o.category === p.category), ...others.filter((o) => o.category !== p.category)].slice(0, 2);
  const path = `/blog/${p.slug}`;
  const jsonLd = [
    {
      "@context": "https://schema.org",
      "@type": "Article",
      headline: p.title,
      description: p.description,
      datePublished: p.date,
      dateModified: p.updated,
      inLanguage: "pt-BR",
      mainEntityOfPage: `${SITE}${path}`,
      author: { "@type": "Organization", name: "Equipe ConsultaPsi", url: SITE },
      publisher: ORG,
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Início", item: `${SITE}/` },
        { "@type": "ListItem", position: 2, name: "Blog", item: `${SITE}/blog` },
        { "@type": "ListItem", position: 3, name: p.title, item: `${SITE}${path}` },
      ],
    },
  ];
  const updated = p.updated !== p.date ? ` · atualizado em ${longDate(p.updated)}` : "";
  const body = `<main>
  <article class="wrap post">
    <nav class="crumbs" aria-label="Você está em"><a href="/blog">Blog</a> <span aria-hidden="true">›</span> <a href="/blog?c=${p.category}">${CATEGORIES[p.category].label}</a></nav>
    <h1>${esc(p.title)}</h1>
    <p class="lede">${esc(p.description)}</p>
    <p class="byline">Equipe ConsultaPsi · ${longDate(p.date)}${updated} · ${p.minutes} min de leitura</p>
    ${p.category === "pacientes" ? NOTICE_PATIENT : ""}
    <div class="prose">
${marked.parse(p.body)}
    </div>
    ${CTA[p.category]}
  </article>
  ${
    related.length
      ? `<section class="wrap wrap--wide related" aria-labelledby="related-title">
    <h2 id="related-title">Leia também</h2>
    <ul class="cards">${related.map(card).join("\n")}</ul>
  </section>`
      : ""
  }
</main>`;
  return page({ title: `${p.title} · Blog ConsultaPsi`, description: p.description, path, type: "article", jsonLd, body, noindex: p.draft });
}

function indexPage(all) {
  const description = "Artigos sobre saúde mental, terapia e a rotina do consultório de psicologia, escritos pela equipe do ConsultaPsi.";
  const jsonLd = [
    {
      "@context": "https://schema.org",
      "@type": "Blog",
      name: "Blog ConsultaPsi",
      description,
      url: `${SITE}/blog`,
      inLanguage: "pt-BR",
      publisher: ORG,
      blogPost: all.map((p) => ({ "@type": "BlogPosting", headline: p.title, url: `${SITE}/blog/${p.slug}`, datePublished: p.date })),
    },
  ];
  const body = `<main>
  <section class="wrap wrap--wide">
    <h1>Blog ConsultaPsi</h1>
    <p class="lede">Saúde mental e terapia explicadas de forma simples, e ideias práticas para quem atende no consultório.</p>
    <div class="filters" role="group" aria-label="Filtrar artigos">
      <a href="/blog" data-filter="" aria-current="true">Todos</a>
      ${Object.entries(CATEGORIES).map(([k, c]) => `<a href="/blog?c=${k}" data-filter="${k}">${c.label}</a>`).join("\n      ")}
    </div>
    <ul class="cards" id="posts">
${all.map(card).join("\n")}
    </ul>
    ${all.length === 0 ? '<p class="empty">Os primeiros artigos chegam em breve.</p>' : ""}
  </section>
</main>
<script>
(() => {
  const c = new URLSearchParams(location.search).get("c") || "";
  document.querySelectorAll("[data-filter]").forEach((a) => {
    const on = a.dataset.filter === c;
    if (on) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current");
  });
  if (c) document.querySelectorAll("#posts .card").forEach((li) => { li.hidden = li.dataset.category !== c; });
})();
</script>`;
  return page({ title: "Blog ConsultaPsi · Saúde mental, terapia e consultório", description, path: "/blog", jsonLd, body });
}

function feed(all) {
  const items = all
    .map(
      (p) => `<item>
  <title>${esc(p.title)}</title>
  <link>${SITE}/blog/${p.slug}</link>
  <guid>${SITE}/blog/${p.slug}</guid>
  <pubDate>${new Date(`${p.date}T12:00:00-03:00`).toUTCString()}</pubDate>
  <category>${CATEGORIES[p.category].label}</category>
  <description>${esc(p.description)}</description>
</item>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
<title>Blog ConsultaPsi</title>
<link>${SITE}/blog</link>
<description>Saúde mental, terapia e a rotina do consultório de psicologia.</description>
<language>pt-BR</language>
${items}
</channel>
</rss>
`;
}

function sitemap(all) {
  const today = new Date().toISOString().slice(0, 10);
  const newest = all.reduce((d, p) => (p.updated > d ? p.updated : d), "2026-12-24");
  const urls = [
    { loc: `${SITE}/`, lastmod: "2026-12-24" },
    { loc: `${SITE}/privacidade`, lastmod: "2026-12-24" },
    { loc: `${SITE}/blog`, lastmod: all.length ? newest : today },
    ...all.map((p) => ({ loc: `${SITE}/blog/${p.slug}`, lastmod: p.updated })),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n  </url>`).join("\n")}
</urlset>
`;
}

// ── build ──
const files = existsSync(SRC) ? readdirSync(SRC).filter((f) => f.endsWith(".md")) : [];
const posts = files
  .map(parse)
  .filter((p) => withDrafts || !p.draft)
  .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.title.localeCompare(b.title)));

const slugs = new Set();
for (const p of posts) {
  if (slugs.has(p.slug)) throw new Error(`slug repetido: ${p.slug}`);
  slugs.add(p.slug);
}

if (OUT !== join(ROOT, "site-vendas")) {
  // Prévia: copia a página de vendas inteira para a pasta de saída (sobrescreve; a pasta pode
  // estar aberta por um servidor local)
  cpSync(join(ROOT, "site-vendas"), OUT, { recursive: true, force: true });
}
const BLOG = join(OUT, "blog");
mkdirSync(BLOG, { recursive: true });
// Some os artigos que saíram (rascunho de volta, slug trocado)
for (const f of readdirSync(BLOG)) {
  if (f.endsWith(".html") && f !== "index.html" && !slugs.has(f.slice(0, -5))) rmSync(join(BLOG, f));
}
writeFileSync(join(BLOG, "index.html"), indexPage(posts));
for (const p of posts) writeFileSync(join(BLOG, `${p.slug}.html`), articlePage(p, posts));
writeFileSync(join(BLOG, "feed.xml"), feed(posts.filter((p) => !p.draft)));
writeFileSync(join(OUT, "sitemap.xml"), sitemap(posts.filter((p) => !p.draft)));

console.log(`blog: ${posts.length} artigo(s)${withDrafts ? " (com rascunhos)" : ""} → ${BLOG}`);
for (const p of posts) console.log(`  ${p.draft ? "[rascunho] " : ""}/blog/${p.slug}  (${p.minutes} min)`);
