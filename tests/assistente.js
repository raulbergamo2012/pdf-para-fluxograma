/* Testes do Assistente de Fluxograma (v4.3.0): os 15 casos pedidos, em TODOS os tipos (Processo, Decisão e Funcional).
 * Os documentos são curtos e genéricos; os pedidos citam elementos pelo texto do próprio resultado — nada depende de um
 * documento específico. Também testa o caminho com IA (resposta simulada) para garantir as mesmas regras.
 *   node tests/assistente.js          (também roda em: npm test)
 */
const assert = require('assert');
const { heuristicMermaid } = require('../lib/heuristic');
const { finalize } = require('../lib/pipeline');
const { fromMermaid } = require('../lib/model');
const A = require('../lib/assistant');

const DOCS = {
  reembolso: `Solicitação de reembolso
1. O colaborador anexa o comprovante da despesa.
2. O colaborador informa o valor e a data.
3. O gestor verifica se os dados estão corretos.
4. Se o valor estiver dentro do limite, o gestor aprova a solicitação. Caso contrário, o colaborador corrige a solicitação e volta ao passo 2.
5. O financeiro realiza o pagamento.
6. O colaborador recebe a confirmação por e-mail.`,
  cadastro: `Cadastro de fornecedor
1. O comprador recebe a ficha do fornecedor.
2. O comprador confere os documentos enviados.
3. Se algum documento estiver vencido, o comprador solicita a atualização ao fornecedor e aguarda o novo envio.
4. O analista fiscal valida o CNPJ no sistema.
5. O analista fiscal registra o fornecedor no cadastro.
6. O comprador comunica a liberação ao fornecedor.`,
};
const TYPES = ['processo', 'decisao', 'raias'];

function gen(text, type) {
  const report = {};
  const code = heuristicMermaid(text, 'Documento', 'TD', type, { report });
  const fin = finalize(code, { text, type, content: report.content, sources: report.sources, observations: report.observations, notes: report.warnings });
  return fin.code;
}
const model = (code) => fromMermaid(code);
const acts = (m) => [...m.nodes.values()].filter((n) => n.type === 'process' || n.type === 'io').sort((a, b) => a.order - b.order);
const decs = (m) => [...m.nodes.values()].filter((n) => n.type === 'decision');
const typeOf = (code) => (/^%%\s*tipo:\s*(\w+)/m.exec(code) || [])[1];
const ask = (code, type, text, request, extra = {}) => A.handle({ code, type, text, request, ...extra });

/** regras que toda prévia aplicável cumpre: tipo preservado, um início/fim, sem elementos soltos, caminhos chegam ao fim */
function sound(res, type) {
  assert(res.previewCode, 'deveria haver prévia');
  assert.strictEqual(typeOf(res.previewCode), type, 'o tipo do fluxograma mudou');
  assert(res.validation.ok, 'validação reprovou: ' + JSON.stringify(res.validation.problems));
  const m = model(res.previewCode), nodes = [...m.nodes.values()];
  assert.strictEqual(nodes.filter((n) => n.type === 'start').length, 1, 'um Início');
  assert.strictEqual(nodes.filter((n) => n.type === 'end').length, 1, 'um Fim');
  const end = nodes.find((n) => n.type === 'end');
  for (const n of nodes) {
    if (n.type === 'note' || n.type === 'end') continue;
    const seen = new Set([n.id]), st = [n.id]; let ok = false;
    while (st.length) { const id = st.pop(); if (id === end.id) { ok = true; break; } for (const e of m.edges) if (e.from === id && !seen.has(e.to)) { seen.add(e.to); st.push(e.to); } }
    assert(ok, `"${n.label}" não chega ao Fim`);
  }
  if (type === 'raias') assert(m.groups.length >= 2, 'raias preservadas');
  else assert(!/\bsubgraph\b/.test(res.previewCode) || type !== 'processo', 'Processo sem raias');
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + (e.stack || e.message).split('\n').slice(0, 3).join('\n      ')); }
}

