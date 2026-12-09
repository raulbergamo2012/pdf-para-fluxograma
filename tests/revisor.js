/* Testes do Gemini como REVISOR do fluxograma (v4.5.0) — em todos os tipos (Processo, Decisão e Funcional).
 * Gemini simulado num servidor HTTP local (formato da Gemini API). Documentos genéricos; nada é específico de um PDF.
 *   node tests/revisor.js          (também roda em: npm test)
 */
const assert = require('assert');
const http = require('http');
const { heuristicMermaid } = require('../lib/heuristic');
const { finalize } = require('../lib/pipeline');
const { fromMermaid, toMermaid } = require('../lib/model');
const A = require('../lib/assistant');
const R = require('../lib/review');

const DOC = `Solicitação de reembolso
1. O colaborador anexa o comprovante da despesa.
2. O colaborador informa o valor e a data.
3. O gestor verifica se os dados estão corretos.
4. Se o valor estiver dentro do limite, o gestor aprova a solicitação. Caso contrário, o colaborador corrige a solicitação e volta ao passo 2.
5. O financeiro realiza o pagamento.`;
const TYPES = ['processo', 'decisao', 'raias'];
const gen = (text, type) => { const report = {}; return finalize(heuristicMermaid(text, 'Doc', 'TD', type, { report }), { text, type, content: report.content, sources: report.sources }).code; };
const typeOf = (code) => (/^%%\s*tipo:\s*(\w+)/m.exec(code) || [])[1];
/** fluxo com defeitos: falta a etapa de pagamento e há uma atividade inventada com texto longo */
function broken(code) {
  const m = fromMermaid(code);
  const pay = [...m.nodes.values()].find((n) => /pag/i.test(n.label));
  const ap = [...m.nodes.values()].find((n) => /Aprovar/i.test(n.label));
  const outs = m.edges.filter((e) => e.from === pay.id).map((e) => e.to);
  m.edges = m.edges.filter((e) => e.from !== pay.id && e.to !== pay.id);
  m.nodes.delete(pay.id);
  m.nodes.set('X9', { id: 'X9', label: 'Enviar relatório mensal para auditoria externa', type: 'process', open: '[', close: ']', group: ap.group, order: 99, classes: new Set() });
  m.edges.push({ from: ap.id, to: 'X9', label: '' }, { from: 'X9', to: outs[0] || 'FIM', label: '' });
  return toMermaid(m);
}

// ------------------------------------------------------------------ Gemini simulado
let reviewReply = () => ({ summary: 'Fluxo coerente com o documento.', scores: { fidelidade: 90, logica: 90, decisoes: 90, visual: 85, textos: 85, regrasTipo: 90 }, problems: [], recommendRedo: false });
let editReply = () => ({ intent: 'informar', message: 'ok', operations: [], warnings: [], requiresConfirmation: false });
let failMode = '';
const calls = [];
const mock = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    const send = (st, o) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (failMode === 'unavailable') return send(503, { error: { code: 503, message: 'The model is overloaded.', status: 'UNAVAILABLE' } });
    const j = JSON.parse(b || '{}');
    const isReview = j.systemInstruction.parts[0].text.includes('atuando como REVISOR');
    const t = [...j.contents].reverse().find((c) => c.role === 'user' && c.parts[0].text.includes('CONTEXTO ATUAL')).parts[0].text;
    const ctx = JSON.parse(/CONTEXTO ATUAL \(JSON\):\n([\s\S]*?)\n\nPEDIDO DO USUÁRIO:/.exec(t)[1]);
    const ped = /PEDIDO DO USUÁRIO: ([\s\S]*)$/.exec(t)[1];
    calls.push({ isReview, ctx, ped, system: j.systemInstruction.parts[0].text });
    const out = failMode === 'garbage' ? { nota: 'boa' } : isReview ? reviewReply(ctx) : editReply(ctx, ped);
    send(200, { candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(out) }] } }] });
  });
});
const node = (ctx, re) => ctx.fluxograma.nodes.find((n) => re.test(n.label));

let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n      ')); } }

