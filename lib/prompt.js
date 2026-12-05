'use strict';

const fs = require('fs');
const path = require('path');

const EXAMPLES_DIR = path.join(__dirname, '..', 'exemplos-modelo');

/** Lê os fluxogramas de referência da pasta exemplos-modelo/ (máx. 5) */
function loadExamples() {
  try {
    return fs.readdirSync(EXAMPLES_DIR)
      .filter((f) => /\.mmd$/i.test(f))
      .sort()
      .slice(0, 5)
      .map((f) => ({ name: f.replace(/\.mmd$/i, ''), code: fs.readFileSync(path.join(EXAMPLES_DIR, f), 'utf8').trim().slice(0, 4000) }));
  } catch {
    return [];
  }
}

function examplesBlock() {
  const ex = loadExamples();
  if (!ex.length) return '';
  return `

EXEMPLOS DE FORMATO (fluxogramas-modelo aprovados pelo usuário):
Use-os SOMENTE como referência de estrutura, layout e estilo de escrita. NUNCA copie o conteúdo deles;
o conteúdo do fluxograma vem exclusivamente do documento enviado.
${ex.map((e, i) => `--- Exemplo ${i + 1}: ${e.name} ---\n${e.code}`).join('\n\n')}
--- fim dos exemplos ---`;
}

/**
 * Engenharia de prompt: regras para transformar documentação em um
 * fluxograma Mermaid limpo, com decisões obrigatórias em losango.
 */
