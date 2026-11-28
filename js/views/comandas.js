// ═══════════════════════════════════════════════════════════════════════════
// ATENDIMENTOS (COMANDAS)
// Registrar o que foi feito, para quem, por quem e como foi pago. Ao fechar,
// a comanda joga a entrada no caixa e dá baixa nos insumos da ficha técnica.
// ═══════════════════════════════════════════════════════════════════════════

import * as db from '../db.js';
import { ico, estrela, esc, fmt, hoje, avisar, abrirModal, confirmar, vazio, chave, uid,
         precoTexto, retrato, dataLocal, primeiroNome } from '../ui.js';
import { FORMAS_PAGAMENTO, ehCortesia } from '../pricing.js';
import { resumo, taxaDe, premissas, pacoteDoServico, pacotesDe } from '../metricas.js';

let filtro = { periodo: 'hoje', de: hoje(), ate: hoje(), profissional: '', status: '' };

/** Quem de fato atende clientes — quem só administra fica de fora. */
const atendentes = () =>
  db.estado.profissionais.filter((p) => p.atende !== false && p.ativo !== false);

/**
 * A Laura faz cabelo, a Julia faz unha. Cada serviço já sabe de quem é, e cada
 * profissional já sabe o que faz — então dá para cruzar os dois e nunca mostrar
 * à Laura uma lista cheia de esmaltação.
 */
export function fazEsseServico(prof, servico) {
  if (!prof || !servico) return true;
  const tipo = servico.profissional || 'unhas';
  return tipo === 'ambos' || prof.funcao === 'ambos' || prof.funcao === tipo;
}

const servicosDe = (profId, catalogo) => {
  const prof = db.estado.profissionais.find((p) => p.id === profId);
  const dela = catalogo.filter((s) => fazEsseServico(prof, s));
  // Sem nada para ela, é melhor mostrar tudo do que uma lista vazia.
  return dela.length ? dela : catalogo;
};

function intervalo() {
  const d = new Date();
  if (filtro.periodo === 'hoje') return { de: hoje(), ate: hoje() };
  if (filtro.periodo === 'semana') {
    const ini = new Date(d); ini.setDate(d.getDate() - 6);
    return { de: dataLocal(ini), ate: hoje() };
  }
  // O mês inteiro, não só até hoje: atendimento lançado com data à frente
  // ficava invisível em todos os períodos — foi assim que um valor apareceu
  // no faturamento sem existir tela que o mostrasse.
  if (filtro.periodo === 'mes') {
    const fim = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    return { de: hoje().slice(0, 8) + '01',
             ate: `${fim.getFullYear()}-${String(fim.getMonth() + 1).padStart(2, '0')}-${String(fim.getDate()).padStart(2, '0')}` };
  }
  // "Tudo" existe para o atendimento que ficou fora da janela não virar um
  // valor fantasma: aparecia no faturamento e não havia tela que o mostrasse.
  if (filtro.periodo === 'tudo') return { de: '0000-01-01', ate: '9999-12-31' };
  return { de: filtro.de, ate: filtro.ate };
}

export function render(raiz) {
  const { de, ate } = intervalo();
  const lista = db.estado.comandas.filter((c) =>
    c.data >= de && c.data <= ate
    && (!filtro.profissional || c.profissional_id === filtro.profissional)
    && (!filtro.status || c.status === filtro.status));

  const fechadas = lista.filter((c) => c.status === 'fechada');
  const abertas = lista.filter((c) => c.status === 'aberta');
  const r = resumo(fechadas);

  raiz.innerHTML = `
    <div class="flex envolve mb" style="gap:8px">
      <div class="pilulas crescer">
        ${[['hoje', 'Hoje'], ['semana', '7 dias'], ['mes', 'Este mês'], ['tudo', 'Tudo'], ['custom', 'Escolher']]
          .map(([id, t]) => `<button class="pilula ${filtro.periodo === id ? 'ativa' : ''}" data-per="${id}">${t}</button>`).join('')}
      </div>
      <select id="f-prof" style="width:auto;min-width:150px">
        <option value="">Todas as profissionais</option>
        ${atendentes().map((p) => `<option value="${p.id}" ${filtro.profissional === p.id ? 'selected' : ''}>${esc(p.nome)}</option>`).join('')}
      </select>
    </div>

    ${filtro.periodo === 'custom' ? `
      <div class="linha-campos mb" style="max-width:420px">
        <label class="campo"><span>De</span><input type="date" id="f-de" value="${de}"></label>
        <label class="campo"><span>Até</span><input type="date" id="f-ate" value="${ate}"></label>
      </div>` : ''}

    ${(() => {
      const fora = db.estado.comandas.length - lista.length;
      return fora > 0 && filtro.periodo !== 'tudo' ? `
        <div class="aviso mb">${ico('info')}<div>
          Há <strong>${fora}</strong> atendimento(s) fora deste período.
          <button class="btn btn-sm mt" id="ver-tudo">Ver todos</button></div></div>` : '';
    })()}

    <div class="grade c4 mb">
      <div class="kpi destaque"><div class="rotulo">Faturado</div>
        <div class="valor">${fmt.brlCurto(r.bruto)}</div>
        <div class="nota">${r.atendimentos} atendimento${r.atendimentos === 1 ? '' : 's'}</div></div>
      <div class="kpi"><div class="rotulo">Ticket médio</div>
        <div class="valor">${fmt.brlCurto(r.ticket)}</div></div>
      <div class="kpi"><div class="rotulo">Sobra do período</div>
        <div class="valor ${r.resultado < 0 ? 'erro-c' : ''}">${fmt.brlCurto(r.resultado)}</div>
        <div class="nota">depois de taxa, imposto, material e custo fixo</div></div>
      <div class="kpi"><div class="rotulo">Horas na cadeira</div>
        <div class="valor">${fmt.horas(r.tempo)}</div>
        <div class="nota">${r.porHora ? fmt.brl(r.porHora) + '/h líquido' : '—'}</div></div>
    </div>

    ${abertas.length ? `
      <div class="cartao mb" style="border-color:var(--alerta)">
        <div class="cartao-cabeca">${ico('relogio')}<h3 style="color:var(--alerta)">Comandas em aberto (${abertas.length})</h3></div>
        ${linhasComanda(abertas)}
      </div>` : ''}

    <div class="cartao">
      <div class="cartao-cabeca">
        <h3>Atendimentos</h3>
        <button class="btn btn-primario btn-sm" id="nova">${ico('mais')}Novo</button>
      </div>
      ${fechadas.length ? linhasComanda(fechadas)
        : vazio('Nenhum atendimento fechado neste período.',
                '<button class="btn btn-primario" id="nova2">Registrar o primeiro</button>')}
    </div>`;

  raiz.querySelectorAll('[data-per]').forEach((b) => b.onclick = () => {
    filtro.periodo = b.dataset.per; render(raiz);
  });
  raiz.querySelector('#ver-tudo')?.addEventListener('click', () => {
    filtro.periodo = 'tudo'; render(raiz);
  });
  raiz.querySelector('#f-prof').onchange = (e) => { filtro.profissional = e.target.value; render(raiz); };
  raiz.querySelector('#f-de')?.addEventListener('change', (e) => { filtro.de = e.target.value; render(raiz); });
  raiz.querySelector('#f-ate')?.addEventListener('change', (e) => { filtro.ate = e.target.value; render(raiz); });
  raiz.querySelector('#nova').onclick = () => abrirComanda();
  raiz.querySelector('#nova2')?.addEventListener('click', () => abrirComanda());
  raiz.querySelectorAll('[data-comanda]').forEach((el) =>
    el.onclick = () => abrirComanda(el.dataset.comanda));
}

