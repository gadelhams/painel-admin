// Sessões de IA vivas na máquina (os droids do Hangar): /proc + cauda dos transcripts + painéis do Herdr. Só leitura; nunca devolve prompt, resposta nem argumento.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PROJETOS } from '../projetos.js';
import { RAIZ } from './caminhos.js';
import { fontesAcervo, setorDoCaminho } from './acervo.js';
import { lerCabeca, lerCauda, lerCaudaPosicionada } from './transcript-cauda.js';
import { sessaoClaude } from './transcript-claude.js';
import { sessaoCodex } from './transcript-codex.js';
import { sessaoCursor, cwdDoSlug, slugDoCaminho } from './transcript-cursor.js';
import { transcriptsCursor, carimbar } from './cursor-arquivos.js';
import { lerHerdr, juntarHerdr } from './herdr.js';
import { ReservasCarta } from '../orquestrador/reservas.js';

export const JANELA_MS = 15 * 60_000;
const TRABALHANDO_MS = 30_000;
const PENSANDO_MS = 2 * 60_000;
const MAX_ACOES = 12;
const IAS = ['claude', 'codex', 'grok', 'cursor'];
// Agente que o Herdr reconhece e o painel não lê (gemini, opencode…): droid sem ações, na fábrica "outras".
const OUTRA = 'outra';

// Qual CLI está viva. Um processo não é uma sessão (o app-server do Codex
// hospeda várias e o Claude do VS Code abre na pasta-mãe), então isto só serve
// de portão: sem processo vivo, nenhum droid daquela IA aparece.
export async function iasVivas(raizProc = '/proc') {
  const vivas = new Set();
  let pids = [];
  try {
    pids = (await fs.readdir(raizProc)).filter((n) => /^\d+$/.test(n));
  } catch {
    return vivas;
  }
  await Promise.all(pids.map(async (pid) => {
    const bruto = await fs.readFile(path.join(raizProc, pid, 'cmdline'), 'utf8').catch(() => '');
    for (const arg of bruto.split('\0').slice(0, 2)) {
      const nome = path.basename(arg);
      const ia = IAS.find((i) => nome === i || nome.startsWith(`${i}-`));
      if (ia) vivas.add(ia);
      // O agente do Cursor roda no worker do IDE, que é um `node` dentro de ~/.cursor-server.
      if (arg.includes('/.cursor-server/')) vivas.add('cursor');
    }
  }));
  return vivas;
}

export async function recentes(dir, desde, profundidade = 1) {
  const achados = [];
  let entradas = [];
  try {
    entradas = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return achados;
  }
  await Promise.all(entradas.map(async (e) => {
    const abs = path.join(dir, e.name);
    if (e.isDirectory() && profundidade > 1) achados.push(...await recentes(abs, desde, profundidade - 1));
    else if (e.isFile() && e.name.endsWith('.jsonl')) {
      const st = await fs.stat(abs).catch(() => null);
      if (st && st.mtimeMs >= desde) achados.push({ arquivo: abs, mtimeMs: st.mtimeMs, size: st.size });
    }
  }));
  return achados;
}

function criarAtribuidor({ raiz, projetos }) {
  const dirs = projetos
    .map((p) => ({ pasta: p.pasta, plane: p.plane ?? null, sigla: p.sigla ?? null, dir: path.join(raiz, p.area, p.pasta) }))
    .sort((a, b) => b.dir.length - a.dir.length);
  const exitlag = path.join(raiz, 'Exitlag');
  const dentro = (c, d) => c === d || c.startsWith(d + path.sep);
  return {
    projetoDe(caminho) {
      if (typeof caminho !== 'string') return null;
      return dirs.find((d) => dentro(path.normalize(caminho), d.dir)) ?? null;
    },
    projetoDoPlane(id) {
      return dirs.find((d) => d.plane && d.plane === id) ?? null;
    },
    projetoDaSigla(carta) {
      const sigla = typeof carta === 'string' ? carta.replace(/-\d+$/, '') : null;
      return dirs.find((d) => d.sigla && d.sigla === sigla) ?? null;
    },
    // Exitlag não se mistura com o pessoal em sentido nenhum: nem droid, nem caminho.
    ehExitlag: (c) => typeof c === 'string' && dentro(path.normalize(c), exitlag),
    naRaiz: (c) => typeof c === 'string' && dentro(path.normalize(c), raiz),
  };
}