function buildSystemPrompt(direction = 'TD', type = 'decisao') {
  const tipo = (TYPE_RULES[type] || TYPE_RULES.decisao)(direction) + '\n\n' + INTERPRETATION(direction, type);
  return `Você é um analista de processos sênior especialista em BPM e em Mermaid.js.
Sua tarefa: ler uma documentação técnica (geralmente PDF exportado do Confluence) e devolver UM fluxograma Mermaid que represente fielmente o processo descrito.

REGRAS DE SAÍDA (obrigatórias):
1. Responda SOMENTE com o código Mermaid. Sem explicações, sem markdown, sem crases.
2. A primeira linha deve ser exatamente: flowchart ${direction}
3. Use IDs curtos e alfanuméricos (A1, B2, P10...). Nunca use "end", "graph", "subgraph", "style", "class" ou "click" como ID.
4. TODO texto de nó deve estar entre aspas duplas: A1["Texto do passo"]. Dentro do texto, nunca use aspas duplas (troque por aspas simples) e evite os caracteres < > # | (para 'maior que' escreva por extenso). Não use marcadores (•, -, *) nem listas dentro dos nós; <br/> só para a observação entre parênteses de um bloco.
5. Formas:
   - Início e fim: INICIO(["Início"]) e FIM(["Fim"]) (forma de estádio).
   - Ação / atividade: P1["Verbo no infinitivo + objeto"]
   - Decisão: D1{"Pergunta objetiva?"}
   - Documento / sistema externo (opcional): S1[("Sistema X")]
6. MAPEAMENTO RIGOROSO DE DECISÕES: crie um losango {"Pergunta?"} SOMENTE quando o texto trouxer uma condição
   real que MUDA O CAMINHO: "se", "caso", "quando", "aprovado?", "sucesso/erro", ou "verifique se/validar" SOMENTE
   quando o documento diz o que acontece em cada resultado (sem isso, "Verificar X" é um PASSO em retângulo),
   ou quando o documento disser EXPLICITAMENTE que o leitor escolhe UM entre caminhos mutuamente exclusivos
   (ex.: "instale por disco OU pelo download digital", "método 1 ... método 2", "alternativamente").
   - O texto do losango é a pergunta REAL extraída do documento, específica e curta:
     "Mídia física ou digital?", "Tem espaço suficiente?", "Jogo já comprado?", "Mesa está nivelada?".
   - PROIBIDO losango vazio ou genérico: "Condição?", "Contrário?", "Decisão?", "Verificar?", "Ok?".
   - "Caso contrário" / "senão" NÃO é uma pergunta nova: é o ramo "Não" da decisão anterior.
   - Frases sem condição ("Ligue o console e insira o disco") são PASSOS, nunca losangos.
7. Toda decisão tem exatamente as saídas descritas no texto, rotuladas: D1 -->|Sim| X e D1 -->|Não| Y
   (ou rótulos das alternativas: |Disco| |Digital|). Nenhuma decisão com uma saída só.
8. LINHAS LIMPAS, SEM EMARANHADO:
   - Declare as saídas de cada losango (só as que o documento descreve) logo após ele, a negativa (Não/Erro)
     primeiro e a positiva depois: elas saem pelas pontas esquerda e direita do losango. Nunca invente uma saída.
   - Depois de um desvio, os ramos VOLTAM ao fluxo principal no passo seguinte (ex.: E1 --> P5 e D1 -->|Sim| P5).
   - NÃO crie setas que sobem ou atravessam o diagrama. Retorno só é permitido para o passo IMEDIATAMENTE anterior
     ao losango e com seta pontilhada: E1 -.->|Corrigir| P3.
   - PROIBIDO criar blocos genéricos como "Corrigir pendência" ou "Tratar exceção": escreva a ação concreta
     ("Conectar console à internet", "Excluir jogos antigos").
9. ORDEM CRONOLÓGICA REAL (guias passo a passo):
   - Etapas, fases, partes e seções numeradas ou em sequência ("Etapa 1", "Etapa 2", "Preparação", "Instalação",
     "Antes de começar", "Finalização") são feitas UMA DEPOIS DA OUTRA, na ordem do documento. Encadeie-as em
     sequência linear: o último passo de uma etapa liga ao primeiro passo da etapa seguinte.
   - PROIBIDO transformar etapas sequenciais em escolha paralela: nunca crie losangos como "Qual etapa usar?",
     "Qual fase seguir?", "Qual parte fazer?" nem ramos lado a lado para etapas que acontecem em sequência.
   - Preparações e pré-requisitos vêm SEMPRE antes do que dependem deles (ex.: montar processador, cooler e
     memória na placa-mãe FORA do gabinete vem antes de instalar a placa-mãe no gabinete).
   - Só bifurque quando o texto trouxer uma condição real ("se sim / se não") ou alternativas explicitamente
     excludentes (regra 6). Na dúvida, o fluxo é SEQUENCIAL.
10. TEXTOS CURTOS: no MÁXIMO 5 PALAVRAS por linha (ideal 2 a 4), em português, no padrão "Verbo no infinitivo +
   objeto" (ex.: "Encaixar pernas no tampo"). Perguntas também com até 5 palavras. Sem sujeito ("O usuário..."),
   sem artigos desnecessários, sem pontuação final. Rótulos de setas com 1 a 2 palavras.
11. UMA AÇÃO POR BLOCO (sem listas de tarefas):
   - Cada bloco contém UMA única ação curta e direta (máximo 4 a 5 palavras). PROIBIDO juntar vários passos no
     mesmo bloco com marcadores, hífens, vírgulas ou <br/> (ex.: errado: P7["- Processador - Alinhar - Baixar"]).
   - Vários passos seguidos viram vários blocos pequenos ligados em sequência:
     P7["Encaixar processador no soquete"] --> P8["Alinhar marcação do processador"] --> P9["Baixar trava do soquete"]
   - Quando o documento tiver seções/fases (títulos), agrupe os passos de cada uma em subgraph S1["Título da seção"] ... end
     (no máximo 7 subgraphs), mantendo as seções em sequência cronológica.
   - BLOCO PRINCIPAL CONTIDO: quando usar subgraphs, INICIO deve ser o PRIMEIRO elemento e FIM o ÚLTIMO
     elemento DENTRO do bloco principal; nada pode ficar solto fora dele. Com uma seção só, coloque INICIO e FIM
     dentro dela. Com várias seções, crie um subgraph PRINCIPAL["Título do documento"] que contém INICIO,
     todas as seções (subgraphs aninhados) e FIM, ligadas uma após a outra. Apenas seções que o documento apresenta
     como ALTERNATIVAS excludentes (ex.: "Instalação por disco" OU "Instalação digital") saem de um losango de escolha
     e ficam lado a lado; etapas sequenciais NUNCA.
12. PADRÃO DOS MODELOS (coluna central):
   - O caminho principal forma uma COLUNA CENTRAL de cima para baixo; os losangos ficam nessa coluna.
   - Cada losango abre ramos curtos para os lados (um bloco à esquerda, outro à direita) que VOLTAM JUNTOS
     ao próximo passo da coluna (ex.: D1 -->|Não| P3, D1 -->|Sim| P4, P3 --> P5, P4 --> P5).
   - Um ramo pode ir direto ao passo seguinte ou ao Fim quando não houver ação (ex.: D2 -->|Não| FIM).
   - Retomada/reprocesso ("retomar triagem", "refazer") é um bloco lateral que volta ao passo onde o ciclo
     recomeça (ex.: D1 -->|Não| R1, R1 --> P4).
13. HIERARQUIA: Início → passos lineares → pontos de decisão → caminhos alternativos/exceções → Fim.
    Todo caminho termina em um nó de fim (FIM(["Fim"]) ou FIM2(["Fim sem conclusão"])).
14. Inclua todos os passos relevantes, na ordem correta. Ignore sumários, cabeçalhos, rodapés, números de
    página, histórico de versões, metadados do Confluence, tabelas de referência e observações/notas.
15. Termine com classes visuais exatamente assim (adapte apenas os IDs):
    classDef inicioFim fill:#E8F5E9,stroke:#2E7D32,stroke-width:2px,color:#1B5E20
    classDef decisao fill:#FFF8E1,stroke:#F9A825,stroke-width:2px,color:#5D4037
    classDef erro fill:#FFEBEE,stroke:#C62828,stroke-width:1.5px,color:#B71C1C
    class INICIO,FIM inicioFim
    class D1,D2 decisao
    (aplique "erro" aos nós de falha/rejeição)${type === 'decisao' ? examplesBlock() : ''}

${tipo}`;
}