function linhasComanda(lista) {
  const profs = new Map(db.estado.profissionais.map((p) => [p.id, p]));
  return `<div class="tabela-wrap"><table><thead><tr>
      <th>Data</th><th>Cliente</th><th>Serviços</th><th>Profissional</th>
      <th>Pgto</th><th class="n">Total</th><th></th>
    </tr></thead><tbody>
    ${lista.map((c) => {
      const itens = db.estado.comanda_itens.filter((i) => i.comanda_id === c.id);
      const nomes = itens.map((i) => i.nome).join(', ');
      const forma = FORMAS_PAGAMENTO.find((f) => f.id === c.forma_pagamento);
      return `<tr data-comanda="${c.id}" style="cursor:pointer">
        <td class="num">${fmt.dataCurta(c.data)}</td>
        <td><strong>${esc(c.cliente_nome || 'Sem cadastro')}</strong></td>
        <td class="t2 pequeno truncar" style="max-width:280px" title="${esc(nomes)}">${esc(nomes) || '—'}</td>
        <td class="pequeno">${(() => { const p = profs.get(c.profissional_id); return p
          ? `<span class="flex" style="gap:7px">${retrato(p, { tam: 24 })}${esc(p.nome)}</span>`
          : '—'; })()}</td>
        <td class="pequeno t2">${forma ? esc(forma.nome) : (c.status === 'aberta' ? '<span class="selo alerta">aberta</span>' : '—')}</td>
        <td class="n"><strong>${fmt.brl(c.total)}</strong></td>
        <td style="width:30px">${ico('editar')}</td>
      </tr>`;
    }).join('')}
  </tbody></table></div>`;
}

// ─── Modal da comanda ──────────────────────────────────────────────────────
/**
 * `inicial` vem da agenda: a cliente chegou e o atendimento já começa
 * preenchido com quem, quando e o que ela marcou.
 */