function estadoDoDroid(sessao, agora) {
  if (sessao.fimDeTurno) return 'aguardando';
  const idade = agora - Date.parse(sessao.ultimoEm);
  if (idade < TRABALHANDO_MS) return 'trabalhando';
  if (idade < PENSANDO_MS) return 'pensando';
  return 'ocioso';
}

const QUEM_DA_IA = { claude: 'CLAUDE_CODE', codex: 'CODEX' };

// A reserva da sessão (scripts/reservar.mjs): pelo id da sessão que o Claude Code exporta; sem
// ele (Codex), pela mesma CLI na mesma pasta. Só reserva viva conta.
function reservaDaSessao(reservas, { ia, id, cwd }) {
  return reservas.find((r) => r.sessao && r.sessao === id)
    ?? reservas.find((r) => !r.sessao && r.quem === QUEM_DA_IA[ia] && r.pasta && r.pasta === cwd) ?? null;
}

function projetar(bruta, { ia, id, agora, raiz, atribuidor, acervo, reservas = [] }) {
  if (!bruta.ultimoEm || bruta.subagente || atribuidor.ehExitlag(bruta.cwd)) return null;
  // O mtime não basta: a CLI regrava metadados (título, modo) sem timestamp em sessão parada há horas.
  if (agora - Date.parse(bruta.ultimoEm) > JANELA_MS) return null;

  // Precedência: arquivo de projeto tocado > cwd > carta do Plane (projeto do
  // UUID, depois a sigla do SIGLA-N). Chamada ao
  // MCP sem issue_id (label, módulo) não diz onde a sessão trabalha: criar a
  // mesma label em doze projetos não muda o droid de nave.
  const ultimo = (pegar) => {
    for (let i = bruta.acoes.length - 1; i >= 0; i -= 1) {
      const p = pegar(bruta.acoes[i]);
      if (p) return p;
    }
    return null;
  };
  // Carta da ação: UUID (MCP, URL do Plane) ou SIGLA-N (citada no comando).
  // A ponte REST só recebe o número: a sigla é a do dono do script, do caminho
  // do comando ou, por fim, do cwd da sessão.
  const cartaDe = (a) => {
    if (atribuidor.ehExitlag(a.caminho)) return null;
    if (a.itemPlane || a.carta) return a.itemPlane ?? a.carta;
    if (!a.ponte) return null;
    const dono = atribuidor.projetoDe(a.ponte.script) ?? atribuidor.projetoDe(a.caminho) ?? atribuidor.projetoDe(bruta.cwd);
    return dono?.sigla ? `${dono.sigla}-${a.ponte.numero}` : null;
  };
  const projeto = ultimo((a) => atribuidor.projetoDe(a.caminho))
    ?? atribuidor.projetoDe(bruta.cwd)
    ?? ultimo((a) => (a.itemPlane ? atribuidor.projetoDoPlane(a.projetoPlane) : null))
    ?? ultimo((a) => atribuidor.projetoDaSigla(cartaDe(a)));
  const lugar = projeto?.pasta ?? (atribuidor.naRaiz(bruta.cwd) ? 'central' : null);

  const corte = agora - JANELA_MS;
  const acoes = [];
  for (const a of bruta.acoes) {
    if (Date.parse(a.em) < corte || atribuidor.ehExitlag(a.caminho)) continue;
    const saida = { em: a.em, tipo: a.tipo, ferramenta: a.ferramenta };
    const doAcervo = a.setor ? { setor: a.setor, item: a.item } : setorDoCaminho(a.caminho, acervo);
    if (doAcervo && (a.tipo === 'ler' || a.tipo === 'consultar')) {
      Object.assign(saida, { tipo: 'consultar', setor: doAcervo.setor, item: doAcervo.item });
    } else if (a.caminho) {
      const dono = atribuidor.projetoDe(a.caminho);
      if (dono) saida.arquivo = path.relative(dono.dir, a.caminho) || '.';
      if (dono && dono.pasta !== lugar) saida.projeto = dono.pasta;
      else if (!dono && atribuidor.naRaiz(a.caminho)) saida.arquivo = path.relative(raiz, a.caminho);
    }
    if (a.programa) saida.programa = a.programa;
    const carta = cartaDe(a);
    if (carta) saida.itemPlane = carta;
    acoes.push(saida);
  }
  // A carta reservada vence a inferida pelo comando (item 9); sessão viva sem reserva diz isso.
  const reserva = reservaDaSessao(reservas, { ia, id, cwd: bruta.cwd });
  const cartao = reserva?.carta ?? ultimo(cartaDe);

  return {
    id,
    ia,
    projeto: lugar,
    estado: estadoDoDroid(bruta, agora),
    desde: bruta.ultimoEm,
    cartao,
    reserva: reserva ? { carta: reserva.carta, desde: reserva.desde, validaAte: reserva.validaAte } : null,
    acoes: acoes.slice(-MAX_ACOES),
  };
}