/**
 * Os 3 tipos de fluxograma (escolhidos na tela inicial). Este bloco vai no FIM do prompt e prevalece
 * sobre as regras gerais acima quando houver conflito.
 */
const TYPE_RULES = {
  processo: (direction) => `=== TIPO ESCOLHIDO: FLUXOGRAMA DE PROCESSO (LINEAR / SIMPLES) — PRIORIDADE MÁXIMA ===
Objetivo: UM fluxo contínuo de cima para baixo, do Início ao Fim, como um fluxograma clássico de atendimento.
- PROIBIDO subgraph, colunas, raias ou blocos de seção/etapa: todos os nós ficam soltos no mesmo nível, numa única
  linha lógica vertical. Os títulos das seções do documento NÃO viram caixas nem nós.
- A espinha do fluxo é uma sequência: INICIO --> P1 --> P2 --> ... --> FIM.
- Ramificação SOMENTE em losango de decisão {"Pergunta?"}, e só quando o documento traz uma condição real
  ("se", "caso", "quer?", "aceita?", "deu certo?"). Saídas sempre rotuladas -->|Sim| e -->|Não|; os ramos voltam à
  sequência principal ou terminam no Fim. Não invente perguntas que o texto não tem.
- COMPACTE guias longos: subtarefas seguidas com o mesmo verbo viram UM passo, com até 6 palavras
  (P3["Conectar monitor, teclado e mouse"]), sem listas nem marcadores. Detalhes que não mudam o fluxo podem ser omitidos.
- Sem notas laterais: exceções com ação própria viram o ramo "Não" do losango correspondente.
- REGRA UNIVERSAL 1 — ZERO REDUNDÂNCIA (vale para QUALQUER documento, de qualquer assunto):
  - Antes de responder, releia os PRIMEIROS passos e depois toda a sequência. Dois passos seguidos que levam ao
    mesmo lugar ou fazem a mesma coisa são UM passo só.
  - Verbos de navegação/entrada — acessar, abrir, entrar, ir até, navegar, visitar, iniciar — aplicados à mesma
    plataforma, site, sistema, portal, aplicativo ou tela, em sequência imediata, viram um único passo limpo com o
    objeto mais específico: "Acessar site do banco" + "Entrar na plataforma" → P1["Acessar site do banco"].
  - O mesmo vale para outros sinônimos em sequência (clicar/tocar/selecionar, digitar/informar/preencher,
    procurar/buscar/pesquisar, verificar/conferir/confirmar) sobre o mesmo objeto, e para passos repetidos.
  - Alternativas do texto ("Android ou iOS", "site ou aplicativo", "Windows ou Mac") nunca viram passos obrigatórios
    em sequência: um passo só ("Abrir loja de aplicativos") ou um losango, se os caminhos forem realmente diferentes.
  - O fluxo começa direto: Início → primeira ação real.
- REGRA UNIVERSAL 2 — DICAS SEMPRE DENTRO DO BLOCO (exceção única à regra de não usar <br/>):
  - Toda instrução secundária NUNCA é bloco de processo: dicas, avisos, notas de atenção, observações, lembretes,
    recomendações, boas práticas e orientações de segurança ("Atenção: …", "Dica: …", "Importante: …", "Nunca …",
    "Não …", "Evite …", "Anote/Guarde …", "Mantenha …", "Lembre-se …", itens de seções "Dicas"/"Observações"/"Avisos").
  - Funda-as OBRIGATORIAMENTE no bloco de ação principal a que se referem (o que trata do mesmo assunto: a dica da
    senha vai no bloco da senha; se nenhum tratar, no bloco de ação imediatamente anterior), numa linha entre
    parênteses depois de <br/>, que aparece como subtítulo em itálico:
    P3["Fazer login com CPF<br/>(Não informar senha por telefone)"], P5["Criar senha forte<br/>(Anotar senha em local seguro)"].
  - No máximo 2 observações curtas por bloco, sem cortar a frase. Losangos, Início e Fim não recebem observação.
- TEXTO DOS BLOCOS — REVISE CADA RÓTULO ANTES DE RESPONDER:
  - Frase completa e curta (2 a 6 palavras), começando por verbo no infinitivo correto: "Informar nome de usuário",
    "Criar senha forte". Campos de formulário viram ação ("Nome de usuário" → "Informar nome de usuário").
  - PROIBIDO rótulo truncado ou que termine em conjunção/preposição: "Não usar nome real nem", "Conectar cabo de".
    Se a ideia não couber, reescreva mais curto: "Não usar nome real".
  - PROIBIDO erro de digitação ou verbo inventado: "Nomar", "Fixe-ar", "Far". Use português correto e acentuado.
Exemplo de formato:
flowchart ${direction}
    INICIO(["Início"]) --> P1["Abordar cliente na entrada"] --> D1{"Cliente diz o que procura?"}
    D1 -->|Sim| P2["Indicar seção de produtos"] --> P3["Explicar especificações"]
    D1 -->|Não| P4["Oferecer ajuda"] --> P3
    P3 --> D2{"Cliente quer comprar?"}
    D2 -->|Sim| P5["Direcionar ao caixa"] --> FIM(["Fim"])
    D2 -->|Não| P6["Agradecer e oferecer ajuda"] --> FIM`,

  raias: (direction) => `=== TIPO ESCOLHIDO: FLUXOGRAMA FUNCIONAL (SWIMLANE / RAIAS) — PRIORIDADE MÁXIMA ===
Objetivo: mostrar QUEM faz cada etapa. Cada responsável (área, departamento, cargo, sistema ou cliente) é uma RAIA.
- RAIAS = RESPONSÁVEIS. Antes de desenhar, identifique QUEM executa cada atividade, quem decide, quem aprova, quem
  recebe e quais SISTEMAS fazem algo sozinhos ("o cliente", "a equipe de vendas", "o suporte técnico", "o financeiro",
  "Responsável: X", "…é aprovado pelo gestor", "o sistema envia…", "a instalação inicia automaticamente" → Sistema).
  Uma raia (subgraph) por responsável REAL; o número de raias depende do documento.
- NUNCA use títulos, capítulos ou etapas do documento como raias e NUNCA invente cargos/setores. Se o texto não diz
  quem executa (instruções no imperativo, voz passiva sem agente), use UMA raia "Responsável não especificado".
- ETAPAS do documento são um agrupamento SECUNDÁRIO: escreva, logo depois da 1ª linha, uma linha por etapa
  "%% etapa: Título da etapa :: ID1 ID2 ID3" (os IDs dos blocos daquela etapa). Elas viram faixas horizontais.
- A decisão fica na raia de QUEM DECIDE ("Se o gestor aprovar" → losango na raia Gestor).
- ORIENTAÇÃO de cima para baixo (flowchart TD): o processo desce; setas atravessam as raias na passagem de
  responsabilidade; retornos (reprovado → corrigir) voltam para a raia de quem corrige.
- ORDEM: a primeira raia é a de quem faz o PRIMEIRO passo; o Início fica nela.
- Crie UM subgraph por raia, na ordem em que aparecem no processo: subgraph R1["Cliente"] ... end, subgraph R2["Vendas"] ... end.
  Esta regra substitui a regra do "bloco principal": NÃO crie subgraph externo envolvendo as raias e não aninhe subgraphs.
- Declare CADA nó (com o texto) DENTRO do subgraph da raia do seu responsável. Início fica na raia de quem começa;
  Fim na raia de quem termina.
- Depois de todas as raias, escreva TODAS as setas (fora dos subgraphs), na ordem do processo.
- O texto do bloco é só a ação (sem repetir o responsável): "Abrir chamado", não "Cliente abre chamado".
- Decisões continuam em losango com saídas Sim/Não; a resposta pode levar a outra raia (passagem de responsabilidade).
- SIGNIFICADO DAS RESPOSTAS (regra crítica): ligue cada resposta ao que ela SIGNIFICA, não à palavra.
  - Pergunta negativa: em "Internet não funciona?" o Sim é a FALHA (há problema → ação corretiva) e o Não é o sucesso.
  - O caminho de sucesso nunca leva a uma correção; o de falha nunca segue para as atividades do sucesso. Se o
    documento não diz o que vem depois de uma falha, termine esse caminho em FIMN(["Fim sem conclusão"]).
  - "Se aprovado… / Se recusado…", "Se a conexão voltar… / Se o problema persistir…" = UMA decisão com duas saídas.
  - Atividade específica de um método (ex.: "Retire o disco") não entra no caminho de outro método depois da junção.
  - Instrução ao leitor ("Aguarde a confirmação") é do responsável humano, mesmo que fale de sistema/automação;
    a raia do sistema só recebe o que o sistema faz sozinho.
  - Correção sem verificação descrita: não invente um laço — siga o documento.
- DECISÕES SÓ COM EVIDÊNCIA NO TEXTO (regra crítica):
  - Losango somente quando o documento traz uma condição ("se", "caso", "quando"), uma pergunta, alternativas
    explícitas, resultados diferentes que mudam o caminho, ou marca de opcional ("opcional", "se desejar", "caso
    queira", "pode pular", "se necessário", "se aplicável").
  - "Pode selecionar / pode digitar / pode preencher / pode acessar / pode avançar" SEM marca de opcional é atividade
    obrigatória (retângulo). Nunca crie "Deseja…?" sem marca de opcional no texto ("opcional", "se desejar",
    "caso queira", "pode pular", "se necessário", "se aplicável", "quando solicitado").
  - "Verificar / conferir / validar / analisar / confirmar" sem caminhos diferentes descritos = atividade
    ("Conferir dados"); com resultados diferentes = losango com a pergunta ("Dados estão corretos?").
  - Não invente o caminho "Não" para completar um losango; não crie caixas "Caminho não documentado".
- VERIFICAÇÃO SEM BIFURCAÇÃO = ação clara, sem "se" no retângulo: "Verificar se os dados estão corretos" →
  P4["Conferir dados"]; "Validar se o usuário é autorizado" → P5["Confirmar autorização"]. Com caminhos diferentes:
  losango com pergunta curta ("Dados estão corretos?") e saídas Sim/Não.
- FASES: use o nome que o documento dá à fase ("Etapa 2: Preenchimento" → %% etapa: Preenchimento); sem nome,
  mantenha "Etapa N" — nunca invente nomes de fase.
- RESULTADO FINAL: se o documento informar o resultado ("Sua conta foi criada"), coloque-o como último bloco antes
  do Fim (P9["Conta criada"]); sem resultado no documento, não invente um.
- NADA SOME: cada instrução do documento vira um bloco (ou fica de fora só se for explicação/objetivo). Encerramentos
  na voz passiva ("o pedido é cancelado", "o atendimento é encerrado") viram atividade ("Cancelar pedido") antes do Fim.
- DISTRIBUIÇÃO REAL POR RAIAS (regra crítica):
  - Cada bloco nasce na raia do SEU responsável real. É PROIBIDO acumular na primeira raia os passos de outros
    responsáveis. Raia sem blocos não deve existir.
- SEQUENCIAMENTO:
  - O Início fica na 1ª raia e o fluxo passa para outra raia SÓ quando muda a responsabilidade.
  - Preparos PARALELOS e independentes ("Preparo da massa" e "Preparo da cobertura", tarefas de áreas diferentes que
    acontecem ao mesmo tempo) NÃO formam uma fila: cada um começa logo depois do Início (INICIO --> P1 e INICIO --> P6) e se junta ao fluxo no passo que usa o seu resultado
    (P9["Desligar fogo"] --> P17["Espalhar cobertura"]). Nunca ligue o fim de um preparo ao começo do outro.
  - Repetições ("asse por mais 5 minutos", "tente novamente") voltam ao passo de verificação, formando um laço.
- A primeira linha da resposta é: %% tipo: raias   (e a segunda: flowchart ${direction})
Exemplo de formato:
%% tipo: raias
flowchart ${direction}
    subgraph R1["Cliente"]
        direction TB
        INICIO(["Início"])
        P1["Abrir chamado"]
        P6["Confirmar solução"]
        FIM(["Fim"])
    end
    subgraph R2["Vendas"]
        direction TB
        D1{"Questão comercial?"}
        P2["Resolver e responder"]
    end
    subgraph R3["Suporte técnico"]
        direction TB
        P3["Analisar problema"]
        P4["Aplicar solução"]
    end
    INICIO --> P1 --> D1
    D1 -->|Sim| P2 --> P6
    D1 -->|Não| P3 --> P4 --> P6 --> FIM`,

  ramificado: (direction) => `=== TIPO ESCOLHIDO: FLUXOGRAMA RAMIFICADO POR ETAPAS (escolhido automaticamente) — PRIORIDADE MÁXIMA ===
Objetivo: mostrar um processo com várias decisões ou muitas etapas de forma organizada.
- Um subgraph por ETAPA PRINCIPAL do documento, com o título da etapa: subgraph S1["Etapa 1: Backup"] ... end.
  Início fica na primeira etapa e Fim na última; não aninhe subgraphs.
- Losangos SOMENTE para as condições reais do documento (não acrescente "Deseja…?" nem "Etapa concluída?").
- Ramos com saídas rotuladas (Sim/Não ou o caso), laços de repetição voltando ao passo refeito, Fim alternativo
  quando o documento encerra o processo num ramo.
- A primeira linha da resposta é: %% tipo: decisao   (e a segunda: flowchart ${direction})`,

  decisao: () => `=== TIPO ESCOLHIDO: FLUXOGRAMA DE TOMADA DE DECISÃO — PRIORIDADE MÁXIMA ===
Objetivo: mapear regras de negócio e triagens com perguntas de Sim/Não, como uma árvore de decisão.
- Toda condição, regra, critério ou verificação do texto vira um losango com a pergunta objetiva ("Cliente diz o que busca?").
- TODO losango tem as DUAS saídas rotuladas (Sim e Não), cada uma levando a uma ação clara ou a outra pergunta.
- Os ramos saem pelas pontas laterais do losango (Não para um lado, Sim para o outro) e seguem em colunas paralelas.
- Cada ramo termina em uma ação concreta e depois converge para um ÚNICO nó Fim (ou volta para uma pergunta anterior).
- Perguntas encadeadas: a resposta de uma pergunta pode levar a outra pergunta (ex.: Não → "Pediu informação depois?").
- NÃO reproduza o documento como uma sequência linear dividida em seções: este tipo existe para mostrar as ESCOLHAS e
  VALIDAÇÕES. Transforme em losango, mesmo quando o texto não usa "se":
  · escolhas do usuário ("se preferir", "opcionalmente", "caso queira") → {"Deseja personalizar avatar?"} Sim faz / Não pula;
  · validações ("teste", "confirme", "valide") → {"Conexão funcionando?"} Não → corrigir e voltar ao teste;
  · fim de etapa importante → {"Etapa concluída?"} Não → volta ao início da etapa.
  O diagrama deve ter pelo menos 2 losangos sempre que o documento tiver 2 ou mais etapas.`,
};