export function abrirComanda(id, inicial) {
  const existente = id ? db.estado.comandas.find((c) => c.id === id) : null;
  const c = existente
    ? { ...existente }
    // O id pode vir de fora: a agenda cria o elo antes de abrir a comanda, para
    // o horário concluído saber depois em qual atendimento virou.
    : { id: inicial?.id || uid(), data: inicial?.data || hoje(), status: 'aberta', desconto: 0,
        cliente_nome: inicial?.cliente_nome || null,
        cliente_id: inicial?.cliente_id || null,
        // Em branco de propósito. Vir com alguém já escolhido faz a comanda
        // inteira ser lançada no nome errado quando ninguém repara no campo.
        profissional_id: inicial?.profissional_id || null };

  let itens = existente
    ? db.estado.comanda_itens.filter((i) => i.comanda_id === id).map((i) => ({ ...i }))
    : [];

  // A agenda manda uma lista: uma ida ao studio pode ter tido manicure e corte,
  // e os dois entram na mesma comanda.
  if (!existente) {
    // O que o horário trouxe: serviço e, quando houve, o valor combinado na
    // hora de marcar.
    const marcados = Array.isArray(inicial?.marcados) && inicial.marcados.length
      ? inicial.marcados
      : (inicial?.servico_ids || [inicial?.servico_id].filter(Boolean))
          .map((servico_id) => ({ servico_id, valor: null }));

    for (const { servico_id: id, valor: combinado, usar_pacote, pacote_id: pacoteEscolhido } of marcados) {
      const s = db.estado.servicos.find((x) => x.id === id);
      if (!s) continue;
      // Valor combinado no agendamento manda sobre a tabela — e, tendo valor
      // combinado, não há mais o que confirmar: já foi confirmado na cadeira.
      const temCombinado = combinado != null && Number(combinado) >= 0
                           && Number(combinado) !== (Number(s.preco) || 0);
      const item = { id: uid(), comanda_id: c.id, servico_id: s.id, nome: s.nome,
                     tipo: s.tipo || 'servico', qtd: 1,
                     valor: temCombinado ? Number(combinado) : (Number(s.preco) || 0),
                     custo: Number(s.custo) || 0, tempo: Number(s.tempo) || 0,
                     confirmar_valor: !temCombinado && s.preco_tipo && s.preco_tipo !== 'fixo' };
      // O que foi decidido no cartão do horário manda: "cobrar à parte" não
      // desconta nem que haja pacote; "sai do pacote X" desconta de X mesmo
      // que o serviço seja outro. Sem decisão, vale o automático de sempre:
      // ela chegou para uma sessão que já pagou, a comanda abre descontada.
      let pac = null;
      if (usar_pacote === false) pac = null;
      else if (usar_pacote === true && c.cliente_id) {
        const dela = pacotesDe(c.cliente_id).filter((p) => p.valido);
        pac = dela.find((p) => p.id === pacoteEscolhido) || dela.find((p) => p.restam > 0) || null;
      } else {
        pac = c.cliente_id ? pacoteDoServico(c.cliente_id, s.id) : null;
      }
      const jaNesta = pac ? itens.filter((i) => i.pacote_id === pac.id).length : 0;
      if (pac && pac.restam > jaNesta) {
        item.pacote_id = pac.id; item.valor = 0; item.confirmar_valor = false;
      }
      itens.push(item);
    }
  }

  const catalogo = db.estado.servicos.filter((s) => s.ativo !== false);
  const fechada = c.status === 'fechada';

  /**
   * Qual cliente é esta, pelo nome digitado.
   *
   * Exato primeiro. Depois, começo do nome: quem digita "Maria" com uma só
   * Maria Silva cadastrada está falando dela — e era isso que fazia o sistema
   * não achar o pacote e ainda criar uma segunda ficha na hora de gravar.
   * Com mais de uma parecida, não adivinha: a tela pede o nome exato.
   *
   * A MESMA conta vale para a tela e para a gravação. Duas regras diferentes
   * era o que criava cliente repetida.
   */
  const acharCliente = (nome) => {
    const k = chave(String(nome || '').trim());
    if (!k) return null;
    const exata = db.estado.clientes.find((x) => chave(x.nome) === k);
    if (exata) return exata;
    if (k.length < 3) return null;
    const comecam = db.estado.clientes.filter((x) => chave(x.nome).startsWith(k));
    return comecam.length === 1 ? comecam[0] : null;
  };

  const fechar = abrirModal({
    largo: true,
    titulo: existente ? 'Atendimento' : 'Novo atendimento',
    corpo: `
      <div class="linha-campos">
        <label class="campo"><span>Cliente</span>
          <input id="cli" list="lista-clientes" value="${esc(c.cliente_nome || '')}"
                 placeholder="Nome da cliente" autocomplete="off">
          <datalist id="lista-clientes">
            ${db.estado.clientes.map((x) => `<option value="${esc(x.nome)}">`).join('')}
          </datalist>
        </label>
        <label class="campo"><span>Profissional</span>
          <select id="prof">
            <option value="">Escolha quem atendeu…</option>
            ${atendentes().map((p) =>
              `<option value="${p.id}" ${c.profissional_id === p.id ? 'selected' : ''}>${esc(p.nome)}</option>`).join('')}
          </select>
        </label>
        <label class="campo"><span>Data</span>
          <input type="date" id="data" value="${c.data}"></label>
      </div>

      <div class="regua mb">${estrela()}</div>

      <div class="flex mb" style="gap:8px">
        <select id="add-serv" class="crescer">
          <option value="">Adicionar serviço…</option>
          ${agrupado(servicosDe(c.profissional_id, catalogo))}
        </select>
        <button class="btn btn-sm" id="add-livre">${ico('mais')}Avulso</button>
      </div>

      <div id="pacotes-aviso"></div>
      <div id="itens"></div>

      <div class="regua mt mb">${estrela()}</div>

      <div class="linha-campos">
        <label class="campo"><span>Desconto (R$)</span>
          <input type="number" id="desc" min="0" step="0.01" value="${Number(c.desconto) || 0}"></label>
        <label class="campo"><span>Observações</span>
          <input type="text" id="obs" value="${esc(c.observacoes || '')}" placeholder="Ex.: alergia, preferência de cor"></label>
      </div>

      <div class="campo"><span>Forma de pagamento</span>
        <div class="pilulas" id="pgto">
          ${FORMAS_PAGAMENTO.map((f) =>
            `<button type="button" class="pilula ${c.forma_pagamento === f.id ? 'ativa' : ''}" data-pg="${f.id}">${f.nome}</button>`).join('')}
        </div>
      </div>

      <div id="totais"></div>`,

    acoes: existente
      ? [
          { texto: ico('lixo') + ' Excluir', classe: 'btn-perigo', onClick: async (f) => {
              if (await confirmar('Excluir atendimento?',
                    'A entrada no caixa também é removida. O estoque baixado não volta automaticamente.')) {
                await excluirComanda(c.id); f();
              }
            } },
          { texto: 'Salvar', classe: 'btn-fantasma', onClick: (f) => guardar(false, f) },
          ...(fechada ? [] : [{ texto: 'Fechar comanda', classe: 'btn-primario', onClick: (f) => guardar(true, f) }]),
        ]
      : [
          { texto: 'Deixar em aberto', classe: 'btn-fantasma', onClick: (f) => guardar(false, f) },
          { texto: 'Fechar comanda', classe: 'btn-primario', onClick: (f) => guardar(true, f) },
        ],

    aoAbrir: (veu) => {
      const $ = (s) => veu.querySelector(s);

      const pintarItens = () => {
        const alvo = $('#itens');
        if (!itens.length) {
          alvo.innerHTML = `<div class="aviso">${ico('info')}<div>Adicione ao menos um serviço.</div></div>`;
        } else {
          alvo.innerHTML = `<div class="tabela-wrap"><table><thead><tr>
              <th>Serviço</th><th style="width:74px">Qtd</th><th style="width:110px" class="n">Valor</th>
              <th class="n" style="width:96px">Subtotal</th><th style="width:34px"></th>
            </tr></thead><tbody>
            ${itens.map((it, i) => {
              const pac = it.pacote_id ? db.estado.pacotes.find((x) => x.id === it.pacote_id) : null;
              // Todos os pacotes utilizáveis dela, sempre, em botão de verdade.
              //
              // Antes isto era um link de 12px que só aparecia quando o pacote
              // batia com o serviço daquela linha — e, quando não batia, virava
              // um segundo toque ("descontar de um pacote dela…") para abrir uma
              // lista. Três estados, letra miúda, dentro de uma célula de tabela
              // que rola de lado no celular. A Laura desistiu e foi anotar os
              // pacotes nas notas do telefone.
              //
              // Agora é um botão por pacote dela, do tamanho de um dedo, na
              // linha do serviço. Sem passo intermediário e sem precisar que o
              // serviço da comanda seja o mesmo com que o pacote foi cadastrado
              // — que quase nunca é: o pacote de terapia inclui a escova.
              const usaveis = it.pacote_id ? [] : pacotesUsaveis();
              return `<tr>
              <td>${esc(it.nome)}${it.tipo === 'adicional' ? ' <span class="selo">adicional</span>' : ''}${
                it.confirmar_valor ? ' <span class="selo alerta" title="o valor deste serviço varia">confirmar valor</span>' : ''}
                ${pac ? `<div class="item-pacote">
                  <span class="selo ok">sai do pacote${pac.servico_nome ? ' · ' + esc(pac.servico_nome) : ''}</span>
                  <button type="button" class="pilula" data-cobrar="${i}">cobrar à parte</button></div>` : ''}
                ${usaveis.map((p) => `<div class="item-pacote">
                  <button type="button" class="pilula pilula-pacote" data-usar="${i}" data-pac="${esc(p.id)}">
                    ${ico('check')} Descontar do pacote<span class="t3"> · ${esc(p.servico_nome)} (${p.sobram} de ${p.total})</span>
                  </button></div>`).join('')}</td>
              <td><input type="number" min="1" step="1" value="${it.qtd}" data-i="${i}" data-campo="qtd"></td>
              <td><input type="number" min="0" step="0.01" value="${it.valor}" data-i="${i}" data-campo="valor" style="text-align:right"></td>
              <td class="n num">${fmt.brl(it.valor * it.qtd)}</td>
              <td><button class="btn-icone" data-remover="${i}" title="Remover">${ico('fechar')}</button></td>
            </tr>`; }).join('')}
          </tbody></table></div>`;
        }

        alvo.querySelectorAll('input[data-campo]').forEach((inp) => {
          inp.onchange = () => {
            itens[+inp.dataset.i][inp.dataset.campo] = Number(inp.value) || 0;
            pintarItens(); pintarTotais();
          };
        });
        alvo.querySelectorAll('[data-remover]').forEach((b) => {
          b.onclick = () => { itens.splice(+b.dataset.remover, 1); pintarItens(); pintarTotais(); };
        });
        alvo.querySelectorAll('[data-cobrar]').forEach((b) => {
          b.onclick = () => { cobrarAParte(itens[+b.dataset.cobrar]); pintarItens(); pintarTotais(); };
        });
        alvo.querySelectorAll('[data-usar]').forEach((b) => {
          b.onclick = () => {
            const p = pacotesUsaveis().find((x) => x.id === b.dataset.pac);
            if (!p) return avisar('Este pacote não tem mais sessão sobrando', 'erro');
            usarPacote(itens[+b.dataset.usar], p);
            pintarItens(); pintarTotais(); pintarCliente();
          };
        });
      };

      const pintarTotais = () => {
        const bruto = itens.reduce((s, i) => s + i.valor * i.qtd, 0);
        const desconto = Number($('#desc').value) || 0;
        // Cortesia: os serviços continuam valendo o que valem — é o que a
        // cliente ganhou, e é o que o relatório precisa saber. O que vai a
        // zero é o que se cobra dela.
        const cortesia = ehCortesia(veu.querySelector('.pilula.ativa')?.dataset.pg);
        const total = cortesia ? 0 : Math.max(0, bruto - desconto);
        const custo = itens.reduce((s, i) => s + (Number(i.custo) || 0) * i.qtd, 0);
        const tempo = itens.reduce((s, i) => s + (Number(i.tempo) || 0) * i.qtd, 0);
        const p = premissas();
        const forma = veu.querySelector('.pilula.ativa')?.dataset.pg;
        const taxa = total * taxaDe(forma, p);
        const imposto = total * Number(p.imposto || 0);

        $('#totais').innerHTML = `
          <div class="cartao" style="background:var(--fundo);padding:14px">
            <div class="flex-entre"><span class="t2">Serviços</span><span class="num">${fmt.brl(bruto)}</span></div>
            ${cortesia ? `<div class="flex-entre"><span class="t2">Cortesia</span>
              <span class="num erro-c">− ${fmt.brl(bruto)}</span></div>`
            : desconto ? `<div class="flex-entre"><span class="t2">Desconto</span><span class="num erro-c">− ${fmt.brl(desconto)}</span></div>` : ''}
            <div class="flex-entre" style="margin:8px 0;padding-top:8px;border-top:1px solid var(--linha)">
              <strong style="font-size:17px">Total a cobrar</strong>
              <strong class="display num" style="font-size:24px">${fmt.brl(total)}</strong>
            </div>
            ${cortesia ? `<div class="aviso ok" style="margin:8px 0">${ico('check')}<div>
              Nada a cobrar. O atendimento fica registrado, os materiais saem do
              estoque, e nada entra no caixa.</div></div>` : ''}
            <div class="pequeno t3">
              ${forma ? `Taxa ${fmt.brl(taxa)} · ` : ''}Imposto ${fmt.brl(imposto)} ·
              Material ${fmt.brl(custo)} · ${fmt.horas(tempo)} de cadeira
            </div>
          </div>`;
      };

      // ── Pacote ─────────────────────────────────────────────────────────
      /** A cliente desta comanda, achada pelo nome digitado ou pelo cadastro. */
      const clienteDaVez = () => acharCliente($('#cli').value)
        || (c.cliente_id ? db.estado.clientes.find((x) => x.id === c.cliente_id) : null);

      /**
       * Ainda cabe sessão neste pacote, contando o que esta comanda já pegou?
       *
       * `restam` já desconta os itens gravados — inclusive os desta comanda, se
       * ela é uma comanda antiga sendo corrigida. Por isso os itens dela voltam
       * para a conta antes de descontar o que está na tela agora: sem isso,
       * abrir e salvar de novo comeria uma sessão a cada vez.
       */
      const sobramDoPacote = (p) => {
        const gravados = db.estado.comanda_itens
          .filter((i) => i.comanda_id === c.id && i.pacote_id === p.id)
          .reduce((s, i) => s + Math.max(1, Number(i.qtd) || 1), 0);
        const naTela = itens
          .filter((i) => i.pacote_id === p.id)
          .reduce((s, i) => s + Math.max(1, Number(i.qtd) || 1), 0);
        return p.restam + gravados - naTela;
      };

      /** Os pacotes dela, com o que ainda sobra contando esta comanda. */
      const pacotesDaCliente = () => {
        const cli = clienteDaVez();
        if (!cli) return [];
        return pacotesDe(cli.id).map((p) => ({ ...p, sobram: sobramDoPacote(p) }));
      };

      /** Os que dá para usar agora: válidos e com sessão sobrando. */
      const pacotesUsaveis = () => pacotesDaCliente().filter((p) => p.valido && p.sobram > 0);

      /** O pacote que cobre este item, se ainda houver sessão nele. */
      const pacoteParaItem = (it) =>
        (it.servico_id ? pacotesUsaveis().find((p) => p.servico_id === it.servico_id) : null) || null;

      /** Desconta este item de um pacote — mesmo que seja de outro serviço. */
      const usarPacote = (it, p) => {
        it.pacote_id = p.id;
        it.valor = 0;
        avisar(`Sessão do pacote — sobram ${p.sobram - 1} depois desta`);
      };

      /** Volta a cobrar: o item sai do pacote e recupera o preço da tabela. */
      const cobrarAParte = (it) => {
        const s = catalogo.find((x) => x.id === it.servico_id);
        it.pacote_id = null;
        it.valor = Number(s?.preco) || 0;
        avisar('Este serviço volta a ser cobrado');
      };

      /** Serviço recém-adicionado já entra descontado, se houver pacote. */
      const aplicarPacote = (it) => {
        const p = pacoteParaItem(it);
        if (p) { it.pacote_id = p.id; it.valor = 0; }
        return p;
      };

      // Trocou a profissional: a lista de serviços acompanha.
      $('#prof').onchange = () => {
        const sel = $('#add-serv');
        sel.innerHTML = '<option value="">Adicionar serviço…</option>'
                      + agrupado(servicosDe($('#prof').value, catalogo));
      };

      $('#add-serv').onchange = (e) => {
        const s = catalogo.find((x) => x.id === e.target.value);
        e.target.value = '';
        if (!s) return;
        const ja = itens.find((i) => i.servico_id === s.id && !i.pacote_id);
        let doPacote = null;
        if (ja) ja.qtd++;
        else {
          const novo = { id: uid(), comanda_id: c.id, servico_id: s.id, nome: s.nome,
                         tipo: s.tipo || 'servico', qtd: 1, valor: Number(s.preco) || 0,
                         custo: Number(s.custo) || 0, tempo: Number(s.tempo) || 0,
                         confirmar_valor: s.preco_tipo && s.preco_tipo !== 'fixo' };
          // Ela já pagou por este serviço: entrar cobrando de novo é o erro que
          // ninguém percebe na hora — some do valor, não da tela.
          doPacote = aplicarPacote(novo);
          if (doPacote) novo.confirmar_valor = false;
          itens.push(novo);
        }
        pintarItens(); pintarTotais();
        if (doPacote) avisar(`Descontado do pacote — sobram ${doPacote.sobram - 1}`);
        else if (s.preco_tipo === 'avaliacao') avisar('Serviço sob avaliação — informe o valor combinado');
        else if (s.preco_tipo === 'a_partir') avisar('Valor inicial — ajuste conforme o atendimento');
      };

      $('#add-livre').onclick = () => {
        itens.push({ id: uid(), comanda_id: c.id, servico_id: null, nome: 'Serviço avulso',
                     tipo: 'servico', qtd: 1, valor: 0, custo: 0, tempo: 0 });
        pintarItens(); pintarTotais();
        const ultima = veu.querySelectorAll('#itens tbody tr');
        ultima[ultima.length - 1]?.querySelector('input')?.focus();
      };

      /**
       * O que o sistema reconheceu desta cliente — sempre, mesmo quando é nada.
       *
       * Antes só aparecia alguma coisa quando havia pacote ativo. Quando não
       * havia, a tela ficava muda: a Laura cadastrou o pacote, abriu a comanda
       * e não viu opção nenhuma de descontar — sem jeito de saber se o pacote
       * não existia, se a cliente não tinha sido reconhecida, ou se o sistema
       * é que não sabia fazer aquilo. Silêncio não é resposta.
       */
      const pintarCliente = () => {
        const nome = $('#cli').value.trim();
        const cli = clienteDaVez();
        const alvo = $('#pacotes-aviso');
        if (!nome) { alvo.innerHTML = ''; return; }

        if (!cli) {
          alvo.innerHTML = `<div class="aviso mb">${ico('mais')}<div>
            <strong>Cliente nova.</strong> A ficha é criada ao fechar o atendimento.
            Se ela já é de casa, escolha o nome exato na lista do campo acima — é
            pelo nome que encontro os pacotes dela.</div></div>`;
          return;
        }

        const todos = pacotesDaCliente();
        const usaveis = todos.filter((p) => p.valido && p.sobram > 0);
        if (usaveis.length) {
          alvo.innerHTML = `<div class="aviso ok mb">${ico('check')}<div>
            <strong>${esc(primeiroNome(cli.nome))}</strong> tem pacote:
            ${usaveis.map((p) => `${esc(p.servico_nome)} (${p.sobram} de ${p.total})`).join(' · ')}.
            Cada serviço da lista abaixo tem o botão verde
            <strong>Descontar do pacote</strong>.</div></div>`;
          return;
        }

        // Tem ficha, mas nenhum pacote utilizável: dizer POR QUÊ.
        const gastos = todos.filter((p) => p.ativo !== false && !p.vencido && p.sobram <= 0);
        const vencidos = todos.filter((p) => p.vencido);
        const motivo = gastos.length ? `O pacote dela já foi todo usado (${gastos[0].total} de ${gastos[0].total}).`
          : vencidos.length ? `O pacote dela venceu em ${fmt.data(vencidos[0].validade)}.`
          : 'Ela ainda não tem pacote. Para vender um: Clientes → abra a ficha dela → Pacotes.';
        alvo.innerHTML = `<div class="aviso mb">${ico('info')}<div>
          <strong>${esc(primeiroNome(cli.nome))}</strong> — ficha encontrada. ${esc(motivo)}</div></div>`;
      };

      /**
       * Digitou o nome da cliente: o que se sabe dela aparece na hora.
       *
       * A lista de itens só é redesenhada quando a CLIENTE muda de verdade.
       * Redesenhar a cada evento do campo arrancava do DOM, no meio do toque,
       * justamente o botão de descontar do pacote: sair do campo dispara
       * `change`, o `change` redesenhava, e o toque morria no elemento que
       * tinha acabado de deixar de existir. Tocava e não acontecia nada.
       */
      let clienteVista = clienteDaVez()?.id || null;
      const aoMexerNoNome = () => {
        const agora = clienteDaVez()?.id || null;
        pintarCliente();
        if (agora !== clienteVista) {
          clienteVista = agora;
          pintarItens();
        }
      };
      $('#cli').oninput = aoMexerNoNome;
      $('#cli').onchange = aoMexerNoNome;

      veu.querySelectorAll('[data-pg]').forEach((b) => b.onclick = () => {
        veu.querySelectorAll('[data-pg]').forEach((x) => x.classList.remove('ativa'));
        b.classList.add('ativa'); pintarTotais();
      });
      $('#desc').oninput = pintarTotais;

      pintarCliente(); pintarItens(); pintarTotais();
    },
  });

  async function guardar(fecharComanda, fecharModal_) {
    const veu = document.querySelector('.veu');
    const $ = (s) => veu.querySelector(s);
    const nomeCliente = $('#cli').value.trim();

    if (!itens.length) return avisar('Adicione ao menos um serviço', 'erro');
    const forma = veu.querySelector('.pilula.ativa')?.dataset.pg;
    if (fecharComanda && !forma) return avisar('Escolha a forma de pagamento', 'erro');
    // Comanda fechada sem dono não entra em comissão nenhuma e some do
    // fechamento do mês — melhor cobrar agora do que descobrir no dia 30.
    if (fecharComanda && !$('#prof').value) {
      $('#prof').focus();
      return avisar('Escolha quem atendeu', 'erro');
    }

    // ── A pergunta que a Laura pediu, na hora que ela pediu ──────────────
    //
    // "Eu ter a opção na hora do fechamento da conta de descontar do pacote."
    //
    // Ela fecha a conta com a cliente de pé na frente dela. Se a cliente tem
    // sessão paga sobrando e nada nesta comanda está saindo do pacote, ou a
    // cliente vai pagar de novo por algo que já pagou, ou a sessão vai ficar
    // para trás. Os dois erros só aparecem semanas depois, quando ninguém mais
    // lembra do atendimento.
    //
    // Então o fechamento pergunta — uma vez, com o nome do pacote e quantas
    // faltam. É a última porta antes do dinheiro entrar no caixa.
    // Decidido no cartão do horário ("cobrar à parte"), não se pergunta de novo.
    if (fecharComanda && !inicial?.pacote_decidido && !itens.some((i) => i.pacote_id)) {
      const cliPacote = acharCliente(nomeCliente)
        || (c.cliente_id ? db.estado.clientes.find((x) => x.id === c.cliente_id) : null);
      const sobrando = cliPacote
        ? pacotesDe(cliPacote.id).filter((p) => p.valido && p.restam > 0) : [];
      if (sobrando.length) {
        const p = sobrando[0];
        const resposta = await confirmar(
          `${primeiroNome(cliPacote.nome)} tem pacote com sessão sobrando`,
          `${p.servico_nome} — ${p.restam} de ${p.total} ainda por usar. ` +
          'Este atendimento sai do pacote ou é cobrado à parte?',
          'Descontar do pacote', false, 'Cobrar à parte');
        if (resposta) {
          // Desconta o primeiro serviço da comanda — o adicional (esmalte,
          // hidratação avulsa) continua sendo cobrado, que é o certo.
          const alvo = itens.find((i) => i.tipo !== 'adicional') || itens[0];
          alvo.pacote_id = p.id;
          alvo.valor = 0;
        }
      }
    }

    // Cliente: acha pelo nome ou cadastra na hora.
    let clienteId = null;
    if (nomeCliente) {
      const achado = acharCliente(nomeCliente) || (c.cliente_id
        ? db.estado.clientes.find((x) => x.id === c.cliente_id) : null);
      clienteId = achado ? achado.id
        : (await db.salvar('clientes', { nome: nomeCliente, ativo: true })).id;
    }

    const bruto = itens.reduce((s, i) => s + i.valor * i.qtd, 0);
    const desconto = Number($('#desc').value) || 0;
    const cortesia = ehCortesia(forma);

    // Corrigir um dado de uma comanda já fechada não desfaz o pagamento.
    //
    // O botão "Salvar" é o mesmo para as duas situações. Numa comanda fechada,
    // ele reabria o atendimento — mas o dinheiro continuava lançado no caixa.
    // O dia ficava com uma comanda em aberto e a receita já contada: a conferência
    // do caixa não fechava, e ninguém desconfiava de um simples "Salvar".
    const fechando = fecharComanda || fechada;

    const comanda = {
      ...c,
      cliente_id: clienteId,
      cliente_nome: nomeCliente || null,
      profissional_id: $('#prof').value || null,
      data: $('#data').value,
      forma_pagamento: forma || null,
      desconto,
      observacoes: $('#obs').value.trim() || null,
      total: cortesia ? 0 : Math.max(0, bruto - desconto),
      custo_total: itens.reduce((s, i) => s + (Number(i.custo) || 0) * i.qtd, 0),
      tempo_total: itens.reduce((s, i) => s + (Number(i.tempo) || 0) * i.qtd, 0),
      status: fechando ? 'fechada' : 'aberta',
      fechada_em: fechando ? (c.fechada_em || new Date().toISOString()) : null,
    };

    await db.salvar('comandas', comanda);

    // Itens: remove os que saíram, grava os que ficaram.
    const antigos = db.estado.comanda_itens.filter((i) => i.comanda_id === c.id);
    const idsAgora = new Set(itens.map((i) => i.id));
    for (const a of antigos) if (!idsAgora.has(a.id)) await db.remover('comanda_itens', a.id);
    // `confirmar_valor` é só um aviso de tela; não existe como coluna no banco.
    await db.salvarLote('comanda_itens', itens.map(({ confirmar_valor, ...i }) => ({ ...i, comanda_id: c.id })));
    await devolverValorAoHorario(c.id, itens);

    if (fechando) {
      // O caixa acompanha a correção: se o valor ou a forma de pagamento
      // mudaram, a entrada é reescrita — é a mesma linha, achada pelo id da
      // comanda. O estoque, esse não: os insumos já saíram da prateleira
      // quando a comanda fechou, e baixar de novo faria falta que não existe.
      //
      // Cortesia não entra no caixa: dinheiro que não entrou não é entrada de
      // zero real, é entrada nenhuma. E se a comanda ERA cobrada e virou
      // cortesia, a linha antiga sai.
      if (cortesia) await tirarDoCaixa(comanda.id);
      else await lancarNoCaixa(comanda);
      if (fechada) {
        avisar(cortesia ? 'Comanda atualizada — cortesia'
                        : `Comanda atualizada — ${fmt.brl(comanda.total)}`);
      } else {
        const baixados = await baixarEstoque(comanda, itens);
        const quanto = cortesia ? 'cortesia' : fmt.brl(comanda.total);
        avisar(`Comanda fechada — ${quanto}${baixados ? ` · ${baixados} insumo(s) baixado(s)` : ''}`);
      }
    } else {
      avisar('Comanda salva em aberto');
    }

    fecharModal_();
  }
}

