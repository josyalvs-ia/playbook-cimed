// ═══════════════════════════════════════════════════════════════════════════
// CAMADA DE DADOS
//
// O studio tem wi-fi de salão: cai. Então o app é local-first — a tela sempre
// lê do cache em memória, que é espelhado no localStorage. As escritas vão
// para o Supabase; se a rede falhar, entram numa fila e sobem sozinhas quando
// a conexão voltar. Nenhum atendimento se perde por causa do sinal.
// ═══════════════════════════════════════════════════════════════════════════

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { avisar, uid } from './ui.js';
import { CATEGORIAS_SERVICO, PACOTES_PADRAO } from './data/servicos.js';

const CHAVE_CONFIG = 'alento.supabase';
const CHAVE_CACHE  = 'alento.cache.v1';
const CHAVE_FILA   = 'alento.fila.v1';

export const TABELAS = ['profissionais', 'clientes', 'servicos', 'materiais', 'ficha_tecnica',
                        'estoque_mov', 'comandas', 'comanda_itens', 'caixa', 'config',
                        'horarios', 'bloqueios', 'agendamentos', 'pacotes', 'fichas_cliente'];

/** Coleções em memória. As telas leem daqui, sempre. */
export const estado = Object.fromEntries(TABELAS.map((t) => [t, []]));

export let cliente = null;      // client do Supabase
export let sessao = null;       // sessão de auth
export let eu = null;           // registro em `profissionais` de quem está logado

const ouvintes = new Set();
export function aoMudar(fn) { ouvintes.add(fn); return () => ouvintes.delete(fn); }
function notificar() { ouvintes.forEach((f) => f()); }

// ─── Configuração de conexão ───────────────────────────────────────────────
export function lerConfig() {
  try {
    const local = JSON.parse(localStorage.getItem(CHAVE_CONFIG) || 'null');
    if (local?.url && local?.anonKey) return local;
  } catch {}
  const g = globalThis.ALENTO_CONFIG;
  if (g?.url && g?.anonKey && !g.url.includes('SUA-')) return g;
  return null;
}

export function gravarConfig(cfg) {
  localStorage.setItem(CHAVE_CONFIG, JSON.stringify(cfg));
}

export function conectar() {
  const cfg = lerConfig();
  if (!cfg) return null;
  cliente = createClient(cfg.url, cfg.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true },
  });
  return cliente;
}

// ─── Autenticação ──────────────────────────────────────────────────────────
export async function entrar(email, senha) {
  const { data, error } = await cliente.auth.signInWithPassword({ email, password: senha });
  if (error) throw error;
  sessao = data.session;
  return data;
}

export async function sair() {
  await cliente?.auth.signOut();
  sessao = null; eu = null;
  localStorage.removeItem(CHAVE_CACHE);
  location.hash = '';
  location.reload();
}

/**
 * Troca a senha de quem está logada.
 *
 * Só existia o "esqueci a senha", que manda link por e-mail. Quem entrou com
 * a senha provisória do convite não tinha como escolher a sua — e senha que a
 * pessoa não escolheu é senha que ela anota num papel.
 */
export async function trocarSenha(nova) {
  if (!cliente) throw new Error('Sem conexão com o servidor.');
  if (String(nova).length < 8) throw new Error('A senha precisa de pelo menos 8 caracteres.');
  const { error } = await cliente.auth.updateUser({ password: nova });
  if (error) {
    throw new Error(/should be different|same as/i.test(error.message)
      ? 'Escolha uma senha diferente da atual.'
      : (error.message || 'Não consegui trocar a senha.'));
  }
}

export async function sessaoAtual() {
  if (!cliente) return null;
  const { data } = await cliente.auth.getSession();
  sessao = data.session;
  return sessao;
}

// ─── Cache local ───────────────────────────────────────────────────────────
let avisouCota = false;

/**
 * Guardar no aparelho pode falhar — e falhar calado é o que não pode.
 *
 * O localStorage tem cota, e ela estoura: fotos da equipe, um ano de
 * atendimentos, e de repente `setItem` lança. O cache é dispensável; a FILA
 * não é — ela é a única cópia do que ainda não subiu. Quando falta espaço, o
 * cache é sacrificado para a fila caber, e se nem assim couber, alguém precisa
 * ficar sabendo em vez de perder o que escreveu.
 */
function gravarLocal(chave, valor) {
  try { localStorage.setItem(chave, valor); return true; } catch {}
  // Abre espaço jogando fora o que dá para reconstruir do servidor.
  try {
    localStorage.removeItem(CHAVE_CACHE);
    localStorage.setItem(chave, valor);
    return true;
  } catch {}
  if (!avisouCota) {
    avisouCota = true;
    console.error('Alento — memória do aparelho cheia ao gravar', chave);
    if (chave === CHAVE_FILA) {
      avisar('A memória deste aparelho encheu e não consegui guardar o que falta '
           + 'subir. Fique nesta tela até o aviso de sincronização sumir.', 'erro');
    }
  }
  return false;
}

function salvarCache() { gravarLocal(CHAVE_CACHE, JSON.stringify(estado)); }

function carregarCache() {
  try {
    const c = JSON.parse(localStorage.getItem(CHAVE_CACHE) || 'null');
    if (c) for (const t of TABELAS) if (Array.isArray(c[t])) estado[t] = c[t];
    return !!c;
  } catch { return false; }
}

// ─── Fila offline ──────────────────────────────────────────────────────────
function lerFila() {
  try { return JSON.parse(localStorage.getItem(CHAVE_FILA) || '[]'); } catch { return []; }
}
function gravarFila(f) { gravarLocal(CHAVE_FILA, JSON.stringify(f)); }
export function pendentes() { return lerFila().length; }