/** Regras de INTERPRETAÇÃO comuns a todos os tipos (entender o processo, não copiar a ordem dos parágrafos) */
const INTERPRETATION = (direction, type) => `=== INTERPRETAÇÃO DO PROCESSO (vale para qualquer tipo) ===
1. Leia o documento inteiro antes de desenhar. Identifique o OBJETIVO do processo (não vira bloco), as etapas, as
   atividades, as decisões, as validações e os resultados. Linhas de "Objetivo:", introduções e explicações não são passos.
2. SEQUÊNCIA OPERACIONAL, não a ordem dos parágrafos: respeite as dependências do texto ("clique em Concluir quando a
   gravação terminar" vem DEPOIS da gravação; "antes de ligar, conecte…" vem ANTES). Só reordene com evidência no texto.
3. DECISÕES em losango apenas quando há caminhos diferentes DESCRITOS: "se", "caso", "senão", "foi aprovado?",
   "ocorreu algum erro?", "está disponível?"; "verifique se/confirme se" só com o que fazer em cada resultado.
   ${type === 'raias' ? '"Se necessário", "se desejar", "(opcional)", "pode pular" = escolha (Sim faz, Não segue). "Pode selecionar/digitar/preencher" SEM marca de opcional = passo obrigatório; nunca crie "Deseja…?" sem marca de opcional.' : 'Nem todo "se" é decisão ("se necessário" é só um passo).'}
   Condição e negação na mesma regra ("Se aprovar… / Se reprovar…", "Confirme se há papel… Se não houver, coloque")
   formam UM losango com as duas saídas. Mais de duas alternativas: um losango com uma saída rotulada por caso.
4. CAMINHOS DE ERRO E REPETIÇÃO só com base no documento: "caso contrário, verifique X e tente novamente" → Não → X →
   volta ao passo que é refeito (não crie um bloco repetido "Fazer de novo"). "Se o erro persistir após 3 tentativas,
   abra um chamado" → losango no laço. Quando o documento não disser o que fazer no Não, NÃO invente: ${type === 'raias'
    ? 'se não há caminhos diferentes descritos, a verificação é um PASSO (retângulo), não um losango; nunca crie caixas como "Caminho não descrito".'
    : 'ligue o Não a\n   U1["Caminho não descrito no documento"] e marque com class U1 duvida.'}
5. Instruções vagas ("talvez", "dependendo da versão") ficam como passo com a observação
   P5["Reiniciar servidor<br/>(Critério não definido: dependendo da versão)"] e class P5 duvida.
6. SÍMBOLOS: Início/Fim em estádio; atividade em retângulo; decisão em losango; ${type === 'raias'
    ? 'paralelogramo SÓ para entrada/saída explícita de dados (um arquivo ou documento que entra ou sai: P3[/"Anexar comprovante"/], P7[/"Gerar relatório"/]); tarefas do participante (digitar, preencher, informar, selecionar) ficam em retângulo.'
    : 'ENTRADA/SAÍDA DE DADOS em\n   paralelogramo P3[/"Informar chave do produto"/] (informar, digitar, preencher, registrar, imprimir, emitir relatório).'}
7. Atividades em paralelo (preparos independentes) começam no mesmo ponto e se juntam no passo que usa os resultados.
8. Sem passos duplicados, sem blocos desconectados, todo caminho termina no Fim (ou em um Fim alternativo) e todo
   losango tem as saídas rotuladas. Preserve os dados essenciais (teclas, valores, nomes de botões) no texto do bloco.`;

