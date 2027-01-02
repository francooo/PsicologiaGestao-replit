// Verificador do blog (site.useconsultapsi.com.br/blog). Barra a publicação de artigos fora das
// regras editoriais. Usado pela publicação automática semanal e por quem publicar à mão.
//
//   npm run blog:check                 confere todos os artigos de content/blog
//   npm run blog:check -- <slug> ...   confere só esses (os outros entram na checagem de repetição)
//   npm run blog:check -- --online     também abre cada link externo (precisa de internet)
//
// Sai com código 1 se algum artigo reprovar; cada problema é listado com o motivo.

import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "content", "blog");
const args = process.argv.slice(2);
const online = args.includes("--online");
const only = args.filter((a) => !a.startsWith("--"));

const MIN_WORDS = 700;
const MAX_WORDS = 1600;

// Sites que podem ser citados: governo, conselhos, CVV e organismos de saúde. Um link fora daqui
// costuma ser endereço inventado ou fonte fraca.
const ALLOWED_HOSTS = [
  /(^|\.)gov\.br$/,
  /(^|\.)cfp\.org\.br$/,
  /(^|\.)crp\d*\.org\.br$/,
  /(^|\.)crprs\.org\.br$/,
  /(^|\.)crpsp\.org\.br$/,
  /(^|\.)cvv\.org\.br$/,
  /(^|\.)who\.int$/,
  /(^|\.)paho\.org$/,
  /(^|\.)fiocruz\.br$/,
  /(^|\.)cfm\.org\.br$/,
  /(^|\.)abp\.org\.br$/,
  /^site\.useconsultapsi\.com\.br$/,
  /^www\.useconsultapsi\.com\.br$/,
];

// Promessa de resultado, cura ou milagre (vedado pelo Código de Ética do psicólogo, art. 20).
const FORBIDDEN = [
  [/\bcur(a|ar|ado|ada|ou|am)\b/i, "promessa de cura"],
  [/\bgaranti(do|da|dos|das|mos|r)\b|\bgarantia de (resultado|melhora|sucesso)\b/i, "garantia de resultado"],
  [/\bmilagr/i, "promessa milagrosa"],
  [/\b100\s?%/i, "percentual absoluto"],
  [/\bsem efeitos? colatera/i, "afirmação sobre remédio"],
  [/\b(o|a) melhor psic[oó]log[oa]\b/i, "autopromoção profissional"],
];

// Nome de remédio não entra: o blog não fala de medicação específica (ato médico, Lei 12.842/2013).
const MEDICATIONS = [
  "fluoxetina", "sertralina", "escitalopram", "citalopram", "paroxetina", "venlafaxina", "desvenlafaxina",
  "duloxetina", "bupropiona", "mirtazapina", "trazodona", "amitriptilina", "nortriptilina", "clonazepam",
  "rivotril", "alprazolam", "frontal", "diazepam", "lorazepam", "zolpidem", "quetiapina", "risperidona",
  "olanzapina", "aripiprazol", "litio", "lítio", "carbamazepina", "lamotrigina", "valproato", "metilfenidato",
  "ritalina", "venvanse", "lisdexanfetamina", "pregabalina", "melatonina",
];

// Linha que alerta contra a promessa ("desconfie de promessas de cura") não conta.
const WARNING_CONTEXT = /promess|promet|desconfi|cuidado com|alerta|nenhum[a]? (profissional|psic)|n[aã]o existe/i;

// Tema sensível pede o contato do CVV 188 no texto.
const SENSITIVE = /suic[ií]d|autoles|automutila|tirar a pr[oó]pria vida|crise de p[aâ]nico|depress[aã]o|desesperan[cç]a/i;

const words = (s) => s.split(/\s+/).filter(Boolean).length;
const norm = (s) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 3);

function parse(file) {
  const raw = readFileSync(join(SRC, file), "utf8").replace(/\r\n/g, "\n");
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return { file, error: "falta o bloco --- no topo" };
  const meta = {};
  for (const line of m[1].split("\n")) {
    const i = line.indexOf(":");
    if (i < 0) continue;
    meta[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"(.*)"$/, "$1");
  }
  return { file, meta, body: m[2].trim() };
}

const files = readdirSync(SRC).filter((f) => f.endsWith(".md"));
const all = files.map(parse);
const slugs = new Set(all.map((a) => a.meta?.slug).filter(Boolean));
const targets = only.length ? all.filter((a) => only.includes(a.meta?.slug) || only.includes(a.file.replace(/\.md$/, ""))) : all;
if (only.length && targets.length !== only.length) {
  console.error(`Não encontrei: ${only.filter((s) => !targets.some((t) => t.meta?.slug === s || t.file === `${s}.md`)).join(", ")}`);
  process.exit(1);
}