/** Como cada tabela se chama para quem usa o sistema. */
const NOME_TABELA = {
  profissionais: 'profissional', clientes: 'cliente', servicos: 'serviço',
  materiais: 'insumo', ficha_tecnica: 'ficha técnica', estoque_mov: 'movimento de estoque',
  comandas: 'atendimento', comanda_itens: 'item do atendimento', caixa: 'lançamento do caixa',
  config: 'ajuste', horarios: 'horário de funcionamento', bloqueios: 'bloqueio de agenda',
  agendamentos: 'horário marcado', pacotes: 'pacote', fichas_cliente: 'ficha da cliente',
};

/**
 * O que está preso na fila, em português.
 *
 * Um número — "3 não subiram" — não diz o que ficou para trás. Sabendo que é o
 * pacote da Karen, dá para conferir e resolver; sem saber, resta desconfiar de
 * tudo.
 */
export function listaPendentes() {
  return lerFila().map((op, i) => {
    const d = op.dados || {};
    const rotulo = d.nome || d.cliente_nome || d.descricao || d.servico_nome
                || d.chave || d.motivo || op.id || d.id || '—';
    return { i, tabela: op.tabela, acao: op.acao, quando: op.ts,
             o_que: NOME_TABELA[op.tabela] || op.tabela, rotulo: String(rotulo) };
  });
}

/**
 * Desiste de uma alteração que o servidor nunca vai aceitar.
 *
 * Existe porque a alternativa é pior: sem isto, uma linha que o banco recusa
 * para sempre fica na fila e na tela até alguém limpar o navegador — e todo o
 * resto fica atrás dela, com o aviso vermelho aceso sem parar.
 */
export function descartarPendente(i) {
  const f = lerFila();
  const op = f[i];
  if (!op) return;
  f.splice(i, 1);
  gravarFila(f);
  // Sai da tela junto: mantê-lo visível seria prometer uma gravação que já não
  // vai acontecer.
  if (op.acao === 'upsert' && estado[op.tabela]) {
    const chaveDe = (x) => x.id ?? x.chave;
    estado[op.tabela] = estado[op.tabela].filter((x) => chaveDe(x) !== chaveDe(op.dados || {}));
    salvarCache();
  }
  if (!f.length) ultimoErro = null;
  notificar();
}

/**
 * Por que a última tentativa de subir não deu certo.
 *
 * Antes, tudo o que falhava caía na fila sem uma palavra: a tela mostrava
 * "4 para sincronizar" e ninguém tinha como saber que o servidor estava
 * recusando — nem o quê. Um dado salvo só no aparelho some no próximo login,
 * porque a carga do servidor substitui o que estava em memória.
 */
export let ultimoErro = null;

/** Traduz o economês do Postgres para o que a pessoa precisa fazer. */
function explicar(erro, tabela) {
  const msg = String(erro?.message || erro || '');
  const col = msg.match(/'([a-z_]+)' column/i)?.[1] || msg.match(/column "([a-z_]+)"/i)?.[1];
  if (erro?.code === 'PGRST204' || /could not find the .* column|column .* does not exist/i.test(msg)) {
    return {
      curto: `O banco ainda não tem a coluna ${col ? `"${col}"` : 'nova'} em ${tabela}.`,
      comoResolver: 'Abra o Supabase → SQL Editor → New query, cole o conteúdo de '
                  + 'db/atualizar.sql do repositório e clique em Run. Depois volte aqui '
                  + 'e toque em "Recarregar do servidor".',
    };
  }
  // Uma comanda cita a cliente; um item cita a comanda. Se o que ela cita ainda
  // não subiu, o servidor recusa — e a pessoa só via "o servidor recusou".
  if (erro?.code === '23503' || /foreign key|violates foreign key/i.test(msg)) {
    return { curto: 'Este lançamento depende de um cadastro que ainda não subiu.',
             comoResolver: 'Toque em "Tentar de novo": a fila sobe na ordem em que foi '
                         + 'criada e isto se resolve sozinho.' };
  }
  // Duas pessoas marcando ao mesmo tempo, de aparelhos diferentes: o aviso de
  // choque do app não vê o que a outra acabou de fazer, mas o banco vê.
  if (erro?.code === '23P01' || /exclusion|conflicting key|sem_choque/i.test(msg)) {
    return { curto: 'Este horário foi ocupado por outra pessoa antes de este subir.',
             comoResolver: 'Abra o horário no aparelho, mude a hora e salve de novo — '
                         + 'ou descarte esta alteração na lista abaixo.' };
  }
  if (erro?.code === '42501' || /row-level security|permission denied/i.test(msg)) {
    return { curto: 'O banco recusou a gravação nesta conta.',
             comoResolver: 'Confira em Comissões → Equipe se esta pessoa está com acesso liberado.' };
  }
  if (/failed to fetch|networkerror|offline/i.test(msg)) {
    return { curto: 'Sem conexão com o servidor agora.',
             comoResolver: 'Fica guardado no aparelho e sobe sozinho quando a internet voltar.' };
  }
  return { curto: msg || 'O servidor recusou a gravação.',
           comoResolver: 'Se continuar, mostre esta mensagem para quem cuida do sistema.' };
}

/**
 * Texto vazio vira ausência antes de subir.
 *
 * Um campo de data em branco chega aqui como "", e o Postgres recusa a linha
 * inteira: "invalid input syntax for type date". A limpeza fica no caminho da
 * subida — e não só no formulário — porque a fila guarda o que já falhou: sem
 * isto, uma cliente cadastrada sem aniversário ficava presa no aparelho,
 * tentando de novo para sempre.
 */