// Cache por arquivo: o poll é de 5 s e o transcript só muda quando a sessão anda.
const memo = new Map();

async function lerComMemo(chave, { mtimeMs, size }, ler) {
  const visto = memo.get(chave);
  if (visto && visto.mtimeMs === mtimeMs && visto.size === size) return visto.valor;
  // Arquivo que sumiu ou ficou ilegível no meio da leitura vira "sem sessão", não 500 da rota inteira.
  const valor = await ler().catch(() => ({ ultimoEm: null, cwd: null, fimDeTurno: false, acoes: [] }));
  memo.set(chave, { mtimeMs, size, valor });
  return valor;
}

// Última carta vista por sessão: a cauda é curta (o Codex enche de screenshot)
// e a carta tocada há uma hora sai dela, mas a sessão continua nela até tocar outra.
const cartaVista = new Map();
const MAX_CARTAS_VISTAS = 256;

function lembrarCarta(chave, sessao) {
  if (sessao.reserva) return;
  if (!sessao.cartao) {
    sessao.cartao = cartaVista.get(chave) ?? null;
    return;
  }
  cartaVista.delete(chave);
  cartaVista.set(chave, sessao.cartao);
  if (cartaVista.size > MAX_CARTAS_VISTAS) cartaVista.delete(cartaVista.keys().next().value);
}