/**
 * O valor cobrado volta para o horário que virou esta comanda.
 *
 * "Eu mudo o valor, fecho a comanda com o valor diferente, só que ele fecha
 * com o valor do sistema" — Laura. A comanda fechava certo (R$ 150), mas o
 * horário na agenda continuava com o preço de tabela (R$ 500): era ele que o
 * cartão do dia, o total do dia e a tela da cliente mostravam. Agora o que
 * foi cobrado por serviço é o que o horário guarda. Serviço pago com pacote
 * fica zero, porque foi isso que entrou.
 */
async function devolverValorAoHorario(comandaId, itens) {
  const ligados = db.estado.agendamentos.filter((a) => a.comanda_id === comandaId);
  if (!ligados.length) return;
  const mudados = [];
  for (const a of ligados) {
    const dele = itens.filter((i) => i.servico_id && i.servico_id === a.servico_id);
    if (!dele.length) continue;
    const valor = dele.reduce((s, i) => s + (Number(i.valor) || 0) * (Number(i.qtd) || 1), 0);
    if (Number(a.valor) !== valor) mudados.push({ ...a, valor });
  }
  if (mudados.length) await db.salvarLote('agendamentos', mudados);
}

/** Tira do caixa a entrada desta comanda, se houver. */
async function tirarDoCaixa(comandaId) {
  for (const l of db.estado.caixa.filter((x) => x.comanda_id === comandaId)) {
    await db.remover('caixa', l.id);
  }
}