/**
 * Colunas que o banco não aceita vazias, com o valor que "em branco" significa.
 *
 * Campo numérico apagado no formulário chega aqui como nada, e nada numa coluna
 * `not null` faz o servidor recusar a linha inteira — o mesmo estrago do campo
 * de data em branco, noutra tabela. Zero é a leitura honesta de um custo em
 * branco; deixar a gravação falhar não é.
 */
const NUNCA_VAZIO = {
  servicos:      { preco: 0, custo: 0, tempo: 0, ordem: 0 },
  materiais:     { estoque: 0, estoque_minimo: 0 },
  comandas:      { desconto: 0, total: 0, custo_total: 0, tempo_total: 0 },
  comanda_itens: { qtd: 1, valor: 0, custo: 0, tempo: 0 },
  agendamentos:  { valor: 0 },
  pacotes:       { sessoes: 1, valor: 0 },
  profissionais: { comissao_pct: 0.5 },
};

const limpo = (r, tabela) => {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return r;
  const obrigatorias = NUNCA_VAZIO[tabela] || {};
  return Object.fromEntries(Object.entries(r).map(([k, v]) => {
    // `undefined` é campo que nem foi mencionado: ele some no caminho e a
    // coluna continua como estava. Trocá-lo por um valor aqui apagaria o que
    // já estava gravado — a foto, a comissão combinada — sem ninguém pedir.
    if (v !== '' && v !== null) return [k, v];
    return [k, k in obrigatorias ? obrigatorias[k] : null];
  }));
};

function enfileirar(op, erro, { silencioso = false } = {}) {
  const f = lerFila();
  f.push({ ...op, ts: Date.now() });
  gravarFila(f);

  // Falta de rede é normal e a fila resolve sozinha. Recusa do servidor não é:
  // ali a fila nunca vai esvaziar, e é preciso dizer isso na hora.
  const offline = !navigator.onLine || /failed to fetch|networkerror|offline/i.test(String(erro?.message || ''));
  if (!offline && !silencioso) {
    ultimoErro = { ...explicar(erro, op.tabela), tabela: op.tabela, quando: new Date().toISOString() };
    console.error('Alento — o servidor recusou:', op.tabela, erro);
    avisar(ultimoErro.curto + ' Guardei no aparelho por enquanto.', 'erro');
  }
  notificar();
}

let drenando = null;

/**
 * Sobe tudo o que ficou pendente. Chamado ao carregar e ao voltar a rede.
 *
 * Uma de cada vez, e nunca sobrescrevendo o que chegou no meio do caminho.
 * A drenagem lia a fila no começo e a regravava no fim: o que fosse salvo
 * durante a ida ao servidor — e há três gatilhos que a disparam, o relógio, o
 * voltar para a aba e o próprio salvar — era apagado por uma lista lida antes
 * de ele existir. O registro sumia do aparelho sem nunca ter subido.
 */
let redrenar = false;
export function drenarFila() {
  // Chamou no meio de uma drenagem: o que acabou de entrar não fica esperando
  // o próximo ciclo do relógio — assim que esta terminar, roda de novo.
  if (drenando) { redrenar = true; return drenando; }
  drenando = drenarAgora().finally(() => {
    drenando = null;
    if (redrenar) { redrenar = false; drenarFila(); }
  });
  return drenando;
}

async function drenarAgora() {
  if (!cliente || !navigator.onLine) return;
  let f = lerFila();
  if (!f.length) return;
  const restante = [];
  for (const op of f) {
    try {
      if (op.acao === 'upsert') {
        const { error } = await cliente.from(op.tabela).upsert(limpo(op.dados, op.tabela));
        if (error) throw error;
      } else if (op.acao === 'remover') {
        const { error } = await cliente.from(op.tabela).delete().eq('id', op.id);
        if (error) throw error;
      }
    } catch (e) {
      restante.push(op);
      const offline = !navigator.onLine || /failed to fetch|networkerror/i.test(String(e?.message || ''));
      if (!offline) {
        ultimoErro = { ...explicar(e, op.tabela), tabela: op.tabela, quando: new Date().toISOString() };
        console.error('Alento — o servidor recusou:', op.tabela, e);
      }
    }
  }
  // O que entrou na fila enquanto isto rodava fica no fim, intacto.
  const agora = lerFila();
  gravarFila([...restante, ...agora.slice(f.length)]);
  if (f.length !== restante.length) {
    avisar(`${f.length - restante.length} alteração(ões) sincronizada(s)`);
    if (!restante.length) ultimoErro = null;
    await sincronizar();
  }
  notificar();
}

// ─── Leitura ───────────────────────────────────────────────────────────────
/**
 * Carga completa. Usada na primeira abertura e quando se pede "recarregar".
 * Depois disso, quem trabalha é `sincronizar()`.
 */
/**
 * O que ainda não subiu continua na tela.
 *
 * A carga completa troca a coleção inteira pela do servidor. O que estava na
 * fila — porque a rede caiu, ou porque o servidor recusou — sumia da tela
 * nesse instante, ainda que continuasse guardado no aparelho e fosse subir
 * depois. A Laura cadastrou os pacotes dela e eles desapareceram: nem no
 * sistema dela, nem na página das clientes.
 *
 * Sumir sem dizer nada é o pior comportamento possível: ela não tem como
 * saber se digitou errado, se salvou, ou se o sistema comeu. Agora a fila é
 * reaplicada por cima do que veio do servidor — o que ela escreveu fica à
 * vista até chegar de verdade do outro lado.
 */
