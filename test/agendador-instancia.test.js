// PAINEL-68: o dono do agendador.json é o MESMO processo (boot + início), não só o mesmo pid.
// Depois do reinício de 17/11/2026 o pid gravado virou o tailscaled e o zelador ficou parado seis
// dias. Sem rede; o /proc é falso, menos no último teste, que lê o desta máquina.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TravaDisco } from '../orquestrador/trava.js';
import { InstanciaAgendador, SISTEMA_PROC } from '../orquestrador/agendador-instancia.js';

const BOOT = '2cb6caca-0000-4000-8000-000000000001';
const BOOT_EM = Date.parse('2026-11-17T12:07:19Z');

async function montar({ boot = BOOT, bootEm = BOOT_EM, inicios = {}, vivos = new Set() } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agendador-'));
  const comTrava = acao => new TravaDisco(dir).segurar(acao);
  const maquina = { boot, bootEm, inicios, vivos };
  const sistema = { boot: async () => ({ id: maquina.boot, em: maquina.bootEm }), inicio: async pid => maquina.inicios[pid] ?? null };
  const instancia = (pid, extra = {}) => new InstanciaAgendador({ diretorio: dir, comTrava, habilitado: true, pid,
    processoVivo: p => maquina.vivos.has(p), sistema, agora: () => Date.parse('2026-11-23T00:30:00Z'), ...extra });
  const arquivo = path.join(dir, 'agendador.json');
  return { dir, maquina, instancia, arquivo, gravar: d => fs.writeFile(arquivo, JSON.stringify(d)), ler: async () => JSON.parse(await fs.readFile(arquivo, 'utf8')) };
}

test('o caso de 17/11: arquivo antigo (só pid) de antes do boot, pid agora de outro programa vivo, é tomado', async () => {
  const { instancia, maquina, gravar, ler } = await montar({ inicios: { 1060: '6823', 1145: '9000' } });
  maquina.vivos.add(1060); // o tailscaled, do root: kill(0) dá EPERM e contava como vivo
  await gravar({ pid: 1060, desde: '2026-11-15T18:44:49.387Z' });
  const r = await instancia(1145).tomar();
  assert.deepEqual(r, { agenda: true, motivo: null });
  assert.deepEqual(await ler(), { pid: 1145, desde: '2026-11-23T00:30:00.000Z', boot: BOOT, inicio: '9000' });
});

test('arquivo antigo escrito neste boot continua valendo pelo pid: a folga do relógio não toma o dono vivo', async () => {
  const { instancia, maquina, gravar } = await montar({ inicios: { 1145: '9000' } });
  maquina.vivos.add(2000);
  // Dois minutos antes do boot medido: dentro da folga de 10 min (NTP acertando o relógio).
  await gravar({ pid: 2000, desde: new Date(BOOT_EM - 2 * 60_000).toISOString() });
  assert.match((await instancia(1145).tomar()).motivo, /outra instância \(pid 2000\)/);
  maquina.vivos.delete(2000);
  assert.equal((await instancia(1145).tomar()).agenda, true, 'morto, é tomado como antes');
});

test('formato novo: outro boot é dono morto, mesmo com pid vivo e início igual', async () => {
  const { instancia, maquina, gravar } = await montar({ inicios: { 3000: '500', 1145: '9000' } });
  maquina.vivos.add(3000);
  await gravar({ pid: 3000, desde: '2026-11-20T10:00:00Z', boot: 'outro-boot', inicio: '500' });
  assert.equal((await instancia(1145).tomar()).agenda, true);
});

test('formato novo, mesmo boot: início diferente é pid reaproveitado (morto); início igual é o dono (vivo)', async () => {
  const { instancia, maquina, gravar } = await montar({ inicios: { 3000: '777', 1145: '9000' } });
  maquina.vivos.add(3000);
  await gravar({ pid: 3000, desde: '2026-11-20T10:00:00Z', boot: BOOT, inicio: '777' });
  assert.match((await instancia(1145).tomar()).motivo, /outra instância \(pid 3000\)/);
  maquina.inicios[3000] = '778';
  await gravar({ pid: 3000, desde: '2026-11-20T10:00:00Z', boot: BOOT, inicio: '777' });
  assert.equal((await instancia(1145).tomar()).agenda, true);
});

test('sem /proc legível vale só o pid, como antes: na dúvida ninguém toma o dono que pode estar vivo', async () => {
  const { instancia, maquina, gravar, ler } = await montar({ boot: null, bootEm: null });
  maquina.vivos.add(1060);
  await gravar({ pid: 1060, desde: '2026-11-15T18:44:49.387Z' });
  assert.match((await instancia(1145).tomar()).motivo, /outra instância \(pid 1060\)/);
  // Formato novo com início gravado mas início ilegível agora: o kill(0) decide.
  await gravar({ pid: 1060, desde: '2026-11-20T10:00:00Z', boot: BOOT, inicio: '6823' });
  assert.match((await instancia(1145).tomar()).motivo, /outra instância/);
  maquina.vivos.delete(1060);
  assert.equal((await instancia(1145).tomar()).agenda, true);
  assert.deepEqual(await ler(), { pid: 1145, desde: '2026-11-23T00:30:00.000Z' }, 'sem /proc o registro não inventa boot nem início');
});

test('quem toma passa a agendar e o outro, conferindo a cada volta, para', async () => {
  const { instancia, maquina } = await montar({ inicios: { 111: '1', 222: '2' } });
  maquina.vivos.add(111).add(222);
  const a = instancia(111);
  const b = instancia(222);
  assert.equal((await a.tomar()).agenda, true);
  assert.equal((await b.tomar()).agenda, false);
  assert.equal(await a.podeAgendar(), true);
  maquina.inicios[111] = '99'; // o 111 morreu e o número foi reaproveitado
  assert.equal((await b.tomar()).agenda, true);
  assert.deepEqual([await a.podeAgendar(), await b.podeAgendar()], [false, true]);
});

test('o leitor real de /proc desta máquina dá boot e início deste processo', async () => {
  const boot = await SISTEMA_PROC.boot();
  assert.match(boot.id ?? '', /^[0-9a-f-]{36}$/);
  assert.ok(boot.em > Date.parse('2020-01-01') && boot.em < Date.now());
  const proprio = await SISTEMA_PROC.inicio(process.pid);
  assert.match(proprio ?? '', /^\d+$/);
  // É o início em ticks desde o boot (campo 22), não outro número do stat: cabe no uptime (CLK_TCK
  // ≤ 1000) e um filho lançado agora começou depois deste processo.
  const uptime = Number((await fs.readFile('/proc/uptime', 'utf8')).split(' ')[0]);
  assert.ok(Number(proprio) > 0 && Number(proprio) <= uptime * 1000, `${proprio} ticks não cabem em ${uptime} s de uptime`);
  const { spawn } = await import('node:child_process');
  const filho = spawn('sleep', ['5']);
  try {
    await new Promise(r => setTimeout(r, 50));
    assert.ok(Number(await SISTEMA_PROC.inicio(filho.pid)) >= Number(proprio));
  } finally { filho.kill(); }
});

test('a montagem real (sem processoVivo injetado) confere boot e início; quem injeta só o pid fica no modo antigo', () => {
  const comTrava = acao => acao();
  assert.equal(new InstanciaAgendador({ diretorio: os.tmpdir(), comTrava, habilitado: true }).sistema, SISTEMA_PROC);
  assert.equal(new InstanciaAgendador({ diretorio: os.tmpdir(), comTrava, habilitado: true, processoVivo: () => true }).sistema, null);
});
