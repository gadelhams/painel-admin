// Trava de instância do agendador (vigília e zelador): só o processo com ORQ_AGENDADOR=true e o pid gravado em disco agenda. Não varre nem despacha.
//
// J52 (parecer de 31/10/2026): o smoke na 7787 usa o mesmo diretório de estado e o mesmo
// `.env`; com dois processos haveria dois agendadores. A flag mora só na unit systemd
// (`docs/operacao.md`), e mesmo com ela o arquivo `agendador.json` decide: dono vivo de outro
// processo recusa; dono morto ou arquivo ilegível é tomado, sob a trava global. A cada volta
// do relógio o dono do arquivo é conferido de novo; se não for este processo, não agenda.
// Quem não tomou no arranque tenta de novo de tempos em tempos (`tomarEVigiar`, B21): o
// agendador volta sozinho quando o dono antigo morre.
//
// "Vivo" é o MESMO processo, não o mesmo número (PAINEL-68, `processo-vivo.js`): o arquivo grava
// o boot e o início do processo, e outro boot ou outro início é dono morto.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { SISTEMA_PROC, marcaDoProcesso, pidVivo as vivo, registroVivo } from './processo-vivo.js';

export { SISTEMA_PROC };

export class InstanciaAgendador {
  // `sistema` lê o boot e o início do processo; os testes que injetam só `processoVivo` (sem
  // sistema) ficam no modo antigo, só pid.
  constructor({ diretorio, comTrava, habilitado, pid = process.pid, processoVivo = vivo, agora = Date.now,
    sistema = processoVivo === vivo ? SISTEMA_PROC : null }) {
    this.arquivo = path.join(diretorio, 'agendador.json');
    this.diretorio = diretorio;
    this.comTrava = comTrava;
    this.habilitado = habilitado === true;
    this.pid = pid;
    this.processoVivo = processoVivo;
    this.sistema = sistema;
    this.agora = agora;
    this.tomada = false;
    this.ultimaTentativa = null;
  }

  // PAINEL-61: a nave diz quando o play está ligado mas esta instância não agenda (e por quê).
  async situacao() {
    if (this.falhaAoLigar) return { agenda: false, motivo: `o agendador foi tomado mas não ligou: ${this.falhaAoLigar}; reinicie o serviço` };
    if (await this.podeAgendar()) return { agenda: true, motivo: null };
    if (this.tomada) {
      const dono = await this.lerDono();
      return { agenda: false, motivo: dono && !dono.ilegivel ? `outro processo (pid ${dono.pid}) tomou o arquivo do agendador; esta instância parou de agendar`
        : 'o arquivo do agendador sumiu ou ficou ilegível; esta instância parou de agendar (reinicie o serviço)' };
    }
    return { agenda: false, motivo: this.ultimaTentativa?.motivo ?? (this.habilitado ? 'a instância ainda não tentou tomar o agendador' : 'ORQ_AGENDADOR ausente: esta instância não agenda vigília nem zelador') };
  }

  async lerDono() {
    try {
      const d = JSON.parse(await fs.readFile(this.arquivo, 'utf8'));
      return Number.isInteger(d?.pid) && d.pid > 0 ? d : { ilegivel: true };
    } catch (e) { return e.code === 'ENOENT' ? null : { ilegivel: true }; }
  }

  // Devolve { agenda, motivo }. Sem a flag nem tenta: o arquivo de quem agenda fica intacto.
  async tomar() {
    try {
      const r = await this.tomarSemRegistro();
      this.ultimaTentativa = r;
      return r;
    } catch (e) {
      // W5: o arquivo pode ter sido gravado antes de a soltura da trava lançar. Sem `tomada`, a
      // vigia tenta de novo e retoma o próprio arquivo (pid igual), em vez de ficar presa.
      this.tomada = false;
      this.ultimaTentativa = { agenda: false, motivo: `a tentativa de tomar o agendador falhou: ${e.message}` };
      throw e;
    }
  }

  async tomarSemRegistro() {
    if (!this.habilitado) return { agenda: false, motivo: 'ORQ_AGENDADOR ausente: esta instância não agenda vigília nem zelador' };
    return this.comTrava(async () => {
      const dono = await this.lerDono();
      const boot = this.sistema ? await this.sistema.boot() : { id: null, em: null };
      const vivoDono = dono && !dono.ilegivel && dono.pid !== this.pid
        && (this.sistema ? await registroVivo(dono, { gravadoEm: Date.parse(dono.desde ?? ''), sistema: this.sistema, processoVivo: this.processoVivo, boot })
          : this.processoVivo(dono.pid));
      if (vivoDono) {
        this.tomada = false;
        return { agenda: false, motivo: `outra instância (pid ${dono.pid}) agenda desde ${dono.desde ?? '?'}` };
      }
      await fs.mkdir(this.diretorio, { recursive: true });
      const temporario = `${this.arquivo}.${randomUUID()}.tmp`;
      const marca = this.sistema ? await marcaDoProcesso(this.pid, this.sistema, boot) : {};
      const registro = { pid: this.pid, desde: new Date(this.agora()).toISOString(), ...marca };
      await fs.writeFile(temporario, JSON.stringify(registro), { flag: 'wx' });
      await fs.rename(temporario, this.arquivo);
      this.tomada = true;
      return { agenda: true, motivo: dono?.ilegivel ? 'arquivo do agendador ilegível foi tomado' : null };
    });
  }

  // Conferido em disco a cada volta: outro processo pode ter tomado o arquivo (pid morto aqui).
  async podeAgendar() {
    if (!this.habilitado || !this.tomada) return false;
    const dono = await this.lerDono();
    return Boolean(dono && !dono.ilegivel && dono.pid === this.pid);
  }

  // Toma agora ou tenta a cada `intervaloMs` até tomar; ao tomar, chama `aoTomar` uma vez.
  async tomarEVigiar(aoTomar, intervaloMs = 5 * 60_000) {
    let tentando = false;
    const tentar = async () => {
      if (tentando || this.tomada) return null;
      tentando = true;
      try {
        const r = await this.tomar();
        if (r.agenda) {
          this.pararVigia();
          // W4: falha ao ligar os laços não se confunde com falha ao tomar: vai a quem chamou e à tela.
          try { await aoTomar(r); }
          catch (e) { this.falhaAoLigar = e.message; e.aoLigar = true; throw e; }
        }
        return r;
      } finally { tentando = false; }
    };
    const r = await tentar().catch((e) => { if (e.aoLigar) throw e; return this.ultimaTentativa; });
    if (!r.agenda && this.habilitado) {
      this.vigia = setInterval(() => { tentar().catch(() => {}); }, intervaloMs);
      this.vigia.unref?.();
    }
    return r;
  }

  pararVigia() { if (this.vigia) clearInterval(this.vigia); this.vigia = null; }

  async soltar() {
    if (!this.tomada) return;
    const dono = await this.lerDono();
    if (dono?.pid === this.pid) await fs.rm(this.arquivo, { force: true });
    this.tomada = false;
  }
}
