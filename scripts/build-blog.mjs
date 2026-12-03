/*
  Blog generator.

  Reads Markdown from blog-src/ and writes static pages into blog/:
    blog/index.html                       all series and articles
    blog/<series>/index.html              one series
    blog/<series>/<article>/index.html    one article
    blog/feed.xml, sitemap.xml            discovery files

  Usage:  npm install   (once)   then   npm run blog:build

  Add an article: create blog-src/<series>/NN-some-slug.md with front matter
  (title, description, date) and run the build. NN sets the order in the series.
  Add a series: add an entry to blog-src/series.json and create its folder.
  The generated files are committed, so the web host needs no build step.
*/
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import hljs from 'highlight.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'blog-src');
const OUT = join(ROOT, 'blog');
const SITE = 'https://pamaljithranasinghe.dev';
const AUTHOR = 'Pamaljith Ranasinghe';
const OG_IMAGE = `${SITE}/images/icons/icon-512.png`;

/* ---------- helpers ---------- */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const slugify = (s) => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, '').replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
const fmtDate = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const write = (rel, content) => {
  const file = join(OUT, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};

function parseFrontMatter(raw, file) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error(`${file}: missing front matter`);
  const meta = {};
  m[1].split('\n').forEach((line) => {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"(.*)"$/, '$1');
  });
  for (const k of ['title', 'description', 'date']) if (!meta[k]) throw new Error(`${file}: front matter needs "${k}"`);
  return { meta, body: m[2] };
}

/* ---------- markdown + syntax highlighting ---------- */
const LANG_ALIAS = { env: 'ini', dotenv: 'ini', sh: 'bash', shell: 'bash', blade: 'xml', html: 'xml', text: 'plaintext', txt: 'plaintext' };

const marked = new Marked({
  gfm: true,
  renderer: {
    heading({ tokens, depth }) {
      const html = this.parser.parseInline(tokens);
      const id = slugify(html);
      return `<h${depth} id="${id}">${html}<a class="anchor" href="#${id}" aria-label="Link to this section">#</a></h${depth}>\n`;
    },
    code({ text, lang }) {
      const m = (lang || '').match(/^(\S+)(?:\s+(.*))?$/);
      const name = m ? m[1] : 'text';
      const caption = m && m[2] ? m[2] : name;
      const alias = LANG_ALIAS[name] || name;
      const body = hljs.getLanguage(alias) ? hljs.highlight(text, { language: alias }).value : esc(text);
      return `<figure class="code"><figcaption><span>${esc(caption)}</span><button type="button" class="copy">Copy</button></figcaption><pre><code class="hljs">${body}</code></pre></figure>\n`;
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const external = /^https?:\/\//.test(href);
      return `<a href="${esc(href)}"${title ? ` title="${esc(title)}"` : ''}${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${text}</a>`;
    },
  },
});

/* ---------- load content ---------- */
const seriesList = JSON.parse(readFileSync(join(SRC, 'series.json'), 'utf8'));

for (const s of seriesList) {
  const dir = join(SRC, s.slug);
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => /^\d+-.+\.md$/.test(f)).sort() : [];
  s.articles = files.map((f, i) => {
    const { meta, body } = parseFrontMatter(readFileSync(join(dir, f), 'utf8'), `${s.slug}/${f}`);
    const slug = f.replace(/^\d+-/, '').replace(/\.md$/, '');
    const words = body.split(/\s+/).length;
    return {
      series: s, slug, part: i + 1, ...meta,
      minutes: Math.max(1, Math.round(words / 220)),
      // Articles may link to each other by file name (../02-some-slug/); published folders have no number prefix.
      html: marked.parse(body).replace(/href="(\.\.\/)(\d+-)([^"]+)"/g, 'href="$1$3"'),
      url: `blog/${s.slug}/${slug}/`,
    };
  });
  s.minutes = s.articles.reduce((n, a) => n + a.minutes, 0);
  s.url = `blog/${s.slug}/`;
}
const allArticles = seriesList.flatMap((s) => s.articles).sort((a, b) => b.date.localeCompare(a.date) || a.part - b.part);