export async function lerSessoes({
  raizProc = '/proc',
  raizClaude = path.join(os.homedir(), '.claude', 'projects'),
  raizCodex = path.join(os.homedir(), '.codex', 'sessions'),
  raizCursor = path.join(os.homedir(), '.cursor', 'projects'),
  raiz = RAIZ,
  projetos = PROJETOS,
  acervo = fontesAcervo({ raiz }),
  agora = Date.now(),
  lerReservas = async () => (await new ReservasCarta().todas()).filter((r) => r.viva),
  lerAgentesHerdr = () => lerHerdr(),
} = {}) {
  const vivas = await iasVivas(raizProc);
  const desde = agora - JANELA_MS;
  const atribuidor = criarAtribuidor({ raiz, projetos });
  // Reservas ilegíveis não derrubam o Hangar: o droid fica com a carta inferida.
  const reservas = await lerReservas().catch(() => []);
  const contexto = { agora, raiz, atribuidor, acervo, reservas };
  // Lista branca do SIGLA-N citado em comando: as siglas do mesmo catálogo que atribui os projetos.
  const siglas = new Set(projetos.map((p) => p.sigla).filter(Boolean));
  const sessoes = [];
  const cwdDe = new Map();
  const guardar = (s, cwd) => { sessoes.push(s); cwdDe.set(s, cwd ? path.normalize(cwd) : null); };

  if (vivas.has('claude')) {
    for (const f of await recentes(raizClaude, desde, 2)) {
      const bruta = await lerComMemo(f.arquivo, f, async () => sessaoClaude(await lerCauda(f.arquivo), { siglas }));
      const s = projetar(bruta, { ...contexto, ia: 'claude', id: path.basename(f.arquivo, '.jsonl') });
      if (s) { lembrarCarta(f.arquivo, s); guardar(s, bruta.cwd); }
    }
  }
  if (vivas.has('codex')) {
    // A pasta é a do dia em que a sessão NASCEU (AAAA/MM/DD): uma sessão do app
    // desktop pode passar dias aberta, então só o mtime decide, nunca a data da pasta.
    const arquivos = await recentes(raizCodex, desde, 4);
    for (const f of arquivos) {
      const bruta = await lerComMemo(f.arquivo, f, async () => {
        // Primeira linha = session_meta; diz se é sub-sessão (o "guardian" que revisa comandos).
        const meta = await lerCabeca(f.arquivo).catch(() => null);
        return sessaoCodex([meta, ...await lerCauda(f.arquivo)].filter(Boolean), { raiz, siglas });
      });
      const id = path.basename(f.arquivo, '.jsonl').match(/[0-9a-f-]{36}$/)?.[0] ?? path.basename(f.arquivo, '.jsonl');
      const s = projetar(bruta, { ...contexto, ia: 'codex', id });
      if (s) { lembrarCarta(f.arquivo, s); guardar(s, bruta.cwd); }
    }
  }
  if (vivas.has('cursor')) {
    const exitlag = slugDoCaminho(path.join(raiz, 'Exitlag'));
    const conhecidos = [raiz, path.join(raiz, 'ProjetosPessoais'), path.join(raiz, 'ProjetosCompartilhados'),
      ...projetos.map((p) => path.join(raiz, p.area, p.pasta))];
    for (const f of await transcriptsCursor(raizCursor, desde)) {
      if (f.slug === exitlag || f.slug.startsWith(`${exitlag}-`)) continue;
      const bruta = await lerComMemo(f.arquivo, f, async () => {
        const { objetos, posicoes } = await lerCaudaPosicionada(f.arquivo);
        const ems = carimbar(f.arquivo, f, posicoes);
        return sessaoCursor(objetos.map((o, i) => ({ o, em: ems[i] })), { cwd: cwdDoSlug(f.slug, conhecidos), siglas });
      });
      // O mtime (do principal ou de um subagente) é o único relógio da sessão; não entra no memo.
      const s = projetar({ ...bruta, ultimoEm: new Date(f.ultimoMs).toISOString() }, { ...contexto, ia: 'cursor', id: f.id });
      if (s) { lembrarCarta(f.arquivo, s); guardar(s, bruta.cwd); }
    }
  }

  // Herdr parado ou ausente não derruba o Hangar: fica só o que os transcripts mostram.
  const herdr = await lerAgentesHerdr().catch(() => ({ ligado: false, agentes: [] }));
  juntarHerdr(sessoes, cwdDe, herdr, { atribuidor, agora, ias: IAS, outra: OUTRA });

  sessoes.sort((a, b) => a.ia.localeCompare(b.ia) || a.id.localeCompare(b.id));
  return {
    em: new Date(agora).toISOString(),
    ias: [...IAS, OUTRA].map((ia) => {
      const n = sessoes.filter((s) => s.ia === ia).length;
      return { id: ia, viva: vivas.has(ia) || sessoes.some((s) => s.ia === ia && s.herdr), sessoes: n };
    }),
    herdr: { ligado: herdr.ligado, agentes: herdr.agentes.length, ...(herdr.erro ? { erro: herdr.erro } : {}) },
    sessoes,
  };
}
