/* Editor manual: salvar sem mudar nada deve gerar o MESMO fluxograma (etapas, ligações, raias, fases e marcações),
 * em todos os tipos — senão a nova análise do Gemini enxergaria um fluxograma diferente do desenhado.
 *   node tests/editor_roundtrip.mjs          (também roda em: npm test)
 */
import assert from 'assert';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
// medidas de texto aproximadas (no navegador vêm do canvas)
globalThis.document = { createElement: () => ({ getContext: () => ({ font: '', measureText: (t) => ({ width: String(t).length * 7.2 }) }) }) };
const { autoLayout } = await import('../public/swimlane.mjs');
const { visualToMermaid, keepMeta } = await import('../public/visual-model.mjs');
const { heuristicMermaid } = require('../lib/heuristic');
const { finalize } = require('../lib/pipeline');
const { fromMermaid } = require('../lib/model');
const R = require('../lib/review');

const DOCS = {
  reembolso: 'Solicitação de reembolso\nEtapa 1: Envio\n1. O colaborador anexa o comprovante da despesa.\n2. O colaborador informa o valor e a data.\nEtapa 2: Análise\n3. O gestor verifica se os dados estão corretos.\n4. Se o valor estiver dentro do limite, o gestor aprova a solicitação. Caso contrário, o colaborador corrige a solicitação e volta ao passo 2.\nEtapa 3: Pagamento\n5. O financeiro realiza o pagamento.\n6. O colaborador recebe a confirmação por e-mail.\nO reembolso foi concluído.',
  cadastro: 'Cadastro\n1. Abra o site.\n2. Escolha um e-mail.\n3. Digite seu nome.\n4. Crie uma senha.\n5. Se a senha for fraca, escolha outra.\n6. Sua conta foi criada.',
};
const shape = (code, type) => {
  const m = fromMermaid(code);
  const lane = (n) => m.groups.find((g) => g.id === n.group && !g.parent)?.title || '';
  return {
    // raias contam só no Funcional; nos outros tipos os agrupamentos são só de desenho
    nodes: [...m.nodes.values()].map((n) => `${n.id}|${n.label}|${n.type}|${type === 'raias' ? lane(n) : ''}|${[...(n.classes || [])].filter((c) => !['inicioFim', 'decisao'].includes(c)).sort().join(',')}`).sort(),
    edges: m.edges.map((e) => `${e.from}>${e.to}|${e.label || ''}`).sort(),
    lanes: type === 'raias' ? m.groups.filter((g) => !g.parent).map((g) => g.title).sort() : [],
    header: (m.header || []).filter((h) => /^%%\s*(etapa|tipo)/i.test(h)).map((h) => h.replace(/\s+/g, ' ').trim()),
  };
};
let passed = 0, failed = 0;
for (const [doc, text] of Object.entries(DOCS)) for (const type of ['processo', 'decisao', 'raias']) {
  const name = `[${type} · ${doc}] salvar no Editor manual sem mudanças preserva o fluxograma`;
  try {
    const report = {};
    const code = finalize(heuristicMermaid(text, 'Doc', 'TD', type, { report }), { text, type, content: report.content, sources: report.sources }).code;
    const vm = autoLayout(code, { type, title: 'Doc', direction: 'TD' });
    let saved = keepMeta(code, visualToMermaid(vm, 'TD'), vm);
    if (type === 'raias' && !/^%%\s*tipo:/m.test(saved)) saved = '%% tipo: raias\n' + saved;
    const a = shape(code, type), b = shape(saved, type);
    assert.deepStrictEqual(b.nodes, a.nodes, 'etapas');
    assert.deepStrictEqual(b.edges, a.edges, 'ligações');
    assert.deepStrictEqual(b.lanes, a.lanes, 'raias');
    assert.deepStrictEqual(b.header, a.header, 'tipo e fases');
    const f = (c) => R.localFindings(fromMermaid(c), { type, text }).map((p) => p.title).sort();
    assert.deepStrictEqual(f(saved), f(code), 'a análise automática vê o mesmo fluxograma');
    passed++; console.log('  ✓ ' + name);
  } catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + e.message.split('\n').slice(0, 12).join('\n      ')); }
}
{
  const name = '[raias] mudança feita no Editor manual chega ao código que o Gemini analisa';
  try {
    const text = DOCS.reembolso, type = 'raias', report = {};
    const code = finalize(heuristicMermaid(text, 'Doc', 'TD', type, { report }), { text, type, content: report.content }).code;
    const vm = autoLayout(code, { type, title: 'Doc', direction: 'TD' });
    const n = vm.nodes.find((x) => x.text === 'Informar valor');
    n.text = 'Informar valor e data';
    const saved = keepMeta(code, visualToMermaid(vm, 'TD'), vm);
    const m = fromMermaid(saved);
    assert(m.nodes.get(n.id).label === 'Informar valor e data', 'texto novo no código salvo');
    assert(m.groups.filter((g) => !g.parent).length >= 2 && /%% etapa:/.test(saved), 'raias e fases continuam');
    passed++; console.log('  ✓ ' + name);
  } catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + e.message); }
}
console.log(`\n${passed} passaram, ${failed} falharam`);
process.exit(failed ? 1 : 0);
