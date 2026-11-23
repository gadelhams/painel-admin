// Trava de diretório da orquestração. Quem espera desiste em 60 s; trava de processo morto é recuperada.
//
// "Morto" é outro processo, não outro número (PAINEL-68, processo-vivo.js): uma queda de energia
// com a trava segura deixava o `dono.json` com um pid que o boot seguinte podia dar a um daemon,
// e então todo `comTrava` (agendador, frota, reservas, mesa) esperava 60 s e desistia, para
// sempre, até alguém apagar a trava à mão.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { SISTEMA_PROC, marcaDoProcesso, pidVivo, registroVivo } from './processo-vivo.js';

let marcaCache = null;

export class TravaDisco {
  constructor(diretorio, { sistema = SISTEMA_PROC, processoVivo = pidVivo } = {}) {
    this.diretorio = diretorio;
    this.caminho = path.join(diretorio, '.trava');
    this.sistema = sistema;
    this.processoVivo = processoVivo;
  }

  async recuperar() {
    let info;
    try { info = await fs.stat(this.caminho); }
    catch (e) { if (e.code === 'ENOENT') return; throw e; }
    if (Date.now() - info.mtimeMs < 30_000) return;
    let dono;
    try { dono = JSON.parse(await fs.readFile(path.join(this.caminho, 'dono.json'), 'utf8')); }
    catch { dono = null; }
    if (Number.isInteger(dono?.pid)
      && await registroVivo(dono, { gravadoEm: Date.parse(dono.quando ?? ''), sistema: this.sistema, processoVivo: this.processoVivo })) return;
    const orfa = `${this.caminho}.orfa-${randomUUID()}`;
    try {
      await fs.rename(this.caminho, orfa);
      await fs.rm(orfa, { recursive: true });
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }

  // Boot e início deste processo não mudam: lidos uma vez por processo no /proc real. Só a marca
  // completa fica guardada; leitura que falhou tenta de novo na próxima trava.
  async marcaPropria() {
    const marca = this.sistema === SISTEMA_PROC && marcaCache ? marcaCache
      : await marcaDoProcesso(process.pid, this.sistema).catch(() => ({}));
    if (this.sistema === SISTEMA_PROC && marca.boot && marca.inicio) marcaCache = marca;
    return marca;
  }

  async segurar(acao) {
    await fs.mkdir(this.diretorio, { recursive: true });
    const TENTATIVAS = 3000;
    // Lida antes de criar a trava: o tempo dela segura é o mesmo de antes (só mkdir e um write).
    const marca = await this.marcaPropria();
    for (let i = 0; i < TENTATIVAS; i++) {
      try {
        await fs.mkdir(this.caminho);
        await fs.writeFile(path.join(this.caminho, 'dono.json'), JSON.stringify({ pid: process.pid, quando: new Date().toISOString(), ...marca }));
        break;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        await this.recuperar();
        if (i === TENTATIVAS - 1) throw new Error('trava da orquestração ocupada; intervenção necessária');
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    }
    try { return await acao(); }
    finally {
      await fs.unlink(path.join(this.caminho, 'dono.json'));
      await fs.rmdir(this.caminho);
    }
  }
}