function aplicarFila() {
  const fila = lerFila();
  if (!fila.length) return;
  for (const op of fila) {
    const t = op.tabela;
    if (!estado[t]) continue;
    if (op.acao === 'upsert' && op.dados) {
      const chaveDe = (x) => x.id ?? x.chave;
      const i = estado[t].findIndex((x) => chaveDe(x) === chaveDe(op.dados));
      if (i >= 0) estado[t][i] = { ...estado[t][i], ...op.dados };
      else estado[t].push(op.dados);
    } else if (op.acao === 'remover') {
      estado[t] = estado[t].filter((x) => x.id !== op.id);
    }
  }
}

/**
 * Uma tabela inteira, em páginas de mil.
 *
 * O servidor devolve no máximo mil linhas por consulta — é o limite padrão do
 * PostgREST, e ele não avisa: devolve as primeiras mil e pronto. A agenda
 * passou de mil horários no fim de outubro de 2026, e a partir daí cada
 * recarga trazia 1.000 das 1.023 linhas e TROCAVA a coleção inteira por elas.
 * As 23 de fora eram justamente as mais novas e as recém-editadas — a cliente
 * marcada ontem sumia da agenda, e voltava quando a conferida parcial a
 * trazia, e sumia de novo no pente fino seguinte. "Está sumindo cliente da
 * agenda" — Júlia. Nenhuma linha foi apagada; elas só não cabiam na resposta.
 *
 * Então pede-se página por página até vir uma incompleta. A ordem por id é
 * para as páginas não se sobreporem nem deixarem buraco entre uma consulta e
 * a seguinte: sem ordem fixa, o servidor pode mudar a sequência entre as duas.
 */
const PAGINA = 1000;
// `config` é identificada pela chave, não por id — ordenar por uma coluna que
// a tabela não tem faria o servidor recusar a consulta inteira, e os ajustes
// do studio (pacotes, regras, horário) sumiriam da tela em silêncio.
const CHAVE_DE = { config: 'chave' };
async function tudoDe(tabela, filtrar = (q) => q) {
  const linhas = [];
  for (let de = 0; ; de += PAGINA) {
    const { data, error } = await filtrar(cliente.from(tabela).select('*'))
      .order(CHAVE_DE[tabela] || 'id', { ascending: true }).range(de, de + PAGINA - 1);
    if (error) return { data: null, error };
    linhas.push(...(data || []));
    if (!data || data.length < PAGINA) break;
  }
  return { data: linhas, error: null };
}

export async function recarregar() {
  if (!cliente) return;
  let resultados;
  try {
    resultados = await Promise.all(TABELAS.map((t) => tudoDe(t)));
  } catch (e) {
    console.error('Alento — não consegui recarregar do servidor:', e);
    return false;
  }

  let mudou = false;
  let vieram = 0;
  TABELAS.forEach((t, i) => {
    const { data, error } = resultados[i];
    if (error || !data) return;   // tabela que este banco ainda não tem
    vieram++;
    if (JSON.stringify(estado[t]) !== JSON.stringify(data)) mudou = true;
    estado[t] = data;
  });
  aplicarFila();

  // Carimbar "conferido agora" sem ter trazido nada é mentir para o próprio
  // sistema: a conferida seguinte pede só o que mudou DEPOIS deste instante, e
  // tudo o que a outra salvou na janela perdida nunca mais é buscado.
  if (vieram) {
    marcarSincronizado();
    ordenar();
    salvarCache();
    if (mudou) notificar();
  } else {
    console.error('Alento — o servidor não devolveu nenhuma tabela.');
  }
  return mudou;
}

// ─── Sincronização incremental ─────────────────────────────────────────────
// Recarregar tudo a cada 45 segundos custava mais de 1 MB por volta depois de
// um ano de studio, e reconstruía a tela junto — era isso que fazia a agenda
// travar no celular. Agora o app pergunta apenas o que mexeram desde a última
// vez, o que quase sempre é nada.

const CHAVE_SINC = 'alento.sincronizado.v1';

/** Guarda o instante do servidor, não o do aparelho: relógio de celular
    atrasado alguns segundos faria o app perder alterações para sempre. */
function marcarSincronizado(quando) {
  try { localStorage.setItem(CHAVE_SINC, quando || new Date().toISOString()); } catch {}
}
const ultimaSincronizacao = () => {
  try { return localStorage.getItem(CHAVE_SINC); } catch { return null; }
};

/**
 * Pergunta ao servidor só o que mudou. Devolve quantas linhas chegaram.
 *
 * Apagar não deixa rastro numa consulta por data, então de tempos em tempos
 * uma carga completa passa o pente fino — bem mais raro que a cada volta.
 */