// Devolve null se a página abriu, ou o motivo. Só resposta 2xx confirma a fonte: bloqueio de rede (403)
// e falha de conexão também reprovam, porque um endereço inventado daria o mesmo resultado.
async function linkProblem(url) {
  let why;
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(15000), headers: { "User-Agent": "Mozilla/5.0 (blog-check)" } });
      if (r.ok) return null;
      if (r.status === 404 || r.status === 410) return `link para página que não existe: ${url}`;
      why = `HTTP ${r.status}`;
    } catch (e) {
      why = e.cause?.code || e.name;
    }
  }
  return `não consegui confirmar o link (${why}): ${url}`;
}

let failed = 0;
for (const a of targets) {
  const problems = [];
  if (a.error) problems.push(a.error);
  else {
    const { meta, body } = a;
    for (const k of ["title", "description", "date", "category", "slug", "draft"]) if (!meta[k]) problems.push(`falta "${k}"`);
    if (meta.slug && `${meta.slug}.md` !== a.file) problems.push(`slug "${meta.slug}" diferente do nome do arquivo`);
    if (meta.slug && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(meta.slug)) problems.push("slug só com letras minúsculas, números e hífen");
    if (meta.category && !["pacientes", "psicologas"].includes(meta.category)) problems.push(`categoria "${meta.category}" inválida`);
    if (meta.date && !/^\d{4}-\d{2}-\d{2}$/.test(meta.date)) problems.push("date no formato AAAA-MM-DD");
    if (meta.draft && !["true", "false"].includes(meta.draft)) problems.push("draft deve ser true ou false");
    if (meta.title && meta.title.length > 70) problems.push(`title com ${meta.title.length} caracteres (máximo 70)`);
    if (meta.description && (meta.description.length < 70 || meta.description.length > 160))
      problems.push(`description com ${meta.description.length} caracteres (entre 70 e 160)`);

    const n = words(body);
    if (n < MIN_WORDS || n > MAX_WORDS) problems.push(`${n} palavras (entre ${MIN_WORDS} e ${MAX_WORDS})`);
    const h2 = (body.match(/^## /gm) || []).length;
    if (h2 < 3) problems.push(`só ${h2} subtítulos "##" (mínimo 3)`);
    if (/^# /m.test(body)) problems.push('não use "# " no corpo: o título já vem do topo');

    const plain = `${meta.title || ""}\n${meta.description || ""}\n${body}`.replace(/\]\([^)]*\)/g, "]");
    for (const line of plain.split("\n")) {
      if (WARNING_CONTEXT.test(line)) continue;
      for (const [re, why] of FORBIDDEN) {
        const hit = line.match(re);
        if (hit) problems.push(`${why}: "${hit[0]}"`);
      }
    }
    const lower = plain.toLowerCase();
    for (const med of MEDICATIONS) if (new RegExp(`\\b${med}\\b`, "i").test(lower)) problems.push(`nome de remédio: "${med}"`);
    if (SENSITIVE.test(plain) && !/\b188\b/.test(plain)) problems.push("tema sensível sem o CVV 188");

    const links = [...body.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => m[1]);
    const toOpen = new Set();
    for (const href of links) {
      if (href.startsWith("/blog/")) {
        const target = href.replace(/^\/blog\//, "").replace(/[#?].*$/, "");
        if (target && !slugs.has(target)) problems.push(`link interno para artigo que não existe: ${href}`);
        continue;
      }
      if (href.startsWith("/") || href.startsWith("#")) continue;
      let host;
      try {
        const u = new URL(href);
        if (u.protocol !== "https:") problems.push(`link sem https: ${href}`);
        host = u.hostname;
      } catch {
        problems.push(`link inválido: ${href}`);
        continue;
      }
      if (!ALLOWED_HOSTS.some((re) => re.test(host))) problems.push(`fonte fora da lista permitida: ${host}`);
      else if (online) toOpen.add(href);
    }
    problems.push(...(await Promise.all([...toOpen].map(linkProblem))).filter(Boolean));

    // Repetição: título muito parecido com outro artigo
    const mine = new Set(norm(meta.title || ""));
    for (const o of all) {
      if (o === a || !o.meta?.title) continue;
      const theirs = norm(o.meta.title);
      const common = theirs.filter((w) => mine.has(w)).length;
      if (mine.size && common / Math.min(mine.size, theirs.length || 1) >= 0.7) problems.push(`título parecido demais com "${o.meta.title}"`);
    }
  }
  if (problems.length) {
    failed++;
    console.log(`REPROVADO  ${a.file}`);
    for (const p of problems) console.log(`  - ${p}`);
  } else console.log(`ok         ${a.file}`);
}

console.log(failed ? `\n${failed} artigo(s) reprovado(s).` : `\nTodos os ${targets.length} artigo(s) passaram.`);
process.exit(failed ? 1 : 0);