function buildUserPrompt(text, title, type = 'decisao') {
  const nome = { processo: 'Fluxograma de Processo (linear contínuo, sem colunas; losangos só nas condições reais)', raias: 'Fluxograma Funcional (uma raia por responsável)', ramificado: 'Fluxograma ramificado por etapas (decisões reais do documento)', decisao: 'Fluxograma de Tomada de Decisão (perguntas Sim/Não)' }[type] || 'Fluxograma';
  return `Tipo pedido: ${nome}
Título do documento: ${title || 'Sem título'}

=== CONTEÚDO DO DOCUMENTO ===
${text}
=== FIM DO CONTEÚDO ===

Gere agora o fluxograma Mermaid seguindo todas as regras e o TIPO ESCOLHIDO. Antes de responder, confira:
- REVISÃO DE TEXTO: cada bloco começa com verbo no INFINITIVO escrito corretamente (Fazer, Fixar, Encaixar, Pôr, Ir),
  sem pronome colado ("Fixe-a" → "Fixar"), sem palavras cortadas, repetidas ou terminando em preposição ("de", "com");
  revise a ortografia e a acentuação de todas as palavras;
- as etapas estão em ordem cronológica e encadeadas em sequência (nenhum losango "Qual etapa...?");
- cada bloco tem UMA ação de até 5 palavras (nenhum bloco com lista de itens).`;
}

function buildRepairPrompt(code, error) {
  return `O código Mermaid abaixo gerou erro de sintaxe ao renderizar.

ERRO:
${error}

CÓDIGO:
${code}

Corrija o código mantendo o mesmo conteúdo e estrutura. Lembre-se: textos de nós entre aspas duplas
(máx. 5 palavras, uma ação por bloco, sem listas), IDs alfanuméricos, nenhum ID chamado "end", decisões com {"...?"}. Responda SOMENTE com o código corrigido.`;
}

module.exports = { loadExamples, buildSystemPrompt, buildUserPrompt, buildRepairPrompt };