export async function sincronizar() {
  if (!cliente) return 0;
  const desde = ultimaSincronizacao();
  if (!desde) return (await recarregar()) ? 1 : 0;

  // Uma folga de dois segundos cobre a diferença de relógio entre o aparelho
  // e o servidor, e o intervalo entre gravar a linha e carimbar a hora.
  const marco = new Date(Date.now() - 2000).toISOString();

  let resultados;
  try {
    // Paginado também: um dia inteiro de remarcações em série passa de mil.
    resultados = await Promise.all(
      TABELAS.map((t) => tudoDe(t, (q) => q.gt('atualizado_em', desde))));
  } catch {
    return 0;
  }

  let chegaram = 0;
  const semStamp = [];
  TABELAS.forEach((t, i) => {
    const { data, error } = resultados[i];
    // Tabela sem a coluna do carimbo: ELA volta ao jeito antigo — e só ela.
    //
    // Antes, uma única tabela sem carimbo (a `config`, por meses) fazia a
    // conferida inteira desistir e cair na recarga completa, a cada 45
    // segundos, em todos os aparelhos. Era isso que multiplicava o corte em
    // mil linhas: a agenda inteira era trocada por 1.000 das 1.023 a cada
    // ciclo, e a cliente marcada ontem sumia na frente de quem olhava.
    if (error) { semStamp.push(t); return; }
    if (!data?.length) return;
    const porId = new Map(estado[t].map((x) => [x.id ?? x.chave, x]));
    for (const linha of data) porId.set(linha.id ?? linha.chave, linha);
    estado[t] = [...porId.values()];
    chegaram += data.length;
  });

  // Servidor que não respondeu tabela nenhuma: não é "nada mudou", é "não
  // deu para perguntar". Carimbar "conferido agora" aqui faria a conferida
  // seguinte pular tudo o que a outra salvou enquanto a rede estava fora.
  if (semStamp.length === TABELAS.length) return 0;

  // As que não têm carimbo são recarregadas inteiras, uma a uma, sem levar
  // as outras junto. São tabelas pequenas (ajustes, horário de funcionamento);
  // as grandes todas têm carimbo. Se nem a recarga inteira responder, o
  // carimbo não avança: o que mudou nela continua por buscar.
  let completo = true;
  for (const t of semStamp) {
    const { data, error } = await tudoDe(t);
    if (error || !data) { completo = false; continue; }
    if (JSON.stringify(estado[t]) !== JSON.stringify(data)) chegaram += data.length;
    estado[t] = data;
  }

  // Mesmo cuidado da carga completa: a linha que veio do servidor não pode
  // desfazer a alteração que ainda está esperando para subir.
  if (chegaram) aplicarFila();

  if (completo) marcarSincronizado(marco);
  if (chegaram) { ordenar(); salvarCache(); notificar(); }
  return chegaram;
}

/** Compara textos que podem não existir: uma linha sem o campo não pode
    derrubar o app inteiro, e derrubava — um insumo cadastrado sem categoria
    fazia a tela de entrada mostrar "não foi possível falar com o servidor". */
const txt = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'pt-BR');

function ordenar() {
  estado.servicos.sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0) || txt(a.nome, b.nome));
  estado.clientes.sort((a, b) => txt(a.nome, b.nome));
  estado.materiais.sort((a, b) => txt(a.categoria, b.categoria) || txt(a.nome, b.nome));
  estado.comandas.sort((a, b) => txt(b.data, a.data) || txt(b.criado_em, a.criado_em));
  estado.caixa.sort((a, b) => txt(b.data, a.data) || txt(b.criado_em, a.criado_em));
  estado.estoque_mov.sort((a, b) => txt(b.criado_em, a.criado_em));
  estado.agendamentos.sort((a, b) => txt(a.inicio, b.inicio));
}

// ─── Escrita ───────────────────────────────────────────────────────────────
/**
 * Grava (insere ou atualiza) e já reflete na tela. Se a rede falhar, o
 * registro fica na fila — a interface não espera pelo servidor.
 */
export async function salvar(tabela, registro) {
  const r = { ...registro };
  if (!r.id) r.id = uid();

  const lista = estado[tabela];
  const i = lista.findIndex((x) => x.id === r.id);
  if (i >= 0) lista[i] = { ...lista[i], ...r };
  else lista.push(r);
  ordenar();
  salvarCache();
  notificar();

  // A subida acontece por trás. Antes a tela só respondia depois da ida e
  // volta ao servidor: num 4G isso é meio segundo por toque, e é o que fazia
  // a agenda parecer travada. O registro já está em memória e na fila — se a
  // rede falhar, a fila resolve e o aviso aparece.
  subirDepois(tabela, r);
  return r;
}

async function subirDepois(tabela, r) {
  // Ninguém fura a fila. Uma comanda que sobe antes da cliente que ela cita é
  // recusada pelo servidor — a cliente ainda não existe lá. Enquanto houver
  // coisa esperando, o novo entra atrás e sobe na ordem em que foi criado.
  if (cliente && navigator.onLine && lerFila().length) {
    enfileirar({ acao: 'upsert', tabela, dados: r }, null, { silencioso: true });
    drenarFila();
    return;
  }
  try {
    if (!cliente || !navigator.onLine) throw new Error('offline');
    const { data, error } = await cliente.from(tabela).upsert(limpo(r, tabela)).select().single();
    if (error) throw error;
    // O servidor devolve a linha com o que ele preencheu (carimbos, padrões).
    // Só vale sobrescrever se ninguém mexeu nela nesse meio-tempo.
    // `config` é a exceção: identifica-se pela chave, não por id. Comparar por
    // um id que não existe faz `undefined === undefined` casar com a primeira
    // linha da tabela — a errada.
    const chaveDe = (x) => x.id ?? x.chave;
    const j = estado[tabela].findIndex((x) => chaveDe(x) === chaveDe(r));
    if (j >= 0 && JSON.stringify(estado[tabela][j]) === JSON.stringify(r)) {
      estado[tabela][j] = data;
      salvarCache();
    }
  } catch (e) {
    enfileirar({ acao: 'upsert', tabela, dados: r }, e);
  }
}

/** Grava vários de uma vez (usado na carga inicial e nas importações). */
export async function salvarLote(tabela, registros) {
  if (!registros.length) return;
  registros.forEach((r) => { if (!r.id) r.id = uid(); });
  const mapa = new Map(estado[tabela].map((x) => [x.id, x]));
  registros.forEach((r) => mapa.set(r.id, { ...mapa.get(r.id), ...r }));
  estado[tabela] = [...mapa.values()];
  ordenar(); salvarCache(); notificar();

  if (cliente && navigator.onLine && lerFila().length) {
    registros.forEach((r) =>
      enfileirar({ acao: 'upsert', tabela, dados: r }, null, { silencioso: true }));
    drenarFila();
    return;
  }

  for (let i = 0; i < registros.length; i += 200) {
    const parte = registros.slice(i, i + 200);
    try {
      if (!cliente || !navigator.onLine) throw new Error('offline');
      const { error } = await cliente.from(tabela).upsert(parte.map((x) => limpo(x, tabela)));
      if (error) throw error;
    } catch (e) {
      parte.forEach((r) => enfileirar({ acao: 'upsert', tabela, dados: r }, e));
    }
  }
}

