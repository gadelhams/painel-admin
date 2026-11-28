// Hangar com o agente do Cursor (transcript sem horário) e os painéis do Herdr (snapshot falso). Nada real é lido: nem ~/.cursor, nem o servidor do Herdr.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lerSessoes } from '../coletores/sessoes.js';
import { carimbar } from '../coletores/cursor-arquivos.js';
import { sessaoCursor, slugDoCaminho, cwdDoSlug } from '../coletores/transcript-cursor.js';
import { agentesDoSnapshot, lerHerdr } from '../coletores/herdr.js';
import { ocupacaoPorSessoes } from '../coletores/sessoes-estritas.js';
import { fontesAcervo } from '../coletores/acervo.js';

// Por que existem: o dono via o Cursor trabalhando no CK3BannerLord e nada no Hangar
// (PAINEL-70). E as duas fontes novas carregam texto livre — prompt e argumento no
// transcript, título de painel no Herdr — que não pode sair pelo tailnet.

const SEGREDO = 'sk-segredo-que-nao-pode-vazar-456';
const CURSOR_SERVER = '/home/x/.cursor-server/bin/linux-x64/abc/node';
const ID = '760c2e59-8a6c-471c-a175-b04c34e91256';

const prompt = (texto) => ({ role: 'user', message: { content: [{ type: 'text', text: texto }] } });
const uso = (name, input) => ({ role: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
const FIM = { type: 'turn_ended', status: 'success' };

function cenario({ processos = [CURSOR_SERVER], herdr = { ligado: false, agentes: [] } } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hangar-cursor-'));
  const raiz = path.join(base, 'Work');
  for (const d of ['ProjetosPessoais/alfa/src', 'ProjetosPessoais/beta', 'Exitlag/x']) fs.mkdirSync(path.join(raiz, d), { recursive: true });
  processos.forEach((cmd, i) => {
    fs.mkdirSync(path.join(base, 'proc', String(100 + i)), { recursive: true });
    fs.writeFileSync(path.join(base, 'proc', String(100 + i), 'cmdline'), `${cmd}\0--flag\0`);
  });
  const transcript = (dirProjeto, id, linhas, { sub = null } = {}) => {
    const dir = path.join(base, 'cursor', slugDoCaminho(dirProjeto), 'agent-transcripts', id);
    fs.mkdirSync(path.join(dir, 'subagents'), { recursive: true });
    const arq = path.join(dir, `${id}.jsonl`);
    fs.writeFileSync(arq, linhas.map((l) => JSON.stringify(l)).join('\n') + '\n');
    if (sub) fs.writeFileSync(path.join(dir, 'subagents', `${sub}.jsonl`), `${JSON.stringify(prompt('x'))}\n`);
    return arq;
  };
  const opcoes = (agora) => ({
    raizProc: path.join(base, 'proc'),
    raizClaude: path.join(base, 'claude'),
    raizCodex: path.join(base, 'codex'),
    raizCursor: path.join(base, 'cursor'),
    raiz,
    projetos: [{ pasta: 'alfa', area: 'ProjetosPessoais', sigla: 'ALFA' }, { pasta: 'beta', area: 'ProjetosPessoais', sigla: 'BETA' }],
    acervo: fontesAcervo({ raiz, casa: path.join(base, 'casa') }),
    agora,
    lerReservas: async () => [],
    lerAgentesHerdr: async () => herdr,
  });
  return { base, raiz, alfa: path.join(raiz, 'ProjetosPessoais/alfa'), transcript, ler: (agora = Date.now()) => lerSessoes(opcoes(agora)) };
}

test('Cursor: ferramentas próprias viram ações, projeto pela pasta-slug, fim de turno, segredo e caminho absoluto não saem', async () => {
  const c = cenario();
  c.transcript(c.alfa, ID, [
    prompt(`use a chave ${SEGREDO}`),
    uso('Read', { path: path.join(c.alfa, 'src/a.js'), limit: 10 }),
    uso('StrReplace', { path: path.join(c.alfa, 'src/a.js'), old_string: 'x', new_string: SEGREDO }),
    uso('Shell', { command: `TOKEN=${SEGREDO} npm test ALFA-7`, description: SEGREDO, working_directory: c.alfa }),
    uso('CallDynamicTool', { namespace: 'cursor-ide-browser', toolName: 'browser_navigate', arguments: { url: SEGREDO } }),
    FIM,
  ]);
  const { sessoes, ias } = await c.ler();
  assert.equal(sessoes.length, 1);
  const [s] = sessoes;
  assert.deepEqual([s.ia, s.id, s.projeto, s.estado, s.cartao], ['cursor', ID, 'alfa', 'aguardando', 'ALFA-7']);
  assert.deepEqual(s.acoes.map((a) => [a.tipo, a.ferramenta]), [['ler', 'Read'], ['editar', 'StrReplace'], ['testar', 'Shell']]);
  assert.equal(s.acoes[1].arquivo, 'src/a.js');
  assert.equal(s.acoes[2].programa, 'npm');
  const texto = JSON.stringify({ sessoes, ias });
  assert.ok(!texto.includes(SEGREDO), 'segredo do prompt ou de argumento vazou');
  assert.ok(!texto.includes(c.raiz), 'caminho absoluto vazou');
  assert.equal(ias.find((i) => i.id === 'cursor').viva, true);
});

test('Cursor: sem o worker vivo não há droid; slug do Exitlag some; subagente escrevendo mantém a sessão trabalhando', async () => {
  const semWorker = cenario({ processos: ['/opt/bin/claude'] });
  semWorker.transcript(semWorker.alfa, ID, [prompt('oi'), uso('Read', { path: path.join(semWorker.alfa, 'a') })]);
  assert.deepEqual((await semWorker.ler()).sessoes, []);

  const c = cenario();
  c.transcript(path.join(c.raiz, 'Exitlag/x'), 'e1', [prompt('oi'), uso('Read', { path: path.join(c.raiz, 'Exitlag/x/a') })]);
  // Principal parado há 20 min (fora da janela de 15) e o subagente escrevendo agora.
  const arq = c.transcript(c.alfa, ID, [prompt('oi'), uso('CallDynamicTool', { namespace: 'cursor', toolName: 'Task', arguments: { prompt: SEGREDO } })], { sub: 's1' });
  const velho = new Date(Date.now() - 20 * 60_000);
  fs.utimesSync(arq, velho, velho);
  const { sessoes } = await c.ler();
  assert.deepEqual(sessoes.map((s) => [s.id, s.projeto, s.estado]), [[ID, 'alfa', 'trabalhando']]);
  assert.ok(!JSON.stringify(sessoes).includes(SEGREDO));
});

test('Cursor: linha já vista mantém o carimbo; só a linha nova ganha o mtime novo (o Hangar não refaz as idas)', async () => {
  const marca = (ms) => new Date(ms).toISOString();
  assert.deepEqual(carimbar('/f', { size: 100, mtimeMs: 1000 }, [0, 50]), [marca(1000), marca(1000)]);
  assert.deepEqual(carimbar('/f', { size: 180, mtimeMs: 5000 }, [0, 50, 100, 140]), [marca(1000), marca(1000), marca(5000), marca(5000)]);
  // Arquivo regravado menor: recomeça, nada fica com carimbo de antes.
  assert.deepEqual(carimbar('/f', { size: 60, mtimeMs: 9000 }, [0, 30]), [marca(9000), marca(9000)]);

  const c = cenario();
  const arq = c.transcript(c.alfa, ID, [prompt('oi'), uso('Read', { path: path.join(c.alfa, 'a') })]);
  const antes = fs.statSync(arq).mtimeMs;
  const [s1] = (await c.ler()).sessoes;
  fs.appendFileSync(arq, `${JSON.stringify(uso('Write', { path: path.join(c.alfa, 'b'), contents: SEGREDO }))}\n`);
  const depois = new Date(antes + 3000);
  fs.utimesSync(arq, depois, depois);
  const [s2] = (await c.ler()).sessoes;
  assert.equal(s2.acoes[0].em, s1.acoes[0].em, 'ação antiga ganhou carimbo novo');
  assert.equal(s2.acoes[1].em, depois.toISOString());
});

test('Cursor: parser puro e slug', () => {
  const s = sessaoCursor([{ o: FIM, em: 't' }, { o: prompt('de novo'), em: 't' }]);
  assert.equal(s.fimDeTurno, false, 'prompt novo reabre o turno');
  assert.equal(slugDoCaminho('/home/a/Work/ProjetosPessoais/CK3BannerLord'), 'home-a-Work-ProjetosPessoais-CK3BannerLord');
  assert.equal(cwdDoSlug('home-a-Work', ['/home/a/Work', '/home/a/Work/x']), '/home/a/Work');
  assert.equal(cwdDoSlug('home-a-Outro', ['/home/a/Work']), null);
  // MCP do Plane pelo Cursor passa pelo mesmo filtro: só UUID válido sai.
  const plane = sessaoCursor([{ o: uso('CallDynamicTool', { namespace: 'plane', toolName: 'update_issue', arguments: { issue_id: SEGREDO } }), em: 't' }]);
  assert.equal(plane.acoes[0].tipo, 'cartao');
  assert.ok(!JSON.stringify(plane).includes(SEGREDO));
  // O parser em si não carrega argumento: o filtro do projetar é a segunda trava, não a única.
  const bruta = sessaoCursor([prompt(SEGREDO), uso('StrReplace', { path: '/w/a', old_string: SEGREDO, new_string: SEGREDO }),
    uso('Write', { path: '/w/b', contents: SEGREDO }), uso('Shell', { command: `x ${SEGREDO}`, description: SEGREDO })].map((o) => ({ o, em: 't' })));
  assert.equal(bruta.acoes.length, 3);
  assert.ok(!JSON.stringify(bruta).includes(SEGREDO), 'o parser guardou argumento');
});

test('Herdr: snapshot só devolve painel, agente, estado, pasta e sessão de forma fechada; servidor parado e erro não lançam', () => {
  const agente = (extra) => ({ pane_id: 'w1:p1', agent: 'claude', agent_status: 'working', cwd: '/w/a', title: SEGREDO,
    terminal_title: SEGREDO, name: SEGREDO, tokens: { x: SEGREDO }, state_labels: { y: SEGREDO }, ...extra });
  const r = agentesDoSnapshot(JSON.stringify({ id: 'x', result: { type: 'session_snapshot', snapshot: { agents: [
    agente({ agent_session: { source: 'h', agent: 'claude', kind: 'path', value: `/c/${ID}.jsonl` } }),
    agente({ pane_id: 'w1:p2', agent: `rm -rf ${SEGREDO}` }),
    agente({ pane_id: 'w1:p3', agent_status: 'inventado', foreground_cwd: 'relativo', agent_session: { kind: 'id', value: SEGREDO + ' x' } }),
  ] } } }));
  assert.deepEqual(r, { ligado: true, agentes: [
    { painel: 'w1:p1', ia: 'claude', estado: 'working', cwd: '/w/a', sessao: ID },
    { painel: 'w1:p3', ia: 'claude', estado: 'unknown', cwd: '/w/a', sessao: null },
  ] });
  assert.deepEqual(agentesDoSnapshot('{"id":"cli:api:snapshot","error":{"code":"server_not_running","message":"/home/x"}}'), { ligado: false, agentes: [] });
  assert.equal(agentesDoSnapshot(`{"error":{"code":"${SEGREDO}"}}`).erro, 'erro');
  assert.equal(agentesDoSnapshot('não é json').ligado, false);
});

test('Herdr: CLI ausente vira "não instalado", sem exceção', async () => {
  const sem = await lerHerdr({ executar: async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); } });
  assert.deepEqual(sem, { ligado: false, agentes: [], erro: 'herdr não instalado' });
});

