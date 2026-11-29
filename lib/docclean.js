'use strict';
/**
 * Remove do texto extraído o que não é conteúdo do processo: números de página, "Página X de Y", nomes de arquivo,
 * endereços de site soltos, datas de atualização, avisos legais, metadados de exportação (Confluence/Word) e
 * referências bibliográficas. Vale para qualquer documento: só olha a FORMA da linha (posição, repetição, padrão),
 * nunca frases de um documento específico.
 *
 * A remoção por repetição/posição na página (cabeçalho e rodapé que se repetem em todas as páginas) é feita na
 * extração do PDF (public/cleanpdf.mjs); aqui ficam as regras de linha, que valem também para texto colado e URLs.
 */

const PAGE_NUM = /^\s*(?:[-–—]\s*)?(?:p[aá]g(?:ina)?\.?|page|p\.)?\s*\d{1,4}\s*(?:(?:de|of|\/|-)\s*\d{1,4})?\s*(?:[-–—]\s*)?$/i;
const URL_ONLY = /^\s*(?:https?:\/\/|www\.)\S+\s*$/i;
const FILE_NAME = /^\s*[\w\-.() ]{1,80}\.(?:pdf|docx?|xlsx?|pptx?|html?|txt|odt|png|jpe?g)\s*$/i;
const DATE = String.raw`(?:\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}|\d{1,2}\s+de\s+[a-zç]+\s+de\s+\d{4}|[a-zç]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{4}-\d{2}-\d{2})`;
const DATE_ONLY = new RegExp(`^\\s*(?:[a-zç-]+-feira,?\\s*)?${DATE}(?:\\s*(?:às|as|,)?\\s*\\d{1,2}[:h]\\d{2})?\\s*$`, 'i');
// metadados de edição/exportação ("Criado por Ana, modificado pela última vez em…", "Atualizado em 03/05/2024",
// "Exportado em", "Versão 3", "Rev. 2", "Gerado automaticamente")
const META = /^\s*(?:criado\s+(?:por|em)\b|modificad[oa]\s+(?:por|em|pela)\b|[uú]ltima\s+(?:atualiza[cç][aã]o|modifica[cç][aã]o|altera[cç][aã]o|revis[aã]o)\b|atualizad[oa]\s+em\b|publicad[oa]\s+em\b|exportad[oa]\s+em\b|gerad[oa]\s+(?:em|automaticamente)\b|impress[oa]\s+em\b|data\s+de\s+(?:cria[cç][aã]o|publica[cç][aã]o|revis[aã]o|atualiza[cç][aã]o|emiss[aã]o)\b|vers[aã]o\s*[:.]?\s*v?\d+(?:\.\d+)*\s*$|rev(?:is[aã]o)?\.?\s*[:.]?\s*\d+\s*$|autor(?:es|a)?\s*:|elaborad[oa]\s+por\b|aprovad[oa]\s+por\s*:|respons[aá]vel\s+pelo\s+documento\b|c[oó]digo\s+do\s+documento\b|documento\s+n[ºo°.]|classifica[cç][aã]o\s*:|p[aá]gina\s+inicial\s*[>/])/i;
// avisos legais
const LEGAL = /(?:©|\(c\)\s*\d{4}|\bcopyright\b|todos\s+os\s+direitos\s+reservados|all\s+rights\s+reserved|proibida\s+a\s+reprodu[cç][aã]o|uso\s+(?:interno|restrito)\b|^\s*confidencial\s*$|documento\s+(?:confidencial|controlado)|c[oó]pia\s+n[aã]o\s+controlada|informa[cç][aã]o\s+(?:confidencial|restrita))/i;
// referência bibliográfica ("Disponível em: …. Acesso em: …", "SOBRENOME, Nome. Título. Editora, 2020.")
const BIBLIO_I = /(?:dispon[ií]vel\s+em\s*:|acesso\s+em\s*:|acessado\s+em\s*:|^\s*fonte\s*:)/i;
const BIBLIO_AUTHOR = /^\s*[A-ZÀ-Ú]{2,}(?:\s+[A-ZÀ-Ú]{2,})*,\s+[A-ZÀ-Ú][a-zà-ú]+.*\.\s+\d{4}\.?\s*$/;
const BIBLIO = { test: (l) => BIBLIO_I.test(l) || BIBLIO_AUTHOR.test(l) };
const BIBLIO_SECTION = /^\s*(?:\d+[.)]?\s*)?(?:refer[eê]ncias(?:\s+bibliogr[aá]ficas)?|bibliografia|fontes(?:\s+consultadas)?|hist[oó]rico\s+de\s+(?:vers[oõ]es|revis[oõ]es|altera[cç][oõ]es)|controle\s+de\s+vers[oõ]es)\s*:?\s*$/i;
// trilha de navegação ("Espaço > Página > Subpágina") e linha de "Anexos/Comentários/Curtir" do Confluence
const BREADCRUMB = /^\s*[^>/]{1,40}(?:\s+[>»›/]\s+[^>/]{1,40}){2,}\s*$/;
const CONFLUENCE = /^\s*(?:curtir|like|seja o primeiro a curtir|nenhum r[oó]tulo|no labels|r[oó]tulos?\s*:|labels?\s*:|anexos?\s*\(\d+\)|coment[aá]rios?\s*\(\d+\)|escrever um coment[aá]rio|add comment|page\s+tree|[aá]rvore de p[aá]ginas)\s*$/i;