export async function remover(tabela, id) {
  estado[tabela] = estado[tabela].filter((x) => x.id !== id);
  salvarCache(); notificar();

  // Gravação desta linha que ainda esperava para subir morre aqui. Sem isto, a
  // fila recriava no servidor, minutos depois, exatamente o que acabou de ser
  // apagado — e ele voltava para a tela na conferida seguinte.
  const fila = lerFila();
  const semEle = fila.filter((o) => !(o.tabela === tabela && o.acao === 'upsert'
    && (o.dados?.id ?? o.dados?.chave) === id));
  if (semEle.length !== fila.length) gravarFila(semEle);

  apagarDepois(tabela, id);
}

async function apagarDepois(tabela, id) {
  try {
    if (!cliente || !navigator.onLine) throw new Error('offline');
    const { error } = await cliente.from(tabela).delete().eq('id', id);
    if (error) throw error;
  } catch (e) {
    enfileirar({ acao: 'remover', tabela, id }, e);
  }
}

/**
 * O banco tem tudo o que esta versão do app precisa?
 *
 * Existe para não haver mais adivinhação. Quando o `schema.sql` avança e o
 * banco de quem já estava usando fica para trás, o sintoma chega torto: a foto
 * salva na tela e some no login seguinte, o cartão de horário não desmarca. Em
 * vez de deduzir isso pelo sintoma, o app pergunta.
 *
 * Cada item traz o que resolve, para a resposta não ser só "faltou".
 */
const EXIGENCIAS = [
  { o_que: 'Foto e apresentação da equipe', tipo: 'coluna', tabela: 'profissionais', coluna: 'foto',
    serve_para: 'a foto de cada uma aparecer no sistema e para a cliente' },
  { o_que: 'Apresentação da equipe', tipo: 'coluna', tabela: 'profissionais', coluna: 'bio',
    serve_para: 'a linha que descreve cada uma no site das clientes' },
  { o_que: 'Frase de cada profissional', tipo: 'coluna', tabela: 'profissionais', coluna: 'recado',
    serve_para: 'a frase que a cliente lê ao fechar o agendamento com ela' },
  { o_que: 'Carimbo de alteração', tipo: 'coluna', tabela: 'agendamentos', coluna: 'atualizado_em',
    serve_para: 'o app baixar só o que mudou, em vez do banco inteiro a cada volta' },
  { o_que: 'Vários serviços na mesma ida', tipo: 'coluna', tabela: 'agendamentos', coluna: 'grupo_id',
    serve_para: 'marcar manicure e corte de uma vez, e fechar tudo numa comanda só' },
  { o_que: 'Cliente fixa', tipo: 'coluna', tabela: 'agendamentos', coluna: 'serie_id',
    serve_para: 'repetir o horário toda semana, a cada 15 ou a cada 30 dias' },
  { o_que: 'Encaixe na agenda', tipo: 'coluna', tabela: 'agendamentos', coluna: 'encaixe',
    serve_para: 'marcar um horário dentro de outro — o corte enquanto a cor processa' },
  { o_que: 'WhatsApp de cada profissional', tipo: 'coluna', tabela: 'profissionais', coluna: 'whatsapp',
    serve_para: 'mandar a cliente para o zap de quem faz aquele serviço' },
  { o_que: 'Serviço que só a equipe agenda', tipo: 'coluna', tabela: 'servicos', coluna: 'agenda_online',
    serve_para: 'o serviço aparecer no site com um recado, em vez de horários' },
  { o_que: 'Pacote de sessões', tipo: 'coluna', tabela: 'comanda_itens', coluna: 'pacote_id',
    serve_para: 'descontar o atendimento do pacote que a cliente já pagou' },
  { o_que: 'Equipe visível para a cliente', tipo: 'view', nome: 'equipe_publica',
    serve_para: 'mostrar quem atende no site sem expor a comissão' },
  { o_que: 'Conferência dos horários da cliente', tipo: 'funcao', nome: 'situacao_agendamentos',
    args: { p_tokens: [] },
    serve_para: 'tirar do celular dela o horário que já foi cancelado' },
  { o_que: 'Agendamento pelo site', tipo: 'funcao', nome: 'horarios_livres',
    args: { p_servico_id: '__x__', p_data: '2000-01-01' },
    serve_para: 'a cliente ver os horários livres e marcar' },
  { o_que: 'Sessões de pacote usadas fora do sistema', tipo: 'coluna', tabela: 'pacotes', coluna: 'usadas_fora',
    serve_para: 'a Laura corrigir quantas sessões ainda faltam num pacote' },
  { o_que: 'Decisão do pacote no horário', tipo: 'coluna', tabela: 'agendamentos', coluna: 'usar_pacote',
    serve_para: 'escolher no cartão do horário se o atendimento sai do pacote ou é cobrado' },
  { o_que: 'Dia intercalado', tipo: 'coluna', tabela: 'horarios', coluna: 'intercala_desde',
    serve_para: 'trabalhar num dia da semana sim, no outro não — domingo sim, domingo não' },
  { o_que: 'Ficha da cliente', tipo: 'tabela', nome: 'fichas_cliente',
    serve_para: 'anamnese, tricoscopia, fórmula de coloração e esmalte usado' },
  { o_que: 'Horários da cliente pelo telefone', tipo: 'funcao', nome: 'meus_agendamentos',
    args: { p_telefone: '__x__', p_nome: '__x__' },
    serve_para: 'a cliente ver e desmarcar os horários dela de qualquer aparelho' },
];