test('Herdr: painel casa com a sessão do transcript pela pasta; agente que só o Herdr vê vira droid "outra"; Exitlag some', async () => {
  // O snapshot precisa das pastas do cenário: o objeto é preenchido depois de criado.
  const agentes = { ligado: true, agentes: [] };
  const c = cenario({ herdr: agentes });
  agentes.agentes = [
    { painel: 'w1:p1', ia: 'cursor', estado: 'blocked', cwd: c.alfa, sessao: null },
    { painel: 'w2:p1', ia: 'gemini', estado: 'working', cwd: path.join(c.raiz, 'ProjetosPessoais/beta'), sessao: null },
    { painel: 'w3:p1', ia: 'codex', estado: 'idle', cwd: path.join(c.raiz, 'Exitlag/x'), sessao: null },
  ];
  c.transcript(c.alfa, ID, [prompt('oi'), uso('Read', { path: path.join(c.alfa, 'a') })]);
  const { sessoes, ias, herdr: estado } = await c.ler();
  const por = Object.fromEntries(sessoes.map((s) => [s.id, s]));
  assert.deepEqual(Object.keys(por).sort(), [ID, 'herdr:w2:p1']);
  assert.deepEqual([por[ID].estado, por[ID].herdr], ['aguardando', { painel: 'w1:p1', estado: 'blocked' }], 'bloqueado no Herdr = aguardando você');
  assert.deepEqual([por['herdr:w2:p1'].ia, por['herdr:w2:p1'].agente, por['herdr:w2:p1'].projeto, por['herdr:w2:p1'].estado], ['outra', 'gemini', 'beta', 'trabalhando']);
  assert.equal(ias.find((i) => i.id === 'outra').viva, true);
  assert.deepEqual(estado, { ligado: true, agentes: 3 });
  assert.ok(!JSON.stringify(sessoes).includes(c.raiz), 'caminho absoluto vazou');
});

test('zelador: sessão do Cursor que tocou o projeto nas últimas 2 h ocupa a nave; a de outro projeto não', async () => {
  const c = cenario();
  c.transcript(c.alfa, ID, [prompt('oi'), uso('Read', { path: path.join(c.alfa, 'a') }), FIM]);
  const opcoes = (pasta) => ({ projeto: { pasta, area: 'ProjetosPessoais' }, raiz: c.raiz,
    raizClaude: path.join(c.base, 'claude'), raizCodex: path.join(c.base, 'codex'), raizCursor: path.join(c.base, 'cursor') });
  assert.match((await ocupacaoPorSessoes(opcoes('alfa'))).motivo ?? 'livre', /sessão cursor tocou o projeto/);
  assert.equal((await ocupacaoPorSessoes(opcoes('beta'))).ocupado, false);
});