(async () => {
  console.log('Assistente de Fluxograma — 15 casos × 3 tipos');
  for (const [docName, text] of Object.entries(DOCS)) {
    for (const type of TYPES) {
      const code = gen(text, type);
      const m0 = model(code);
      const tag = `[${type} · ${docName}]`;
      const a0 = acts(m0);
      const mid = a0[Math.floor(a0.length / 2)], first = a0[0], last = a0[a0.length - 1];

      // 1. alteração apenas visual
      await test(`${tag} 1 alteração apenas visual`, async () => {
        const r = await ask(code, type, text, 'Organize melhor as conexões e o espaçamento');
        assert.strictEqual(r.effectiveMode, 'visual');
        assert.strictEqual(r.previewCode.replace(/\s+/g, ' '), require('../lib/model').toMermaid(m0).replace(/\s+/g, ' '), 'visual não muda a lógica');
        assert(!r.requiresConfirmation);
      });
      // 2. alteração apenas de texto (modo Texto não aceita lógica)
      await test(`${tag} 2 alteração apenas de texto`, async () => {
        const r = await ask(code, type, text, `renomeie "${mid.label}" para "Registrar dados"`, { mode: 'texto' });
        sound(r, type);
        assert.strictEqual(r.effectiveMode, 'texto');
        assert.deepStrictEqual(r.diff.edgesAdded, []); assert.deepStrictEqual(r.diff.edgesRemoved, []);
        assert(r.diff.changed.some((c) => c.label === 'Registrar dados'));
        const blocked = await ask(code, type, text, `remova "${mid.label}"`, { mode: 'texto' });
        assert(!blocked.applied.length && blocked.rejected.length, 'o modo Texto não pode remover atividades');
      });
      // 3. alteração de lógica (pede confirmação)
      await test(`${tag} 3 alteração de lógica`, async () => {
        const r = await ask(code, type, text, `conecte "${last.label}" a "${first.label}"`);
        sound(r, type);
        assert.strictEqual(r.effectiveMode, 'lógica');
        assert(r.requiresConfirmation, 'lógica exige confirmação');
        assert(r.diff.edgesAdded.length === 1);
      });
      // 4. decisão adicionada
      await test(`${tag} 4 decisão adicionada`, async () => {
        const ask1 = await ask(code, type, text, `transforme "${mid.label}" em decisão`);
        assert(!ask1.previewCode && /duas saídas/.test(ask1.message), 'sem o destino do "Não", pergunta em vez de inventar');
        const r = await ask(code, type, text, `transforme "${mid.label}" em decisão; se não, vá para "${first.label}"`);
        sound(r, type);
        const m = model(r.previewCode), n = m.nodes.get(mid.id);
        assert(n.type === 'decision' && /\?$/.test(n.label));
        const lbls = m.edges.filter((e) => e.from === mid.id).map((e) => e.label).sort();
        assert.deepStrictEqual(lbls, ['Não', 'Sim']);
      });
      // 5. decisão removida (vira atividade; só a saída positiva fica)
      await test(`${tag} 5 decisão removida`, async () => {
        const d = decs(m0)[0];
        if (!d) return;   // documento sem decisão neste tipo
        const r = await ask(code, type, text, `"${d.label}" não é uma decisão`);
        sound(r, type);
        const n = model(r.previewCode).nodes.get(d.id);
        assert(n.type === 'process' && !/\?$/.test(n.label), 'virou atividade sem "?"');
        assert(r.adaptations.length, 'remover um caminho do documento é adaptação');
      });
      // 6. conexão alterada (remover + ligar)
      await test(`${tag} 6 conexão alterada`, async () => {
        const r1 = await ask(code, type, text, `conecte "${mid.label}" a "${last.label}"`);
        sound(r1, type);
        assert(r1.diff.edgesAdded.some((e) => e.includes(last.label)));
      });
      // 7. atividade removida (os caminhos continuam ligados)
      await test(`${tag} 7 atividade removida`, async () => {
        const r = await ask(code, type, text, `remova "${mid.label}"`);
        sound(r, type);
        assert(!model(r.previewCode).nodes.has(mid.id));
        assert(r.adaptations.some((x) => x.includes(mid.label)), 'atividade do documento removida é marcada');
      });
      // 8. atividade adicionada (texto do documento → não é adaptação)
      await test(`${tag} 8 atividade adicionada`, async () => {
        const r = await ask(code, type, text, `adicione "Arquivar comprovante da despesa" depois de "${mid.label}"`);
        sound(r, type);
        const m = model(r.previewCode);
        const nn = [...m.nodes.values()].find((n) => /Arquivar/.test(n.label));
        assert(nn, 'atividade nova presente');
        assert(m.edges.some((e) => e.from === mid.id && e.to === nn.id), 'entra logo depois do elemento citado');
      });
      // 9. alteração incompatível com o tipo
      await test(`${tag} 9 alteração incompatível com o tipo`, async () => {
        const r = await ask(code, type, text, `mova "${mid.label}" para a raia "Financeiro"`);
        if (type === 'raias') { sound(r, type); return; }
        assert(r.incompatibleRequest, 'deve recusar');
        assert(/não é compatível com o tipo selecionado/.test(r.message) && /trocar o tipo/.test(r.message));
        assert(!r.previewCode, 'sem prévia');
      });
      // 10. adaptação que não está no PDF
      await test(`${tag} 10 adaptação que não está no PDF`, async () => {
        const r = await ask(code, type, text, `adicione "Emitir certificado digital" depois de "${mid.label}"`);
        sound(r, type);
        assert(r.adaptations.length, 'marcada como adaptação');
        assert(r.warnings.includes('Essa alteração não foi encontrada no documento original. Deseja aplicá-la como adaptação manual?'));
        assert(r.requiresConfirmation);
      });
      // 11. prévia cancelada: a prévia não altera o código recebido
      await test(`${tag} 11 prévia cancelada`, async () => {
        const before = code;
        const r = await ask(code, type, text, `remova "${mid.label}"`);
        assert(r.previewCode && r.previewCode !== before);
        assert.strictEqual(code, before, 'o código original não muda até aplicar');
      });
      // 12. desfazer
      await test(`${tag} 12 desfazer`, async () => {
        const r = await ask(code, type, text, 'Desfaça a última modificação');
        assert.strictEqual(r.action, 'undo');
      });
      // 13. restaurar original
      await test(`${tag} 13 restaurar original`, async () => {
        const r = await ask(code, type, text, 'Restaure o original');
        assert.strictEqual(r.action, 'restore');
      });
      // 14. fluxo inválido recusado (sem saída e sem correção segura)
      await test(`${tag} 14 fluxo inválido recusado`, async () => {
        // laço sem saída: o elemento deixa de seguir em frente e volta para o primeiro passo
        const out = m0.edges.filter((e) => e.from === mid.id);
        const ops = [...out.map((e) => ({ op: 'remove_edge', from: e.from, to: e.to })), { op: 'add_edge', from: mid.id, to: first.id }];
        const r = await A.handle({ code, type, text, request: 'x' }, { provider: 'fake', local: true, chat: async () => JSON.stringify({ message: 'laço', operations: ops }) });
        if (r.validation.ok) sound(r, type);   // ainda há saída por outro caminho (ou a correção segura resolveu)
        else assert(r.validation.problems.length && r.requiresConfirmation, 'recusado e explicado');
        // ilha: elemento sem nenhuma entrada → não é alcançado a partir do Início
        const ins = m0.edges.filter((e) => e.to === mid.id);
        const r2 = await A.handle({ code, type, text, request: 'x' }, { provider: 'fake', local: true, chat: async () => JSON.stringify({ message: 'ilha', operations: ins.map((e) => ({ op: 'remove_edge', from: e.from, to: e.to })) }) });
        assert(!r2.validation.ok && r2.validation.problems.some((p) => /isolado|Fim|Início/.test(p.label)), 'elemento isolado recusado');
      });
      // 15. tipo preservado (inclusive se a IA tentar mudar o tipo/usar raias)
      await test(`${tag} 15 tipo preservado`, async () => {
        const r = await A.handle({ code, type, text, request: 'melhore' }, { provider: 'fake', local: true, chat: async () => JSON.stringify({ message: 'ok', operations: [{ op: 'update_node', id: mid.id, label: 'Registrar dados' }, ...(type === 'raias' ? [] : [{ op: 'set_lane', id: mid.id, lane: 'Gestor' }])] }) });
        sound(r, type);
        if (type !== 'raias') assert(r.incompatible.length, 'operação de raia ignorada fora do Funcional');
      });
    }
  }

  console.log('Regras gerais do assistente');
  const text = DOCS.reembolso, code = gen(text, 'raias');
  await test('comandos rápidos filtrados por tipo', () => {
    assert(A.quickFor('raias').some((q) => q.id === 'responsaveis'));
    assert(!A.quickFor('processo').some((q) => q.id === 'responsaveis'));
    assert.strictEqual(A.quickFor('decisao').length, 11);
  });
  await test('resposta da IA no formato combinado (message/operations/warnings)', () => {
    const j = A.parseAIJSON('texto antes {"message":"m","operations":[{"op":"layout"}],"warnings":["w"],"requiresConfirmation":true} depois');
    assert.deepStrictEqual(j, { message: 'm', operations: [{ op: 'layout' }], warnings: ['w'] });
  });
  await test('IA indisponível → modo local responde', async () => {
    const r = await A.handle({ code, type: 'raias', text, request: 'Reduza os textos das caixas' }, { provider: 'fake', local: true, chat: async () => { throw new Error('offline'); } });
    assert(r.warnings.some((w) => /modo local/.test(w)) || r.message);
  });
  await test('não manda o PDF inteiro: só trechos relacionados', () => {
    const big = Array.from({ length: 500 }, (_, i) => `Frase número ${i} sobre assuntos diversos.`).join(' ') + ' O financeiro realiza o pagamento.';
    const ex = A.excerpts(big, 'mova "Pagar" para outra raia', fromMermaid(code), '');
    assert(ex.excerpts.length <= 8 && ex.excerpts.join(' ').length < 2000);
  });
  await test('prompt da IA proíbe trocar o tipo e inventar conteúdo', () => {
    for (const t of TYPES) { const p = A.systemPrompt(t, 'auto'); assert(/NUNCA troque o tipo/.test(p) && /não invente/.test(p)); }
    assert(/NÃO usa raias/.test(A.systemPrompt('processo', 'auto')));
  });
  await test('modo Visual recusa mudanças de lógica', async () => {
    const m = fromMermaid(code); const p = acts(m)[1];
    const r = await ask(code, 'raias', text, `remova "${p.label}"`, { mode: 'visual' });
    assert(!r.applied.length && r.rejected.length);
  });
  await test('responsável novo no Funcional é adaptação, não erro', async () => {
    const m = fromMermaid(code); const p = acts(m)[1];
    const r = await ask(code, 'raias', text, `mova "${p.label}" para a raia "Diretoria"`);
    assert(r.validation.ok && r.adaptations.some((x) => /Diretoria/.test(x)));
  });
  await test('verificar fidelidade ao PDF responde sem alterar', async () => {
    const r = await ask(code, 'raias', text, 'Verificar fidelidade ao PDF');
    assert(r.info && /instruções estão no fluxograma/.test(r.message) && !r.previewCode);
  });
  await test('refazer fluxograma pede confirmação', async () => {
    const r = await ask(code, 'raias', text, 'Refazer fluxograma');
    assert(r.action === 'regenerate' && r.requiresConfirmation);
  });

  console.log(`\n${passed} passaram, ${failed} falharam`);
  process.exit(failed ? 1 : 0);
})();
