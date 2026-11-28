// Agentes vivos nos painéis do Herdr (`herdr api snapshot`) e a junção deles às sessões do Hangar. Só leitura; nunca devolve título, rótulo nem texto do terminal.

import { execFile } from 'node:child_process';
import path from 'node:path';

// O título do painel e o do terminal são texto livre (o agente escreve o que quiser ali, até
// trecho de prompt): o painel abre pelo tailnet, então daqui só sai o que tem forma fechada.
const ESTADOS = new Set(['idle', 'working', 'blocked', 'done', 'unknown']);
const FORMA_AGENTE = /^[a-z][a-z0-9_-]{0,23}$/;
const FORMA_PAINEL = /^[\w:.-]{1,64}$/;
const FORMA_SESSAO = /^[\w-]{1,80}$/;
const FORMA_CODIGO = /^[a-z_]{1,40}$/;
const TEMPO_MS = 2000;
const MEMO_MS = 2000;

const absoluto = (c) => (typeof c === 'string' && path.isAbsolute(c) ? path.normalize(c) : null);

// O id da sessão só vem com a integração do Herdr instalada na CLI (hook em ~/.claude/hooks,
// por exemplo); sem ela, `agent_session` é null e o casamento com o transcript é por IA + pasta.
function sessaoDe(ref) {
  if (!ref || typeof ref.value !== 'string') return null;
  const valor = ref.kind === 'path' ? path.basename(ref.value, '.jsonl') : ref.value;
  return FORMA_SESSAO.test(valor) ? valor : null;
}

export function agentesDoSnapshot(texto) {
  let r;
  try { r = JSON.parse(texto); } catch { return { ligado: false, agentes: [], erro: 'resposta ilegível' }; }
  if (r?.error) {
    if (r.error.code === 'server_not_running') return { ligado: false, agentes: [] };
    return { ligado: false, agentes: [], erro: FORMA_CODIGO.test(r.error.code ?? '') ? r.error.code : 'erro' };
  }
  const agentes = r?.result?.snapshot?.agents;
  if (!Array.isArray(agentes)) return { ligado: false, agentes: [], erro: 'snapshot sem agentes' };
  return {
    ligado: true,
    agentes: agentes
      .filter((a) => FORMA_AGENTE.test(a?.agent ?? '') && FORMA_PAINEL.test(a?.pane_id ?? ''))
      .map((a) => ({
        painel: a.pane_id,
        ia: a.agent,
        estado: ESTADOS.has(a.agent_status) ? a.agent_status : 'unknown',
        cwd: absoluto(a.foreground_cwd) ?? absoluto(a.cwd),
        sessao: sessaoDe(a.agent_session),
      })),
  };
}

// Com o servidor parado a CLI responde o erro em JSON no stderr (visto na 0.8.2); o snapshot vem
// no stdout. Só a falta das duas saídas é falha.
export function rodarHerdr() {
  return new Promise((resolver, rejeitar) => {
    execFile('herdr', ['api', 'snapshot'], { timeout: TEMPO_MS, maxBuffer: 8 * 1024 * 1024 }, (erro, stdout, stderr) => {
      if (stdout || stderr) resolver(stdout || stderr);
      else rejeitar(erro ?? new Error('sem saída'));
    });
  });
}

// Vários navegadores no poll de 5 s não viram vários processos por segundo.
let memo = null;

export async function lerHerdr({ executar = rodarHerdr, agora = Date.now(), memorizar = executar === rodarHerdr } = {}) {
  if (memorizar && memo && agora - memo.em < MEMO_MS) return memo.valor;
  let valor;
  try {
    valor = agentesDoSnapshot(await executar());
  } catch (e) {
    valor = { ligado: false, agentes: [], erro: e?.code === 'ENOENT' ? 'herdr não instalado' : 'herdr não respondeu' };
  }
  if (memorizar) memo = { em: agora, valor };
  return valor;
}

// Estado do Herdr que vale sobre o do transcript: ele vê o terminal ao vivo. `idle`/`done`
// não mudam uma sessão com transcript (o fim de turno dela já diz); sem transcript, idle é ocioso.
const DO_HERDR = { working: 'trabalhando', blocked: 'aguardando' };
const SO_HERDR = { working: 'trabalhando', blocked: 'aguardando', done: 'aguardando', idle: 'ocioso', unknown: 'ocioso' };

// `cwdDe` = cwd de cada sessão lida dos transcripts (o Hangar não devolve cwd). Agente de IA que o
// coletor não lê (`ias`) vira `outra`, com o nome dele em `agente`.
export function juntarHerdr(sessoes, cwdDe, herdr, { atribuidor, agora, ias, outra }) {
  for (const a of herdr.agentes) {
    if (!a.cwd || atribuidor.ehExitlag(a.cwd)) continue;
    const ia = ias.includes(a.ia) ? a.ia : outra;
    const lugar = atribuidor.projetoDe(a.cwd)?.pasta ?? (atribuidor.naRaiz(a.cwd) ? 'central' : null);
    const livres = sessoes.filter((s) => s.ia === ia && !s.herdr);
    const par = (a.sessao && livres.find((s) => s.id === a.sessao))
      ?? livres.filter((s) => cwdDe.get(s) === a.cwd).sort((x, y) => y.desde.localeCompare(x.desde))[0]
      ?? null;
    if (par) {
      par.herdr = { painel: a.painel, estado: a.estado };
      if (DO_HERDR[a.estado]) par.estado = DO_HERDR[a.estado];
      continue;
    }
    sessoes.push({
      id: `herdr:${a.painel}`, ia, agente: a.ia, projeto: lugar, estado: SO_HERDR[a.estado],
      desde: new Date(agora).toISOString(), cartao: null, reserva: null, acoes: [],
      herdr: { painel: a.painel, estado: a.estado },
    });
  }
}