/* ---------- page shell ---------- */
function shell({ title, description, path, depth, body, type = 'website', extraHead = '' }) {
  const up = '../'.repeat(depth);
  const canonical = `${SITE}/${path}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${canonical}">
<link rel="icon" href="${up}favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="32x32" href="${up}images/icons/favicon-32.png">
<link rel="icon" type="image/png" sizes="16x16" href="${up}images/icons/favicon-16.png">
<link rel="apple-touch-icon" href="${up}images/icons/apple-touch-icon.png">
<link rel="alternate" type="application/rss+xml" title="${AUTHOR} — Blog" href="${up}blog/feed.xml">
<meta property="og:type" content="${type}">
<meta property="og:site_name" content="${AUTHOR}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${OG_IMAGE}">
<meta name="twitter:card" content="summary">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<link rel="stylesheet" href="${up}css/styles.css">
<link rel="stylesheet" href="${up}css/blog.css">
<script>if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) document.documentElement.dataset.theme = 'light';</script>
${extraHead}</head>
<body>

<nav>
  <div class="wrap">
    <a href="${up}index.html" class="logo">pamal<span>.</span>dev</a>
    <div class="links">
      <a class="hide-m" href="${up}index.html#about">About</a>
      <a class="hide-m" href="${up}index.html#projects">Projects</a>
      <a href="${up}blog/index.html" class="active">Blog</a>
      <a href="${up}index.html#contact">Contact</a>
      <button class="toggle" id="theme" aria-label="Toggle theme">☾</button>
    </div>
  </div>
</nav>

${body}

<footer>© <span id="yr"></span> ${AUTHOR} · Colombo, Sri Lanka · <a href="${up}blog/feed.xml">RSS</a></footer>
<script src="${up}js/blog.js" defer></script>
</body>
</html>
`;
}

const rel = (depth) => '../'.repeat(depth);
const link = (depth, url) => `${rel(depth)}${url}index.html`;

/* ---------- pages ---------- */
function articleCard(a, depth, showSeries = true) {
  return `<a class="post-card" href="${link(depth, a.url)}">
        <span class="post-meta">${showSeries ? `${esc(a.series.title)} · Part ${a.part}` : `Part ${a.part}`}</span>
        <h3>${esc(a.title)}</h3>
        <p>${esc(a.description)}</p>
        <span class="post-foot">${fmtDate(a.date)} · ${a.minutes} min read</span>
      </a>`;
}

function indexPage() {
  const series = seriesList.map((s) => `<a class="series-card" href="${link(1, s.url)}">
        <h3>${esc(s.title)}</h3>
        <span class="post-foot">${s.articles.length} parts · ${s.minutes} min of reading →</span>
      </a>`).join('\n      ');
  const latest = allArticles.map((a) => articleCard(a, 1)).join('\n      ');
  const body = `<main class="wrap blog-home">
  <header class="blog-head">
    <span class="eyebrow">Blog</span>
    <h1>Let's talk about building software, end to end</h1>
  </header>

  <h2 class="blog-h2">Series</h2>
  <div class="series-grid">
      ${series}
  </div>

  <h2 class="blog-h2">All articles</h2>
  <div class="post-list">
      ${latest}
  </div>
</main>`;
  write('index.html', shell({
    title: `Blog — ${AUTHOR}`,
    description: 'Let\'s talk about building software end to end: core concepts, software architecture, clean code and design patterns, AI engineering, cloud and more.',
    path: 'blog/', depth: 1, body,
  }));
}

function seriesPage(s) {
  const items = s.articles.map((a) => `<li>
        <a class="part" href="${link(2, a.url)}">
          <span class="part-no">${String(a.part).padStart(2, '0')}</span>
          <span class="part-body">
            <strong>${esc(a.title)}</strong>
            <span>${esc(a.description)}</span>
            <small>${fmtDate(a.date)} · ${a.minutes} min read</small>
          </span>
        </a>
      </li>`).join('\n      ');
  const first = s.articles[0];
  const body = `<main class="wrap blog-home">
  <p class="crumbs"><a href="../index.html">Blog</a> <span>/</span> ${esc(s.title)}</p>
  <header class="blog-head">
    <span class="eyebrow">Series · ${s.articles.length} parts</span>
    <h1>${esc(s.title)}</h1>
    <p class="lead">${esc(s.description)}</p>
    ${first ? `<div class="btns"><a class="btn primary" href="${link(2, first.url)}">Start with part 1 →</a></div>` : ''}
  </header>
  <ol class="parts">
      ${items}
  </ol>
</main>`;
  write(`${s.slug}/index.html`, shell({
    title: `${s.title} — ${AUTHOR}`,
    description: s.description,
    path: s.url, depth: 2, body,
  }));
}