export async function conferirBanco() {
  if (!cliente) return { erro: 'Sem conexão com o servidor.' };
  const faltando = [];

  for (const e of EXIGENCIAS) {
    try {
      if (e.tipo === 'coluna') {
        const { error } = await cliente.from(e.tabela).select(e.coluna).limit(1);
        if (error) throw error;
      } else if (e.tipo === 'view' || e.tipo === 'tabela') {
        const { error } = await cliente.from(e.nome).select('id').limit(1);
        if (error) throw error;
      } else {
        const { error } = await cliente.rpc(e.nome, e.args);
        // A função existe: erro de dado (serviço inexistente) não é falta dela.
        if (error && /does not exist|could not find|schema cache/i.test(error.message)) throw error;
      }
    } catch (err) {
      faltando.push({ ...e, motivo: String(err?.message || err) });
    }
  }
  return { faltando };
}

// ─── Config (premissas, link do Trinks…) ───────────────────────────────────
/**
 * As categorias da tabela, com o nome que a cliente vê.
 *
 * O nome das categorias conhecidas vem do arquivo, não da cópia guardada no
 * banco na instalação: a página das clientes lê o arquivo, e duas fontes para
 * o mesmo nome acabam divergindo — foi o que aconteceu quando "Combos — Mãos e
 * Pés" virou só "Combos", para caber também os combos de cabelo. Categoria
 * criada por elas, que o arquivo não conhece, continua vindo do banco.
 */
export function categorias() {
  const doArquivo = new Map(CATEGORIAS_SERVICO.map((c) => [c.id, c]));
  return (cfg('categorias') || [])
    .map((c) => ({ ...c, nome: doArquivo.get(c.id)?.nome || c.nome,
                   cor: c.cor || doArquivo.get(c.id)?.cor || null,
                   etiqueta: c.etiqueta || doArquivo.get(c.id)?.etiqueta || null }));
}

/**
 * A etiqueta de cor de um serviço: a da família dele.
 *
 * "Tudo que é alongamento uma cor, tudo que é pé outra — e quando a cliente
 * marcar, a etiqueta aparece sozinha na agenda." Não é cadastrada na cliente
 * nem no horário: vem do serviço, então acompanha o que foi marcado, sempre.
 * Serviço cuja categoria não está no studio cai nas cores do arquivo.
 */
export function etiquetaDoServico(servicoId) {
  const s = estado.servicos.find((x) => x.id === servicoId);
  if (!s) return null;
  const cat = categorias().find((c) => c.id === s.categoria)
    || CATEGORIAS_SERVICO.find((c) => c.id === s.categoria);
  return cat?.cor ? { cor: cat.cor, nome: cat.etiqueta || cat.nome, categoria: cat.id } : null;
}

export function cfg(chave, padrao = null) {
  const r = estado.config.find((c) => c.chave === chave);
  return r ? r.valor : padrao;
}

/**
 * O catálogo de pacotes do studio.
 *
 * Mora dentro de `studio`, no `config`, e não numa tabela nova — assim elas
 * criam e mudam pacote sozinhas, sem ninguém rodar SQL no Supabase, e a página
 * das clientes já enxerga (a vitrine lê `studio` sem login).
 *
 * Sem nada salvo, valem os que a Laura montou, que estão no arquivo.
 */
export function pacotesCatalogo() {
  const lista = (cfg('studio') || {}).pacotes;
  return Array.isArray(lista) ? lista : PACOTES_PADRAO;
}

export async function setPacotesCatalogo(lista) {
  const s = cfg('studio') || {};
  await setCfg('studio', { ...s, pacotes: lista });
}

export async function setCfg(chave, valor) {
  const lista = estado.config;
  const i = lista.findIndex((c) => c.chave === chave);
  const r = { chave, valor };
  if (i >= 0) lista[i] = r; else lista.push(r);
  salvarCache(); notificar();
  subirDepois('config', r);
}

// ─── Inicialização ─────────────────────────────────────────────────────────
export async function iniciar() {
  if (!conectar()) return { estado: 'sem-config' };

  const s = await sessaoAtual();
  if (!s) return { estado: 'sem-sessao' };

  const tinhaCache = carregarCache();
  if (tinhaCache) notificar();

  await recarregar();
  await drenarFila();

  eu = estado.profissionais.find((p) => p.user_id === s.user.id) || null;

  // Só quem está cadastrada como profissional ativa enxerga o studio. Quem
  // criou conta por conta própria fica aqui, sem acesso a nada.
  if (!eu || eu.ativo === false) {
    return { estado: 'sem-acesso', email: s.user.email, inativa: !!eu };
  }

  window.addEventListener('online', drenarFila);
  cliente.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') location.reload(); });

  // Tempo real: o que a Laura fecha aparece na tela da Ju na hora.
  // Só funciona se as tabelas estiverem publicadas no Realtime do Supabase —
  // e tabela nova NÃO entra sozinha. Por isso não dá para depender disto.
  try {
    cliente.channel('alento')
      .on('postgres_changes', { event: '*', schema: 'public' }, () => { sincronizar(); })
      .subscribe();
  } catch { /* segue com a checagem periódica abaixo */ }

  vigiar();

  return { estado: 'pronto' };
}