(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  process.env.GEMINI_BASE_URL = `http://127.0.0.1:${mock.address().port}/v1beta`;
  process.env.GEMINI_API_KEY = 'CHAVE-DE-TESTE-REVISOR-0000';
  process.env.GEMINI_RETRY_MS = '50';
  delete process.env.GEMINI_MODEL;
  const G = require('../lib/gemini');

  console.log('Cálculo das notas e classificação');
  await test('notas por categoria, peso e teto com problema crítico', () => {
    assert.deepStrictEqual(R.computeScores([]), { fidelidade: 100, logica: 100, decisoes: 100, visual: 100, textos: 100, regrasTipo: 100, geral: 100 });
    const s = R.computeScores([{ category: 'textos', severity: 'melhoria' }, { category: 'textos', severity: 'melhoria' }, { category: 'fidelidade', severity: 'adaptacao' }]);
    assert.strictEqual(s.textos, 88); assert.strictEqual(s.fidelidade, 90);
    assert.strictEqual(s.geral, Math.round(0.25 * 90 + 0.2 * 100 + 0.15 * 100 + 0.1 * 100 + 0.1 * 88 + 0.2 * 100));
    const c = R.computeScores([{ category: 'logica', severity: 'critico' }], { fidelidade: 100, logica: 100, decisoes: 100, visual: 100, textos: 100, regrasTipo: 100 });
    assert.strictEqual(c.logica, 69, 'categoria com crítico fica no máximo em 69');
    assert(c.geral <= 79, 'crítico pendente: nota geral não passa de 79');
    const g = R.computeScores([], { fidelidade: 50, logica: 100, decisoes: 100, visual: 100, textos: 100, regrasTipo: 100 });
    assert.strictEqual(g.fidelidade, 80, '60% problemas + 40% Gemini');
    const ign = R.computeScores([{ category: 'logica', severity: 'critico', ignored: true }]);
    assert.strictEqual(ign.logica, 100, 'problema ignorado não conta');
  });
  await test('classificação (sem "perfeito")', () => {
    assert.strictEqual(R.classify(90, 0), 'Aprovado');
    assert.strictEqual(R.classify(75, 0), 'Bom, com ajustes');
    assert.strictEqual(R.classify(60, 0), 'Requer revisão');
    assert.strictEqual(R.classify(30, 0), 'Problemas críticos');
    assert.strictEqual(R.classify(75, 1), 'Requer revisão');
    assert.strictEqual(R.classify(60, 2), 'Problemas críticos');
    assert(!R.CLASSES.some((c) => /perfeit/i.test(c)));
  });

  console.log('Linguagem simples e Funcional simplificado');
  await test('textos sem ids internos nem códigos de tipo', () => {
    const m = fromMermaid('%% tipo: raias\nflowchart TD\n INICIO(["Início"]) --> P3["Escolher e-mail"]\n P3 --> D4{"Deseja digitar seu nome?"}\n D4 -->|Sim| FIM(["Fim"])\n D4 -->|Não| FIM');
    const h = R.humanize("O nó D4 vem depois de 'Escolher e-mail' (P3).", m);
    assert(!/\b(D4|P3)\b/.test(h) && /"Deseja digitar seu nome\?"/.test(h), h);
  });
  await test('"antes → depois" de cada correção, em linhas curtas', () => {
    const l = R.changeLines({ changed: [{ label: 'Digitar seu nome', changes: ['texto: "Deseja digitar seu nome?" → "Digitar seu nome"', 'símbolo: decision → process'] }], added: [{ label: 'Informar e-mail' }], removed: [], edgesAdded: [], edgesRemoved: [] });
    assert.deepStrictEqual(l, ['“Deseja digitar seu nome?” → “Digitar seu nome”', '“Digitar seu nome” deixa de ser pergunta', '+ “Informar e-mail”']);
  });
  await test('Funcional simplificado (sem raias): falta de raias NÃO é problema', async () => {
    const SIMPLE = 'Cadastro\n1. Abra o site.\n2. Escolha um e-mail.\n3. Digite seu nome.\n4. Crie uma senha.';
    const code = gen(SIMPLE, 'raias');
    assert(R.isSimplified(fromMermaid(code), 'raias'), 'documento sem responsáveis gera o Funcional simplificado');
    reviewReply = () => ({ summary: 's', scores: { fidelidade: 90, logica: 90, decisoes: 90, visual: 90, textos: 90, regrasTipo: 40 }, problems: [
      { severity: 'critico', category: 'regrasTipo', element: '', title: 'Ausência de raias no fluxograma funcional', description: 'A lista de raias está vazia e nenhum nó possui responsável atribuído.', reason: 'r', suggestion: 'Criar raias.' },
      { severity: 'melhoria', category: 'textos', element: '', title: 'Título genérico', description: 'd', reason: 'r', suggestion: 's' }] });
    const r = await R.analyze({ code, type: 'raias', text: SIMPLE }, G);
    assert(!r.problems.some((p) => /raias/i.test(p.title)), 'falso alarme de raias descartado');
    assert(r.problems.some((p) => p.title === 'Título genérico'), 'os outros problemas continuam');
    assert(!r.problems.some((p) => /Raias são responsáveis|responsável inventado|responsabilidade visíveis/i.test(p.title)), 'critérios de raias não se aplicam');
    const c = calls[calls.length - 1];
    assert(/SIMPLIFICADO/.test(c.system) && /SIMPLIFICADO/.test(c.ctx.formato), 'o Gemini é avisado');
  });

  console.log('Onde, o que escrever, passo a passo e conversa');
  await test('passo do PDF que falta: onde entra, o texto e o passo a passo no Editor manual', async () => {
    const code = broken(gen(DOC, 'raias'));
    const f = R.localFindings(fromMermaid(code), { type: 'raias', text: DOC });
    const miss = f.find((p) => p.title === 'Falta um passo do PDF');
    assert(/^Novo passo (entre|logo depois de|logo antes de) "/.test(miss.where), miss.where);
    assert.strictEqual(miss.whatToWrite, 'Pagar');
    assert(miss.steps.length >= 4 && miss.steps.some((x) => /escreva: Pagar/.test(x)) && /Salvar Edições/.test(miss.steps[miss.steps.length - 1]));
    const long = f.find((p) => p.title === 'Texto longo demais');
    assert(long.where.startsWith('"Enviar relatório') && /entre|depois de/.test(long.where) && long.whatToWrite && long.steps.some((x) => /troque o texto por/.test(x)));
  });
  await test('Gemini: mensagem em conversa, onde/o que escrever/passos, e conferência do que foi corrigido', async () => {
    const code = gen(DOC, 'raias');
    reviewReply = (ctx) => {
      const n = node(ctx, /Informar valor/);
      return { message: 'Seu fluxograma está bem encaminhado: segue a ordem do PDF. O que mais pesa é o passo P2 incompleto.', summary: 's', strengths: ['Segue a ordem do documento.'], scores: { fidelidade: 80, logica: 90, decisoes: 90, visual: 90, textos: 80, regrasTipo: 90 },
        problems: [{ severity: 'melhoria', category: 'textos', element: n.id, title: 'Texto incompleto', description: 'Você escreveu só "Informar valor", mas o PDF pede valor e data.', reason: 'r', suggestion: 'Inclua a data.', where: '', whatToWrite: 'Informar valor e data', steps: ['Clique duas vezes em ' + n.id + ' e troque o texto.'] }],
        previousCheck: ctx.analiseAnterior ? [{ title: 'Texto longo demais', status: 'feito', comment: 'Você encurtou o texto, ficou ótimo.' }, { title: 'Falta um passo do PDF', status: 'pendente', comment: 'O pagamento ainda não entrou.' }] : [] };
    };
    const r1 = await R.analyze({ code, type: 'raias', text: DOC }, G);
    assert(/^Seu fluxograma/.test(r1.message) && !/\bP2\b/.test(r1.message), 'mensagem de conversa, sem ids: ' + r1.message);
    const p = r1.problems.find((x) => x.title === 'Texto incompleto');
    assert(/^"Informar valor", entre "/.test(p.where), 'onde preenchido pelo app: ' + p.where);
    assert.strictEqual(p.whatToWrite, 'Informar valor e data');
    assert(p.steps[0].includes('"Informar valor"') && /Salvar Edições/.test(p.steps[p.steps.length - 1]), 'passos citam a etapa pelo texto e terminam salvando');
    assert.deepStrictEqual(r1.previousCheck, [], 'sem análise anterior, não há conferência');
    const r2 = await R.analyze({ code, type: 'raias', text: DOC, previous: r1 }, G);
    const rec = calls[calls.length - 1].ctx.analiseAnterior.recomendacoes;
    assert(rec.some((x) => x.titulo === 'Texto incompleto' && x.textoSugerido === 'Informar valor e data'), 'o Gemini recebe o que recomendou antes');
    assert(r2.previousCheck.length === 2 && r2.previousCheck[0].status === 'feito' && r2.previousCheck[1].status === 'pendente');
    assert(/COMO ESCREVER/.test(calls[calls.length - 1].system) && /você/.test(calls[calls.length - 1].system));
  });

  for (const type of TYPES) {
    const good = gen(DOC, type), bad = broken(good);
    const tag = `[${type}]`;
    const an = (code, extra = {}) => R.analyze({ code, type, text: DOC, title: 'Doc', ...extra }, G);

    await test(`${tag} análise completa: notas, classificação, problemas com todos os campos`, async () => {
      reviewReply = (ctx) => {
        const n = node(ctx, /Informar valor/);
        return { strengths: ['Segue a ordem do documento.', 'O passo P1 está perfeito.'], summary: 'O fluxo está perfeito em quase tudo.', scores: { fidelidade: 80, logica: 85, decisoes: 80, visual: 75, textos: 70, regrasTipo: 80 },
          problems: [{ severity: 'melhoria', category: 'textos', element: n.id, title: 'Texto incompleto', description: 'Falta a data.', reason: 'O documento pede valor e data.', pdfExcerpt: 'O colaborador informa o valor e a data', suggestion: 'Usar "Informar valor e data".', operations: [{ op: 'update_node', id: n.id, label: 'Informar valor e data' }] }], recommendRedo: false };
      };
      const r = await an(good);
      assert(!r.error, r.message);
      for (const k of ['fidelidade', 'logica', 'decisoes', 'visual', 'textos', 'regrasTipo', 'geral']) assert(Number.isInteger(r.scores[k]) && r.scores[k] >= 0 && r.scores[k] <= 100, k);
      assert(R.CLASSES.includes(r.classification));
      assert(!/perfeit/i.test(r.summary), 'nunca "perfeito"');
      assert(Array.isArray(r.strengths) && r.strengths.length === 2 && !r.strengths.some((x) => /\bP\d\b|perfeit/.test(x)), 'o que está bom, em linguagem simples: ' + JSON.stringify(r.strengths));
      assert(/O que está bom|strengths/.test(calls[calls.length - 1].system) && /Editor manual/.test(calls[calls.length - 1].system), 'o Gemini só avalia e orienta o Editor manual');
      const p = r.problems.find((x) => x.title === 'Texto incompleto');
      for (const f of ['id', 'severity', 'category', 'element', 'elementLabel', 'title', 'description', 'reason', 'pdfExcerpt', 'suggestion']) assert(f in p, f);
      assert(p.fixValid && p.safe && p.fixKind === 'texto', 'correção de texto ensaiada e segura');
      assert.deepStrictEqual(p.change, ['“Informar valor” → “Informar valor e data”'], 'mostra antes → depois');
      const c = calls[calls.length - 1];
      assert(c.isReview && c.ctx.tipo === type && c.ctx.documento.texto.includes('reembolso') && Array.isArray(c.ctx.verificacoesAutomaticas));
      assert(type === 'raias' || /NÃO usa raias/.test(c.system), 'não exige raias onde o tipo não usa');
    });

    await test(`${tag} problema crítico e adaptação detectados mesmo se o Gemini não apontar`, async () => {
      reviewReply = () => ({ summary: 'ok', scores: { fidelidade: 95, logica: 95, decisoes: 95, visual: 95, textos: 95, regrasTipo: 95 }, problems: [] });
      const r = await an(bad);
      const crit = r.problems.filter((p) => p.severity === 'critico'), adapt = r.problems.filter((p) => p.severity === 'adaptacao');
      assert(crit.some((p) => p.title === 'Falta um passo do PDF' && /pagamento/.test(p.pdfExcerpt)), 'etapa removida = crítico com trecho do PDF');
      assert(adapt.some((p) => p.elementLabel.startsWith('Enviar relatório')), 'elemento fora do PDF = adaptação');
      assert(r.problems.some((p) => p.severity === 'melhoria' && p.title === 'Texto longo demais'), 'texto longo = melhoria');
      assert(r.scores.fidelidade <= 69 && r.scores.geral <= 79 && r.classification !== 'Aprovado');
      assert.strictEqual(r.problems[0].severity, 'critico', 'críticos primeiro');
    });

    await test(`${tag} trecho do PDF inventado pelo Gemini é trocado por um trecho real`, async () => {
      reviewReply = (ctx) => ({ summary: 's', scores: { fidelidade: 80, logica: 80, decisoes: 80, visual: 80, textos: 80, regrasTipo: 80 }, problems: [{ severity: 'melhoria', category: 'textos', element: node(ctx, /Anexar/).id, title: 'Título genérico', description: 'd', reason: 'r', pdfExcerpt: 'O diretor assina o contrato em três vias', suggestion: 's' }] });
      const r = await an(good);
      const p = r.problems.find((x) => x.title === 'Título genérico');
      assert(!/diretor/.test(p.pdfExcerpt), 'trecho inexistente descartado');
      assert(!p.pdfExcerpt || R.excerptInDoc(DOC, p.pdfExcerpt));
    });

    await test(`${tag} Gemini não pode exigir raias em tipo sem raias`, async () => {
      reviewReply = (ctx) => ({ summary: 's', scores: { fidelidade: 80, logica: 80, decisoes: 80, visual: 80, textos: 80, regrasTipo: 60 }, problems: [{ severity: 'melhoria', category: 'regrasTipo', element: '', title: 'Faltam raias de responsáveis', description: 'Separar em raias.', reason: 'r', suggestion: 'Criar raias para cada responsável.' }] });
      const r = await an(good);
      const has = r.problems.some((p) => /raias/.test(p.title));
      assert(type === 'raias' ? has : !has);
    });

    await test(`${tag} correção individual → prévia validada, original preservado`, async () => {
      reviewReply = () => ({ summary: 's', scores: { fidelidade: 70, logica: 90, decisoes: 90, visual: 90, textos: 80, regrasTipo: 90 }, problems: [] });
      const before = bad;
      const r = await an(bad);
      const long = r.problems.find((p) => p.title === 'Texto longo demais');
      const n0 = calls.length;
      const f = await R.fixProblems({ code: bad, type, text: DOC, problems: [long] }, G);
      assert.strictEqual(calls.length, n0, 'correção já ensaiada: não precisa chamar o Gemini');
      assert(f.previewCode && f.validation.ok && f.fixed[0] === long.id && typeOf(f.previewCode) === type);
      assert.strictEqual(bad, before, 'o código atual não muda');
    });

    await test(`${tag} correção em lote (selecionados / ajustes seguros / críticos)`, async () => {
      reviewReply = (ctx) => ({ summary: 's', scores: { fidelidade: 70, logica: 90, decisoes: 90, visual: 90, textos: 80, regrasTipo: 90 },
        problems: [{ severity: 'melhoria', category: 'textos', element: node(ctx, /Informar valor/).id, title: 'Texto incompleto', description: 'd', reason: 'r', suggestion: 's', operations: [{ op: 'update_node', id: node(ctx, /Informar valor/).id, label: 'Informar valor e data' }] }] });
      const r = await an(bad);
      const safe = r.problems.filter((p) => p.safe);
      assert(safe.length >= 2, 'texto longo + texto incompleto são seguros');
      const f = await R.fixProblems({ code: bad, type, text: DOC, problems: safe }, G);
      assert(f.previewCode && f.validation.ok && f.fixed.length === safe.length && f.effectiveMode === 'texto');
      // críticos: sem operação → o Gemini propõe a correção (validada)
      editReply = (ctx) => {
        const ap = node(ctx, /Aprovar/), x = node(ctx, /Enviar relat|Enviar relatório/);
        return { intent: 'editar', changeKind: 'logica', message: 'Incluí o pagamento.', operations: [{ op: 'add_node', label: 'Realizar pagamento', shape: 'process', after: (x || ap).id, inDocument: true }], warnings: [], requiresConfirmation: true };
      };
      const crit = r.problems.filter((p) => p.severity === 'critico');
      const n0 = calls.length;
      const fc = await R.fixProblems({ code: bad, type, text: DOC, problems: crit }, G);
      assert(calls.length > n0 && /Corrija somente estes problemas/.test(calls[calls.length - 1].ped), 'pede ao Gemini');
      assert(fc.previewCode && fc.validation.ok && fc.fixed.length === crit.length && fc.requiresConfirmation, 'lógica: sempre com confirmação');
      // lote misto: as correções prontas NÃO se perdem quando o resto vai ao Gemini
      const mixed = [...safe, ...crit];
      const fm = await R.fixProblems({ code: bad, type, text: DOC, problems: mixed }, G);
      assert(fm.previewCode && fm.validation.ok && fm.fixed.length === mixed.length, 'lote misto: ' + fm.message);
      assert(fm.previewCode.includes('Informar valor e data') && /Realizar pagamento/.test(fm.previewCode), 'prontas + Gemini na mesma prévia');
      assert(fm.diff.added.some((x) => /Realizar pagamento/.test(x.label)) && fm.diff.changed.some((x) => /Informar valor e data/.test(x.label)), 'diferenças contra o original');
    });

    await test(`${tag} correção inválida não pode ser aplicada`, async () => {
      reviewReply = (ctx) => {
        const n = node(ctx, /Informar valor/);
        const ins = ctx.fluxograma.edges.filter((e) => e.to === n.id);
        return { summary: 's', scores: { fidelidade: 80, logica: 80, decisoes: 80, visual: 80, textos: 80, regrasTipo: 80 }, problems: [{ severity: 'melhoria', category: 'visual', element: n.id, title: 'Conexão desnecessária', description: 'd', reason: 'r', suggestion: 's', operations: ins.map((e) => ({ op: 'remove_edge', from: e.from, to: e.to })) }] };
      };
      const r = await an(good);
      const p = r.problems.find((x) => x.title === 'Conexão desnecessária');
      assert(!p.fixValid && !p.safe && p.fixError, 'ensaio reprovado');
      editReply = (ctx) => { const n = node(ctx, /Informar valor/); return { intent: 'editar', message: 'm', operations: ctx.fluxograma.edges.filter((e) => e.to === n.id).map((e) => ({ op: 'remove_edge', from: e.from, to: e.to })), warnings: [], requiresConfirmation: true }; };
      const f = await R.fixProblems({ code: good, type, text: DOC, problems: [p] }, G);
      assert(!f.previewCode || (f.validation && !f.validation.ok), 'prévia bloqueada');
    });

    await test(`${tag} aplicação + reanálise + comparação de notas`, async () => {
      reviewReply = () => ({ summary: 's', scores: { fidelidade: 70, logica: 90, decisoes: 90, visual: 90, textos: 80, regrasTipo: 90 }, problems: [] });
      const r1 = await an(bad);
      const long = r1.problems.find((p) => p.title === 'Texto longo demais');
      const f = await R.fixProblems({ code: bad, type, text: DOC, problems: [long] }, G);
      const applied = f.previewCode;   // "Aplicar"
      const r2 = await an(applied, { previous: r1, changes: f.diff.changed.length });
      const c = r2.comparison;
      assert(c && c.before === r1.scores.geral && c.after === r2.scores.geral && c.after >= c.before, `nota ${c && c.before} → ${c && c.after}`);
      assert(c.resolved.some((x) => x.startsWith('Texto longo demais')), 'resolvido');
      assert(c.remaining.some((x) => x.startsWith('Falta um passo do PDF')), 'restante');
      assert(Array.isArray(c.newProblems) && c.changes === 1);
      assert(calls[calls.length - 1].ctx.analiseAnterior.notaGeral === r1.scores.geral, 'o Gemini recebe a análise anterior');
    });

    await test(`${tag} pedido livre pelo chat usa a última análise`, async () => {
      reviewReply = () => ({ summary: 's', scores: { fidelidade: 70, logica: 90, decisoes: 90, visual: 90, textos: 80, regrasTipo: 90 }, problems: [] });
      const r = await an(bad);
      editReply = (ctx) => { assert(ctx.ultimaAnalise && ctx.ultimaAnalise.problemas.length, 'contexto da análise'); const x = node(ctx, /Enviar relat/); return { intent: 'editar', changeKind: 'logica', message: 'Retirei a atividade.', operations: [{ op: 'remove_node', id: x.id }], warnings: [], requiresConfirmation: true }; };
      const e = await A.geminiEdit({ code: bad, type, text: DOC, request: 'Retire esta atividade.', report: r }, G);
      assert(e.previewCode && e.validation.ok && typeOf(e.previewCode) === type);
    });

    await test(`${tag} refazer completamente: recomendado com muitos críticos; só com pedido`, async () => {
      reviewReply = (ctx) => ({ summary: 's', scores: { fidelidade: 20, logica: 30, decisoes: 30, visual: 50, textos: 60, regrasTipo: 30 }, problems: ctx.fluxograma.nodes.filter((n) => n.type === 'process').slice(0, 5).map((n) => ({ severity: 'critico', category: 'logica', element: n.id, title: 'Ordem incorreta', description: 'd', reason: 'r', suggestion: 's' })), recommendRedo: true, redoReason: 'A ordem do processo está toda errada.' });
      const r = await an(good);
      assert(r.recommendRedo && r.redoReason && r.classification === 'Problemas críticos');
      editReply = () => ({ intent: 'refazer_fluxograma', message: 'Vou refazer.', operations: [], warnings: [], requiresConfirmation: true });
      const e = await A.geminiEdit({ code: good, type, text: DOC, request: 'Refaça o fluxograma.' }, G);
      assert(e.action === 'regenerate' && e.requiresConfirmation);
    });

    await test(`${tag} falha de conexão e sobrecarga: mensagem curta + detalhes`, async () => {
      failMode = 'unavailable';
      const r = await an(good);
      failMode = '';
      assert(r.error === 'overloaded' && r.short === 'O Gemini está sobrecarregado no momento.' && /503/.test(r.detail));
      const keep = process.env.GEMINI_BASE_URL; process.env.GEMINI_BASE_URL = 'http://127.0.0.1:9/v1beta';
      const r2 = await an(good); process.env.GEMINI_BASE_URL = keep;
      assert(r2.error === 'unavailable' && r2.short === 'Não foi possível conectar ao Gemini.');
    });

    await test(`${tag} resposta inválida: nova tentativa e erro claro`, async () => {
      failMode = 'garbage';
      const n0 = calls.length;
      const r = await an(good);
      failMode = '';
      assert.strictEqual(calls.length - n0, 2, 'tentou de novo');
      assert(r.error === 'schema' && r.short && r.detail && !r.scores);
    });

    await test(`${tag} preservação do original: análise e correção não alteram o código recebido`, async () => {
      const copy = String(good);
      reviewReply = () => ({ summary: 's', scores: { fidelidade: 80, logica: 80, decisoes: 80, visual: 80, textos: 80, regrasTipo: 80 }, problems: [] });
      await an(good);
      await R.fixProblems({ code: good, type, text: DOC, problems: [{ id: 'p1', title: 't', severity: 'melhoria', operations: [{ op: 'layout' }] }] }, G);
      assert.strictEqual(good, copy);
    });
  }

  mock.close();
  console.log(`\n${passed} passaram, ${failed} falharam`);
  process.exit(failed ? 1 : 0);
})();