function articlePage(a) {
  const s = a.series;
  const prev = s.articles[a.part - 2];
  const next = s.articles[a.part];
  const nav = `<nav class="pager" aria-label="Series navigation">
    ${prev ? `<a class="prev" href="${link(3, prev.url)}"><small>← Previous</small><strong>${esc(prev.title)}</strong></a>` : '<span></span>'}
    ${next ? `<a class="next" href="${link(3, next.url)}"><small>Next →</small><strong>${esc(next.title)}</strong></a>` : '<span></span>'}
  </nav>`;
  const toc = [...a.html.matchAll(/<h2 id="([^"]+)">(.*?)<a class="anchor"/g)]
    .map((m) => `<li><a href="#${m[1]}">${m[2]}</a></li>`).join('');
  const jsonld = `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org', '@type': 'BlogPosting',
    headline: a.title, description: a.description, datePublished: a.date, dateModified: a.date,
    author: { '@type': 'Person', name: AUTHOR, url: SITE },
    mainEntityOfPage: `${SITE}/${a.url}`, image: OG_IMAGE,
    isPartOf: { '@type': 'CreativeWorkSeries', name: s.title },
  })}</script>\n`;
  const body = `<main class="wrap article-wrap">
  <article class="article">
    <p class="crumbs"><a href="../../index.html">Blog</a> <span>/</span> <a href="../index.html">${esc(s.title)}</a> <span>/</span> Part ${a.part}</p>
    <header>
      <span class="eyebrow">Part ${a.part} of ${s.articles.length}</span>
      <h1>${esc(a.title)}</h1>
      <p class="lead">${esc(a.description)}</p>
      <p class="byline">By ${AUTHOR} · ${fmtDate(a.date)} · ${a.minutes} min read</p>
    </header>
    ${toc ? `<aside class="toc" aria-label="In this article"><strong>In this article</strong><ul>${toc}</ul></aside>` : ''}
    <div class="prose">
${a.html}
    </div>
    ${nav}
    <p class="series-note">Part of the series <a href="../index.html">${esc(s.title)}</a>. Questions or corrections? <a href="../../../index.html#contact">Get in touch</a>.</p>
  </article>
</main>`;
  write(`${s.slug}/${a.slug}/index.html`, shell({
    title: `${a.title} — ${s.title}`,
    description: a.description,
    path: a.url, depth: 3, body, type: 'article', extraHead: jsonld,
  }));
}

function feed() {
  const items = allArticles.map((a) => `    <item>
      <title>${esc(a.title)}</title>
      <link>${SITE}/${a.url}</link>
      <guid>${SITE}/${a.url}</guid>
      <pubDate>${new Date(a.date + 'T00:00:00Z').toUTCString()}</pubDate>
      <description>${esc(a.description)}</description>
    </item>`).join('\n');
  write('feed.xml', `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${AUTHOR} — Blog</title>
    <link>${SITE}/blog/</link>
    <description>Building software end to end: core concepts, architecture, clean code, design patterns, AI and cloud.</description>
    <language>en</language>
${items}
  </channel>
</rss>
`);
}

function sitemap() {
  const urls = [
    { loc: `${SITE}/` },
    { loc: `${SITE}/blog/` },
    ...seriesList.map((s) => ({ loc: `${SITE}/${s.url}` })),
    ...allArticles.map((a) => ({ loc: `${SITE}/${a.url}`, lastmod: a.date })),
  ];
  writeFileSync(join(ROOT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${u.loc}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`).join('\n')}
</urlset>
`);
  writeFileSync(join(ROOT, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
}

/* ---------- run ---------- */
rmSync(OUT, { recursive: true, force: true });
indexPage();
seriesList.forEach((s) => { seriesPage(s); s.articles.forEach(articlePage); });
feed();
sitemap();
console.log(`Built ${allArticles.length} articles in ${seriesList.length} series.`);