/**
 * Checagem periódica.
 *
 * É o que garante que um horário marcado pela cliente apareça — mesmo sem o
 * Realtime ligado, mesmo com a aba em segundo plano. Sem ela, o app só
 * descobre novidade quando alguém recarrega a página.
 *
 * O volume é irrisório para um studio de duas pessoas: um punhado de consultas
 * por hora. Com a aba escondida o intervalo dobra, para não gastar bateria.
 */
const VIGIA_ATIVO   = 45_000;
const VIGIA_OCULTO  = 120_000;
// De quanto em quanto tempo vale um pente fino completo. É ele que percebe o
// que foi APAGADO em outro aparelho — uma consulta por data não vê remoção.
const PENTE_FINO    = 10 * 60_000;
let vigiaId = null;
let ultimoPenteFino = Date.now();

function vigiar() {
  const agendar = () => {
    clearTimeout(vigiaId);
    const espera = document.visibilityState === 'visible' ? VIGIA_ATIVO : VIGIA_OCULTO;
    vigiaId = setTimeout(async () => {
      if (navigator.onLine) {
        await drenarFila();
        if (Date.now() - ultimoPenteFino > PENTE_FINO) {
          ultimoPenteFino = Date.now();
          await recarregar();
        } else {
          await sincronizar();
        }
      }
      agendar();
    }, espera);
  };

  // Voltou para a aba: confere na hora, sem esperar o próximo ciclo.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine) sincronizar();
    agendar();
  });

  agendar();
}

export function estaVazio() {
  return estado.servicos.length === 0 && estado.materiais.length === 0;
}

// ═══════════════════════════════════════════════════════════════════════════
// FOTOS DA FICHA
// ═══════════════════════════════════════════════════════════════════════════
// A foto da tricoscopia é dado de saúde da cliente: mora num balde privado, e
// o endereço dela não abre para quem não está logada. Por isso cada exibição
// pede um link assinado, que vence sozinho — e não um endereço fixo que, uma
// vez vazado, vale para sempre.

const BALDE = 'fichas';

/**
 * Encolhe a foto antes de subir.
 *
 * A foto de um celular de hoje tem 4 MB. Vinte fichas com três fotos cada já
 * passam de 200 MB — e, pior que o espaço, é a espera: subir 4 MB no 4G do
 * studio leva mais tempo do que a cliente tem paciência. 1600px de lado maior
 * é mais resolução do que a tela mostra, e sobra para dar zoom na raiz.
 *
 * Se qualquer passo falhar (formato estranho, navegador antigo), sobe o
 * arquivo original: foto grande é melhor que foto nenhuma.
 */
async function encolher(arquivo, lado = 1600, qualidade = 0.82) {
  try {
    if (!/^image\//.test(arquivo.type) || arquivo.type === 'image/gif') return arquivo;
    const bitmap = await createImageBitmap(arquivo);
    const escala = Math.min(1, lado / Math.max(bitmap.width, bitmap.height));
    if (escala === 1 && arquivo.size < 900 * 1024) { bitmap.close?.(); return arquivo; }
    const tela = document.createElement('canvas');
    tela.width = Math.round(bitmap.width * escala);
    tela.height = Math.round(bitmap.height * escala);
    tela.getContext('2d').drawImage(bitmap, 0, 0, tela.width, tela.height);
    bitmap.close?.();
    const blob = await new Promise((ok) => tela.toBlob(ok, 'image/jpeg', qualidade));
    if (!blob || blob.size >= arquivo.size) return arquivo;
    return new File([blob], (arquivo.name || 'foto').replace(/\.\w+$/, '') + '.jpg',
                    { type: 'image/jpeg' });
  } catch { return arquivo; }
}

/** Sobe uma foto e devolve o caminho dela dentro do balde. */
export async function subirFoto(clienteId, arquivo) {
  if (!cliente) throw new Error('Sem conexão com o servidor.');
  const menor = await encolher(arquivo);
  const ext = (menor.type === 'image/jpeg' ? 'jpg'
            : (menor.name || '').split('.').pop() || 'jpg').toLowerCase().slice(0, 5);
  const caminho = `${clienteId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error } = await cliente.storage.from(BALDE)
    .upload(caminho, menor, { contentType: menor.type, upsert: false });
  if (error) throw new Error(explicarFoto(error));
  return caminho;
}

/**
 * Links para ver as fotos, válidos por uma hora.
 *
 * Em lote porque uma ficha com seis fotos faria seis idas ao servidor só para
 * desenhar a tela.
 */
export async function verFotos(caminhos) {
  const limpos = (caminhos || []).filter(Boolean);
  if (!cliente || !limpos.length) return {};
  const { data, error } = await cliente.storage.from(BALDE)
    .createSignedUrls(limpos, 60 * 60);
  if (error || !Array.isArray(data)) return {};
  return Object.fromEntries(data.filter((x) => x.signedUrl).map((x) => [x.path, x.signedUrl]));
}

export async function apagarFoto(caminho) {
  if (!cliente || !caminho) return;
  await cliente.storage.from(BALDE).remove([caminho]);
}

/** O erro do Storage em português — o original fala de bucket e de policy. */
function explicarFoto(erro) {
  const m = String(erro?.message || erro);
  if (/bucket.*not found|not found.*bucket/i.test(m)) {
    return 'O lugar de guardar as fotos ainda não existe no banco. '
         + 'Rode db/atualizar.sql no Supabase e tente de novo.';
  }
  if (/policy|permission|unauthorized|403/i.test(m)) {
    return 'O servidor não deixou guardar a foto. Confira se você está logada como profissional ativa.';
  }
  if (/exceeded|too large|413/i.test(m)) return 'A foto é grande demais mesmo depois de encolher.';
  return 'Não consegui guardar a foto: ' + m;
}
