/**
 * Cabeçalhos e rodapés de PDF: linhas que se repetem nas mesmas posições (topo/base) de várias páginas — título
 * repetido, nome da empresa, "Página 3 de 10", data de exportação. Usa só repetição e posição na página (nunca
 * frases de um documento específico). As demais regras de linha (metadados, avisos legais) ficam no servidor.
 *
 * pages: string[][] (linhas de cada página, de cima para baixo) → { text, removed: [{ text, reason }] }
 */
const EDGE = 3;   // linhas do topo e da base de cada página que podem ser cabeçalho/rodapé
const keyOf = (l) => String(l).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
const PAGE_NUM = /^\s*(?:[-–—]\s*)?(?:p[aá]g(?:ina)?\.?|page|p\.)?\s*\d{1,4}\s*(?:(?:de|of|\/|-)\s*\d{1,4})?\s*(?:[-–—]\s*)?$/i;

export function cleanPages(pages) {
  const removed = [];
  const n = pages.length;
  const edgeIdx = (ls, i) => i < EDGE || i >= ls.length - EDGE;
  const zone = (ls, i) => (i < EDGE ? 'T' : 'B');
  // em quantas páginas cada linha (com números trocados por #) aparece NA MESMA zona (topo ou base)
  const freq = new Map();
  pages.forEach((ls) => new Set(ls.map((l, i) => (edgeIdx(ls, i) ? zone(ls, i) + keyOf(l) : '')).filter(Boolean)).forEach((k) => freq.set(k, (freq.get(k) || 0) + 1)));
  // 2–3 páginas: precisa estar em todas; mais páginas: em 40% delas (no mínimo 3)
  const limit = n <= 3 ? n : Math.max(3, Math.ceil(n * 0.4));
  const seen = new Set();
  const repeated = (ls, i) => n >= 2 && edgeIdx(ls, i) && (freq.get(zone(ls, i) + keyOf(ls[i])) || 0) >= limit && ls[i].length <= 140;
  // a 1ª linha repetida só fica como título quando o documento não tem um título próprio logo abaixo
  // (cabeçalho "Manual de Procedimentos" + título "Reembolso de despesas" → o título é "Reembolso de despesas")
  const p0 = pages[0] || [];
  const own = p0.find((l, i) => keyOf(l) && !repeated(p0, i) && !PAGE_NUM.test(l));
  const ownTitle = !!own && own.length <= 80 && !/[.!?:;]$/.test(own.trim()) && !/^\s*\d/.test(own);
  const out = pages.map((ls, p) => ls.filter((l, i) => {
    const k = keyOf(l);
    if (!k) return false;
    // número de página no topo/base de qualquer página (também em PDFs de 1–2 páginas)
    if (edgeIdx(ls, i) && PAGE_NUM.test(l)) { removed.push({ text: l, reason: 'número de página' }); return false; }
    if (n >= 2 && edgeIdx(ls, i) && (freq.get(zone(ls, i) + k) || 0) >= limit && l.length <= 140) {
      // o título do documento (1ª linha da 1ª página) fica uma vez
      if (p === 0 && i === 0 && !ownTitle && !seen.has(k)) { seen.add(k); return true; }
      removed.push({ text: l, reason: 'cabeçalho/rodapé repetido' });
      return false;
    }
    return true;
  }));
  return { text: out.map((ls) => ls.join('\n')).join('\n\n'), removed };
}