/**
 * Instrução do processo (item numerado, ou frase que começa com verbo / "o <responsável> <verbo>"): nunca é removida
 * por parecer metadado — "Marque o documento como confidencial", "Salve como relatorio.xlsx" e "Informe a data de
 * criação" são PASSOS. Só número de página e endereço solto continuam saindo.
 */
let _inf = null;
function isInstruction(l) {
  if (/^\s*\d{1,2}(?:\.\d{1,2})*[.)]\s+\S+\s+\S+/.test(l) && !BIBLIO_I.test(l)) return true;
  const w = l.split(/\s+/);
  if (w.length < 4 || /:$/.test(w[0]) || BIBLIO_I.test(l)) return false;
  _inf ||= require('./shorten').toInfinitive;
  const first = w[0].toLowerCase().replace(/[^a-zà-ú-]/g, '');
  if (/^(criad|modificad|atualizad|publicad|exportad|gerad|impress|elaborad|aprovad|vers|rev|autor|p[aá]gina|copyright|acesso|acessado|dispon)/.test(first)) return false;
  return !!_inf(first, { strict: true }) || (/^(o|a|os|as)$/i.test(w[0]) && /^[a-zà-ú]+(a|e|am|em)$/i.test(w[2] || '') && !!_inf(w[2].toLowerCase()));
}

/** motivo pelo qual a linha não é conteúdo (ou '') */
function metaReason(line) {
  const l = String(line || '').trim();
  if (!l) return '';
  if (isInstruction(l)) return PAGE_NUM.test(l) ? 'número de página' : URL_ONLY.test(l) ? 'endereço de site' : '';
  if (PAGE_NUM.test(l)) return 'número de página';
  if (URL_ONLY.test(l)) return 'endereço de site';
  if (FILE_NAME.test(l)) return 'nome de arquivo';
  if (DATE_ONLY.test(l)) return 'data';
  if (META.test(l) && l.length <= 160) return 'metadado do documento';
  if (LEGAL.test(l) && l.length <= 200) return 'aviso legal';
  if (BIBLIO.test(l)) return 'referência bibliográfica';
  if (BREADCRUMB.test(l) && l.length <= 120 && !/[.!?]$/.test(l)) return 'trilha de navegação';
  if (CONFLUENCE.test(l)) return 'interface de exportação';
  return '';
}

/**
 * Limpa o texto. Devolve { text, removed: [{ text, reason }] }.
 * Seções de referências/histórico de versões são removidas até o próximo título.
 */
function stripMeta(text) {
  const removed = [];
  const out = [];
  let skipSection = false;
  for (const raw of String(text || '').split('\n')) {
    const l = raw.trim();
    if (BIBLIO_SECTION.test(l)) { skipSection = true; removed.push({ text: l, reason: 'seção de referências/versões' }); continue; }
    // fim da seção ignorada: linha vazia seguida de título (curto, sem ponto final)
    if (skipSection) {
      if (l && l.length <= 60 && !/[.;,:]$/.test(l) && /^[A-ZÀ-Ú0-9]/.test(l) && !BIBLIO.test(l) && !/\d{4}/.test(l)) skipSection = false;
      else { if (l) removed.push({ text: l, reason: 'seção de referências/versões' }); continue; }
    }
    const why = metaReason(l);
    if (why) { removed.push({ text: l, reason: why }); continue; }
    // URL no fim de uma linha de conteúdo ("Acesse o portal (https://…)") fica; só a URL solta sai
    out.push(raw);
  }
  return { text: out.join('\n').replace(/\n{3,}/g, '\n\n'), removed };
}

/** resumo para a aba Análise */
function removedSummary(removed) {
  if (!removed.length) return '';
  const by = new Map();
  for (const r of removed) by.set(r.reason, (by.get(r.reason) || 0) + 1);
  return `Removidos do texto antes de gerar (não são atividades): ${[...by].map(([k, n]) => `${n} ${k}${n > 1 ? (k.endsWith('l') ? 's' : 's') : ''}`).join(', ')}.`;
}

module.exports = { stripMeta, metaReason, removedSummary, isInstruction };