/** Entrada no caixa espelhando a comanda. Reescreve se já existir. */
async function lancarNoCaixa(comanda) {
  const ja = db.estado.caixa.find((l) => l.comanda_id === comanda.id);
  await db.salvar('caixa', {
    id: ja?.id,
    data: comanda.data,
    tipo: 'entrada',
    categoria: 'Atendimento',
    descricao: comanda.cliente_nome || 'Atendimento',
    valor: comanda.total,
    forma_pagamento: comanda.forma_pagamento,
    profissional_id: comanda.profissional_id,
    comanda_id: comanda.id,
  });
}

/**
 * Baixa dos insumos previstos na ficha técnica de cada serviço.
 *
 * Dá para desligar em Ajustes. A Julia pediu: com a ficha técnica ainda por
 * afinar, o sistema tirava da prateleira o que não tinha saído, e a lista de
 * compras mandava repor produto que nem acabou. Estoque errado atrapalha mais
 * do que estoque nenhum — quem confere a olho pelo menos não é enganada.
 */
async function baixarEstoque(comanda, itens) {
  if ((db.cfg('studio') || {}).baixa_automatica === false) return 0;
  const fichas = db.estado.ficha_tecnica;
  if (!fichas.length) return 0;

  const consumo = new Map();
  for (const it of itens) {
    for (const f of fichas.filter((x) => x.servico_id === it.servico_id)) {
      consumo.set(f.material_id, (consumo.get(f.material_id) || 0) + Number(f.qtd) * it.qtd);
    }
  }
  if (!consumo.size) return 0;

  for (const [materialId, qtd] of consumo) {
    const m = db.estado.materiais.find((x) => x.id === materialId);
    if (!m) continue;
    await db.salvar('materiais', { ...m, estoque: Number(m.estoque || 0) - qtd });
    await db.salvar('estoque_mov', {
      material_id: materialId, tipo: 'saida', qtd,
      motivo: 'Atendimento — ' + (comanda.cliente_nome || 'sem cadastro'),
      comanda_id: comanda.id, profissional_id: comanda.profissional_id,
      criado_em: new Date().toISOString(),
    });
  }
  return consumo.size;
}

async function excluirComanda(id) {
  for (const i of db.estado.comanda_itens.filter((x) => x.comanda_id === id)) {
    await db.remover('comanda_itens', i.id);
  }
  for (const l of db.estado.caixa.filter((x) => x.comanda_id === id)) {
    await db.remover('caixa', l.id);
  }
  await db.remover('comandas', id);
  avisar('Atendimento excluído');
}

/** <optgroup> por categoria, para o seletor não virar uma lista infinita. */
function agrupado(catalogo) {
  const cats = db.categorias();
  const nomeCat = (id) => cats.find((c) => c.id === id)?.nome || (id === 'adicionais' ? 'Adicionais' : id);
  const grupos = new Map();
  for (const s of catalogo) {
    if (!grupos.has(s.categoria)) grupos.set(s.categoria, []);
    grupos.get(s.categoria).push(s);
  }
  return [...grupos.entries()].map(([cat, lista]) => `
    <optgroup label="${esc(nomeCat(cat))}">
      ${lista.map((s) => `<option value="${s.id}">${esc(s.nome)} — ${esc(precoTexto(s))}</option>`).join('')}
    </optgroup>`).join('');
}
