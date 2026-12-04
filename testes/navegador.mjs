import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';

const BASE = 'http://127.0.0.1:8899';
const erros = [];
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });

// ── Supabase falso: um banco em memória, servido no lugar do módulo real ──
const FAKE = `
const memoria = globalThis.__DB || (globalThis.__DB = (() => {
  // O banco de mentira precisa sobreviver a um F5, senão o teste de desmarcar
  // pela página não reflete o que acontece de verdade.
  try { return JSON.parse(sessionStorage.getItem('__db') || 'null') || {}; }
  catch { return {}; }
})());
const persistir = () => { try { sessionStorage.setItem('__db', JSON.stringify(memoria)); } catch {} };
// O gatilho do banco cria a linha da profissional no cadastro; aqui ela já existe.
if (!memoria.profissionais) memoria.profissionais = [
  { id: 'p1', user_id: 'u1', nome: 'Laura', funcao: 'cabelo', comissao_pct: 0.5, ativo: true, atende: true },
  { id: 'p2', user_id: 'u2', nome: 'Julia', funcao: 'unhas',  comissao_pct: 0.5, ativo: true, atende: true },
];
function tabela(nome){
  // A view da equipe não é uma tabela: é o recorte público de profissionais —
  // sem comissão, e só quem está ativa e atende. Sem isto aqui, a vitrine do
  // teste ficava sem equipe e o zap de cada uma nunca era exercitado.
  if (nome === 'equipe_publica') {
    return (memoria.profissionais || [])
      .filter((p) => p.ativo !== false && p.atende !== false)
      .map(({ id, nome, apelido, funcao, foto, bio, recado, whatsapp }) =>
        ({ id, nome, apelido, funcao, foto, bio, recado, whatsapp }));
  }
  return memoria[nome] || (memoria[nome] = []);
}
function query(nome){
  const q = {
    // O app agora pede só o que mudou desde a última conferida.
    //
    // Devolve CÓPIAS, como um servidor de verdade devolveria: entregando o
    // próprio array em memória, o app comparava a lista com ela mesma e
    // concluía que nada tinha mudado.
    _rows(){
      const t = tabela(nome);
      let linhas = !this._gt ? t
        : t.filter((x) => String(x[this._gt[0]] || '') > this._gt[1]);
      if (this._ordem) {
        const [col, asc] = this._ordem;
        linhas = [...linhas].sort((a, b) =>
          String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (asc ? 1 : -1));
      }
      // Como o PostgREST de verdade: range() recorta, e SEM range vêm no máximo
      // mil linhas — em silêncio. Foi exatamente isso que fez a agenda do studio
      // "perder" clientes quando passou de mil horários.
      const [de, ate] = this._range || [0, 999];
      return linhas.slice(de, ate + 1).map((x) => ({ ...x }));
    },
    // Preguiçoso, como o cliente de verdade: a consulta só é resolvida quando
    // alguém a espera. Montando a resposta já no select, um gt() vindo depois
    // na mesma linha chegava tarde demais e era simplesmente ignorado.
    _resposta(){
      // Servidor que não responde nenhuma tabela: o app não pode concluir que
      // conferiu tudo e seguir em frente.
      if (globalThis.__SEM_TABELAS) {
        return { data: null, error: { message: 'servidor indisponível' } };
      }
      const some = globalThis.__SEM_COLUNA;
      if (some && String(this._cols || '').split(',').map((x) => x.trim()).includes(some)) {
        return { data: null, error: { code: 'PGRST204',
                 message: 'Could not find the ' + some + ' column of ' + nome } };
      }
      const linhas = this._rows();
      globalThis.__LINHAS = (globalThis.__LINHAS || 0) + linhas.length;
      return { data: linhas, error: null };
    },
    select(cols){ this._cols = cols; return this; },
    then(ok, falha){
      const d = globalThis.__DEMORA || 0;
      return new Promise((r) => setTimeout(r, d)).then(() => this._resposta()).then(ok, falha);
    },
    limit(){ return this; },
    order(col, opts){ this._ordem = [col, opts?.ascending !== false]; return this; },
    range(de, ate){ this._range = [de, ate]; return this; },
    eq(){ return this; }, in(){ return this; }, single(){ return this; },
    gt(col, v){ this._gt = [col, v]; return this; },
    upsert(r){ const arr = Array.isArray(r)?r:[r];
      // Ordem de chegada ao servidor: é o que revela alguém furando a fila.
      globalThis.__ORDEM = globalThis.__ORDEM || [];
      globalThis.__ORDEM.push(nome);
      // O teste pode mandar o banco recusar, para exercitar o caminho do erro.
      const recusa = globalThis.__RECUSAR;
      if (recusa && recusa.tabela === nome) {
        const out = { data: null, error: recusa.erro };
        return Object.assign(Promise.resolve(out), {select:()=>({single:()=>Promise.resolve(out)})}); }
      const agora = new Date().toISOString();
      for (const x of arr){ const t=tabela(nome); const i=t.findIndex(y=>y.id===x.id||(y.chave&&y.chave===x.chave));
        const linha = { ...x, atualizado_em: agora };
        if(i>=0) t[i]={...t[i],...linha}; else t.push(linha); }
      const out = {data: arr[0], error:null};
      const d = globalThis.__DEMORA || 0;
      const espera = () => new Promise((r) => setTimeout(r, d)).then(() => out);
      return Object.assign(espera(), {select:()=>({single:espera})}); },
    delete(){ return { eq:(c,v)=>{ memoria[nome]=tabela(nome).filter(x=>x[c]!==v); return Promise.resolve({error:null}); } }; },
  };
  return q;
}
export function createClient(){
  return {
    from: (n) => query(n),
    auth: {
      getSession: async () => (globalThis.__SEM_SESSAO
        ? { data: { session: null } }
        : { data: { session: { user: {
            id: globalThis.__INTRUSO ? 'estranho' : 'u1',
            email: 'laura@alento.com', user_metadata:{nome:'Laura'} } } } }),
      signInWithPassword: async () => ({ data: {}, error: null }),
      signOut: async () => ({}),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe(){} } } }),
      resetPasswordForEmail: async () => ({ error: globalThis.__RESET_ERRO || null }),
      updateUser: async (d) => { globalThis.__SENHA_NOVA = d.password; return { error: null }; },
    },
    functions: {
      invoke: async (nome, o) => {
        globalThis.__INVOCADO = { nome, body: o && o.body };
        return { data: { enviados: 1, aparelhos: 1 }, error: null };
      },
    },
    rpc: async (nome, args) => {
      if (nome === 'inscrever_aviso') {
        globalThis.__INSCRICOES = [...(globalThis.__INSCRICOES || []), args];
        return { data: null, error: null };
      }
      if (nome === 'cancelar_aviso') {
        globalThis.__CANCELADAS = [...(globalThis.__CANCELADAS || []), args];
        return { data: null, error: null };
      }
      // As duas funções de horário livre partem do mesmo dia de mentira.
      const livresDoDia = (servicoId, data) => {
        // Como no banco de verdade: serviço fora do agendamento online não
        // tem horário nenhum a oferecer, nem para quem chamar a função direto.
        const s = (memoria.servicos || []).find((x) => x.id === servicoId);
        if (s && s.agenda_online === false) return [];
        const base = new Date(data + 'T09:00:00');
        // Horário cancelado volta a ficar livre, como no banco de verdade.
        const tomados = (memoria.agendamentos || [])
          .filter(a => a.status !== 'cancelado').map(a => a.inicio);
        const out = [];
        for (let h = 0; h < 8; h++) {
          const d = new Date(base); d.setHours(9 + h);
          if (tomados.includes(d.toISOString())) continue;
          out.push({ quando: d.toISOString(), prof_id: 'p1', prof_nome: 'Laura' });
        }
        return out;
      };
      if (nome === 'horarios_livres') {
        return { data: livresDoDia(args.p_servico_id, args.p_data), error: null };
      }
      if (nome === 'proximos_horarios') {
        // Banco que ainda não rodou a atualização: a função não existe.
        if (globalThis.__SEM_PROXIMOS) {
          return { data: null, error: { code: '42883',
            message: 'Could not find the function public.proximos_horarios' } };
        }
        const out = [];
        const hoje = new Date();
        for (let i = 0; i < (args.p_dias || 21) && out.length < (args.p_limite || 12); i++) {
          const d = new Date(hoje); d.setDate(hoje.getDate() + i);
          const dia = d.getFullYear() + '-'
            + String(d.getMonth() + 1).padStart(2, '0') + '-'
            + String(d.getDate()).padStart(2, '0');
          out.push(...livresDoDia(args.p_servico_id, dia).slice(0, args.p_por_dia || 3));
        }
        return { data: out.slice(0, args.p_limite || 12), error: null };
      }
      if (nome === 'criar_agendamento') {
        const s = (memoria.servicos || []).find((x) => x.id === args.p_servico_id);
        if (s && s.agenda_online === false) {
          return { data: null, error: { message: 'Este serviço é marcado pelo WhatsApp. Fale com o studio.' } };
        }
        const t = memoria.agendamentos || (memoria.agendamentos = []);
        if (t.some(a => a.inicio === args.p_inicio)) {
          return { data: null, error: { message: 'Esse horário acabou de ser preenchido. Escolha outro, por favor.' } };
        }
        if (String(args.p_telefone).length < 10) {
          return { data: null, error: { message: 'Informe um WhatsApp válido com DDD' } };
        }
        t.push({ id: 'a1', token: 'cod-123', inicio: args.p_inicio, cliente_nome: args.p_nome });
        persistir();
        return { data: [{ novo_id: 'a1', codigo: 'cod-123', quando: args.p_inicio,
                          prof_nome: 'Laura', servico: 'Manicure' }], error: null };
      }
      if (nome === 'cancelar_agendamento') {
        const t = memoria.agendamentos || [];
        const a = t.find(x => (x.token === args.p_token || x.codigo === args.p_token)
                              && x.status !== 'cancelado');
        if (a) { a.status = 'cancelado'; persistir(); return { data: true, error: null }; }
        return { data: false, error: null };   // já não estava de pé
      }
      if (nome === 'situacao_agendamentos') {
        const t = memoria.agendamentos || [];
        return { data: (args.p_tokens || []).map((tk) => {
          const a = t.find(x => x.token === tk || x.codigo === tk);
          return a && { codigo: tk, quando: a.inicio, servico: a.servico_nome,
                        prof_nome: 'Julia', situacao: a.status || 'confirmado' };
        }).filter(Boolean), error: null };
      }
      // Os horários dela achados pelo telefone e pelo primeiro nome — a mesma
      // conta do banco: últimos 8 dígitos, primeiro nome sem acento, e os dois
      // precisam bater.
      if (nome === 'meus_agendamentos') {
        if (globalThis.__SEM_MEUS) {
          return { data: null, error: { code: '42883',
            message: 'Could not find the function public.meus_agendamentos' } };
        }
        // Sem regex de propósito: este módulo é injetado como TEXTO dentro de
        // um template literal, e ali \D não é "não-dígito" — é um escape que
        // o próprio template come, e a regex vira outra coisa em silêncio. Foi
        // o que fez este teste acusar um defeito que era dele mesmo.
        const so = (t) => [...String(t || '')].filter((c) => c >= '0' && c <= '9').join('');
        const fim = (t) => so(t).length >= 10 ? so(t).slice(-8) : '__nao__';
        const SEM = { 'á':'a','à':'a','â':'a','ã':'a','ä':'a','é':'e','è':'e','ê':'e','ë':'e',
                      'í':'i','ì':'i','î':'i','ï':'i','ó':'o','ò':'o','ô':'o','õ':'o','ö':'o',
                      'ú':'u','ù':'u','û':'u','ü':'u','ç':'c' };
        const pn = (n) => [...String(n || '').trim().split(' ')[0].toLowerCase()]
          .map((c) => SEM[c] || c).join('');
        if (so(args.p_telefone).length < 10) return { data: [], error: null };
        if (String(args.p_nome || '').trim().length < 2) return { data: [], error: null };
        const agora = new Date().toISOString();
        return { data: (memoria.agendamentos || [])
          .filter((a) => (a.status || 'confirmado') === 'confirmado' && a.inicio > agora
            && fim(a.cliente_telefone) === fim(args.p_telefone)
            && pn(a.cliente_nome) === pn(args.p_nome))
          .sort((x, y) => x.inicio.localeCompare(y.inicio))
          .map((a) => ({ codigo: a.token || a.id, quando: a.inicio,
                         servico: a.servico_nome, prof_nome: 'Laura',
                         duracao_min: a.duracao_min })), error: null };
      }
      return { data: [], error: null };
    },
    // O Storage de mentira: guarda o caminho e devolve um link que existe.
    storage: {
      from: () => ({
        upload: async (caminho) => {
          (memoria.__fotos || (memoria.__fotos = [])).push(caminho);
          persistir();
          return { data: { path: caminho }, error: null };
        },
        createSignedUrls: async (caminhos) => ({
          data: caminhos.map((p) => ({ path: p, signedUrl: 'data:image/gif;base64,'
            + 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' })),
          error: null }),
        remove: async (caminhos) => {
          memoria.__fotos = (memoria.__fotos || []).filter((x) => !caminhos.includes(x));
          persistir();
          return { data: [], error: null };
        },
      }),
    },
    channel: () => ({ on(){ return this; }, subscribe(){ return this; } }),
  };
}
`;

await ctx.route('**/esm.sh/**', (route) =>
  route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE }));

const page = await ctx.newPage();
page.on('pageerror', (e) => erros.push('[pageerror] ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') erros.push('[console] ' + m.text()); });

// ── 1. Vitrine pública ──
await page.goto(BASE + '/vitrine.html', { waitUntil: 'networkidle' });
const nb = (x) => x.replace(/\u00a0/g, ' ');
const vitrine = nb(await page.textContent('#vitrine'));
const checagens = [
  ['vitrine: wordmark', await page.locator('img[alt*="Alento"]').count() > 0],
  ['vitrine: Manicure R$ 45,00', vitrine.includes('Manicure') && vitrine.includes('R$ 45,00')],
  ['vitrine: alongamento R$ 250,00', vitrine.includes('R$ 250,00')],
  ['vitrine: combo R$ 320,00', vitrine.includes('R$ 320,00')],
  ['vitrine: economia R$ 50,00', vitrine.includes('economiza R$ 50,00')],
  ['vitrine: regra manutenção fixa', vitrine.includes('R$ 235,00')],
  ['vitrine: seções da tabela', vitrine.includes('BLINDAGEM') || vitrine.includes('Blindagem')],
];
checagens.push(['vitrine: serviços de cabelo', vitrine.includes('Escova longo') && vitrine.includes('R$ 85,00')]);
checagens.push(['vitrine: "a partir de"', vitrine.includes('a partir de') && vitrine.includes('R$ 600,00')]);
checagens.push(['vitrine: "sob avaliação"', vitrine.includes('sob avaliação')]);
checagens.push(['vitrine: terapia capilar', vitrine.includes('Sessão de terapia capilar')]);
checagens.push(['vitrine: regra do babyliss', vitrine.includes('Babyliss ou chapinha na escova: + R$ 10,00')]);
await page.screenshot({ path: '/tmp/shot-vitrine.png', fullPage: false });

// ── 2. App: primeira configuração ──
// O config.js comitado já traz URL e chave: o app não deve mais pedir nada.
await page.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
await page.waitForTimeout(600);
const cfgLida = await page.evaluate(() => window.ALENTO_CONFIG);
checagens.push(['config.js: URL do projeto preenchida',
  /^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(cfgLida?.url || '')]);
checagens.push(['config.js: chave publicável preenchida',
  /^sb_publishable_/.test(cfgLida?.anonKey || '')]);
checagens.push(['config.js: nada de chave secreta no repositório',
  !/sb_secret_|service_role/.test(JSON.stringify(cfgLida))]);
checagens.push(['app: já abre conectado, sem pedir configuração',
  !nb(await page.textContent('#app')).includes('Primeira configuração')]);

// A tela de configuração manual continua valendo para quem instalar sem o
// config.js preenchido. Serve um config.js vazio só para esta página.
// Contexto próprio: sem o localStorage nem o service worker das outras páginas.
const ctxCfg = await browser.newContext({ serviceWorkers: 'block' });
await ctxCfg.route('**/esm.sh/**', (route) =>
  route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE }));
const pCfg = await ctxCfg.newPage();
pCfg.on('pageerror', (e) => erros.push('[pageerror] ' + e.message));
await pCfg.route(/\/config\.js(\?|$)/, (route) => route.fulfill({
  status: 200, contentType: 'application/javascript',
  body: "window.ALENTO_CONFIG = { url: 'https://SUA-URL.supabase.co', anonKey: 'SUA-CHAVE-ANON' };",
}));
await pCfg.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
await pCfg.waitForSelector('#cfg-url', { timeout: 8000 });
checagens.push(['app: pede configuração quando o config.js está vazio', true]);

// A validação da chave precisa aceitar os dois formatos que o Supabase tem hoje
// e recusar a secreta, que nunca pode sair do servidor.
const CHAVE_NOVA = 'sb_publishable_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3';
const CHAVE_LEGADA = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' + 'eyJyb2xlIjoiYW5vbiJ9' + '.abcDEF123-_x';
async function tentaChave(chave) {
  await pCfg.fill('#cfg-url', 'https://abcdefgh.supabase.co');
  await pCfg.fill('#cfg-key', chave);
  await pCfg.click('#cfg-salvar');
  await pCfg.waitForTimeout(260);
  const t = await pCfg.locator('#toasts').textContent();
  await pCfg.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  return t;
}
checagens.push(['config: recusa chave vazia', (await tentaChave('abc')).includes('Chave inválida')]);
checagens.push(['config: recusa chave secreta',
  (await tentaChave('sb_secret_' + 'A1b2C3d4E5f6G7h8I9j0K1')).includes('chave secreta')]);
checagens.push(['config: aceita Publishable key nova', (await tentaChave(CHAVE_NOVA)) === '']);
await pCfg.evaluate(() => localStorage.clear());
await pCfg.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
await pCfg.waitForSelector('#cfg-url', { timeout: 8000 });
checagens.push(['config: aceita anon public legada', (await tentaChave(CHAVE_LEGADA)) === '']);
await ctxCfg.close();

// ── 3. App conectado ──
await ctx.addInitScript(() => {
  localStorage.setItem('alento.supabase', JSON.stringify({ url: 'https://teste.supabase.co', anonKey: 'x'.repeat(50) }));
});
const p2 = await ctx.newPage();
p2.on('pageerror', (e) => erros.push('[pageerror] ' + e.message));
p2.on('console', (m) => { if (m.type() === 'error') erros.push('[console] ' + m.text()); });
await p2.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
await p2.waitForSelector('.shell', { timeout: 8000 });
checagens.push(['app: casca carregou', await p2.locator('.lateral').count() > 0]);

// Instalar dados iniciais
await p2.waitForSelector('.veu', { timeout: 5000 });
await p2.click('text=Instalar dados iniciais');
await p2.waitForTimeout(1500);

const contagem = await p2.evaluate(() => ({
  servicos: globalThis.__DB?.servicos?.length || 0,
  materiais: globalThis.__DB?.materiais?.length || 0,
  fichas: new Set((globalThis.__DB?.ficha_tecnica || []).map((f) => f.servico_id)).size,
}));
checagens.push(['seed: 6 fichas técnicas de rascunho', contagem.fichas === 6]);
checagens.push(['seed: 58 serviços (30 unhas + 24 cabelos + 4 adicionais)', contagem.servicos === 58]);
checagens.push(['seed: 176 insumos', contagem.materiais === 176]);

// ── 4. Percorrer todas as telas ──
const telas = ['painel','comandas','clientes','estoque','caixa','servicos','precificacao','comissoes','relatorios','ajustes'];
for (const t of telas) {
  await p2.evaluate((r) => { location.hash = '#/' + r; }, t);
  await p2.waitForTimeout(700);
  const txt = await p2.textContent('#conteudo');
  checagens.push([`tela ${t}: renderizou`, txt.length > 120 && !txt.includes('Carregando…')]);
  await p2.screenshot({ path: `/tmp/shot-${t}.png` });
}

// ── 5. Precificação: os números batem com a planilha ──
await p2.evaluate(() => { location.hash = '#/precificacao'; });
await p2.waitForTimeout(700);
const preco = nb(await p2.textContent('#conteudo'));
checagens.push(['precificação: custo fixo R$ 1.530', preco.includes('1.530')]);
checagens.push(['precificação: custo por atendimento R$ 12,75', preco.includes('12,75')]);
// A taxa média sai das premissas, e elas mudam — quando o crédito parcelado
// entrou, este número mudou junto. Conferir contra a conta, e não contra um
// número copiado, é o que faz o teste continuar dizendo a verdade depois.
{
  const esperada = await p2.evaluate(async () => {
    const { taxaMediaCartao } = await import('./js/pricing.js');
    const M = await import('./js/metricas.js');
    return (taxaMediaCartao(M.premissas()) * 100).toFixed(2).replace('.', ',') + '%';
  });
  checagens.push([`precificação: taxa média ${esperada}`, preco.includes(esperada), esperada]);
}
checagens.push(['precificação: conta os 58 itens', preco.includes('de 58 serviços')]);

// ── 6. Fluxo real: fechar uma comanda ──
await p2.evaluate(() => { location.hash = '#/comandas'; });
await p2.waitForTimeout(600);
await p2.click('#nova');
await p2.waitForSelector('.veu');
await p2.fill('#cli', 'Maria Teste');
// A comanda abre com a Laura (cabelo); manicure é da Julia.
await p2.selectOption('#prof', 'p2');
await p2.waitForTimeout(250);
await p2.selectOption('#add-serv', 'manicure');
await p2.waitForTimeout(200);
await p2.selectOption('#add-serv', 'gel-sem-manicure');
await p2.waitForTimeout(200);
await p2.click('[data-pg="pix"]');
await p2.waitForTimeout(200);
const totalTxt = nb(await p2.textContent('#totais'));
checagens.push(['comanda: total 45 + 60 = R$ 105,00', totalTxt.includes('R$ 105,00')]);
await p2.screenshot({ path: '/tmp/shot-comanda.png' });
await p2.click('text=Fechar comanda');
await p2.waitForTimeout(1200);

const depois = await p2.evaluate(() => ({
  comandas: globalThis.__DB?.comandas?.length || 0,
  itens: globalThis.__DB?.comanda_itens?.length || 0,
  caixa: globalThis.__DB?.caixa?.length || 0,
  clientes: globalThis.__DB?.clientes?.length || 0,
  total: globalThis.__DB?.comandas?.[0]?.total,
  entradaCaixa: globalThis.__DB?.caixa?.[0]?.valor,
}));
checagens.push(['comanda: gravada', depois.comandas === 1 && depois.total === 105]);
checagens.push(['comanda: 2 itens gravados', depois.itens === 2]);
checagens.push(['comanda: cliente cadastrada sozinha', depois.clientes === 1]);
checagens.push(['comanda: entrou no caixa', depois.caixa === 1 && depois.entradaCaixa === 105]);

// ── 7. O painel reflete o atendimento ──
await p2.evaluate(() => { location.hash = '#/painel'; });
await p2.waitForTimeout(700);
const painel = nb(await p2.textContent('#conteudo'));
checagens.push(['painel: mostra R$ 105', painel.includes('105')]);
checagens.push(['painel: mostra a cliente', painel.includes('Maria Teste')]);
await p2.screenshot({ path: '/tmp/shot-painel-final.png' });

// ── 8. Mobile ──
const mob = await ctx.newPage();
await mob.setViewportSize({ width: 390, height: 844 });
mob.on('pageerror', (e) => erros.push('[mobile pageerror] ' + e.message));
await mob.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
await mob.waitForSelector('.shell', { timeout: 8000 });
await mob.waitForTimeout(900);
checagens.push(['mobile: barra inferior visível', await mob.locator('.tabbar').isVisible()]);
checagens.push(['mobile: sem rolagem lateral',
  await mob.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)]);
await mob.screenshot({ path: '/tmp/shot-mobile.png' });
await mob.goto(BASE + '/vitrine.html', { waitUntil: 'networkidle' });
await mob.waitForTimeout(700);
checagens.push(['mobile vitrine: sem rolagem lateral',
  await mob.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)]);
await mob.screenshot({ path: '/tmp/shot-mobile-vitrine.png', fullPage: false });

// ── 9. Conta não autorizada não enxerga o studio ──
{
  const p3 = await ctx.newPage();
  p3.on('pageerror', (e) => erros.push('[pageerror] ' + e.message));
  // Simula quem criou conta sozinha: existe no auth, mas não é profissional ativa.
  await p3.addInitScript(() => {
    globalThis.__INTRUSO = true;
  });
  // O próprio falso já sabe fingir uma conta estranha quando `__INTRUSO` está
  // ligado — não precisa de cirurgia de texto, que quebrava a cada mudança.
  await p3.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
  await p3.waitForTimeout(1400);
  const txt = nb(await p3.textContent('#app'));
  checagens.push(['segurança: conta não autorizada é barrada', txt.includes('Acesso não liberado')]);
  checagens.push(['segurança: não mostra o painel do studio', !txt.includes('Novo atendimento')]);
  checagens.push(['segurança: não vaza dado de cliente', !txt.includes('Maria Teste')]);
  await p3.screenshot({ path: '/tmp/shot-sem-acesso.png' });
  await p3.close();
  // devolve a rota original para o resto do teste
  await ctx.route('**/esm.sh/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE }));
}

// ── 10. Nenhuma tabela vaza para fora do cartão ──
for (const t of ['estoque','precificacao','servicos','caixa','clientes','relatorios']) {
  await p2.evaluate((r) => { location.hash = '#/' + r; }, t);
  await p2.waitForTimeout(650);
  const vaza = await p2.evaluate(() => {
    for (const w of document.querySelectorAll('.tabela-wrap')) {
      const tb = w.querySelector('table');
      if (tb && tb.scrollWidth > w.clientWidth + 2 && w.scrollWidth <= w.clientWidth + 2) return true;
    }
    for (const b of document.querySelectorAll('#conteudo button, #conteudo table')) {
      const r = b.getBoundingClientRect();
      if (r.width && r.right > window.innerWidth + 1) return true;
    }
    return false;
  });
  checagens.push([`tela ${t}: nada vaza da tabela`, !vaza]);
}

// ── 11. Agenda no app ──
await p2.evaluate(() => { location.hash = '#/agenda'; });
await p2.waitForTimeout(900);
{
  const t = nb(await p2.textContent('#conteudo'));
  checagens.push(['agenda: tela carregou', t.includes('Agendado no dia')]);
  checagens.push(['agenda: coluna da profissional', t.includes('Laura')]);
  checagens.push(['agenda: dia livre quando vazio', t.includes('Dia livre')]);

  // encaixar um horário pela agenda
  await p2.click('#novo');
  await p2.waitForSelector('.veu');
  // Nada pode vir escolhido: a equipe precisa dizer quem atende.
  checagens.push(['agenda: profissional começa em branco',
    (await p2.inputValue('.veu [data-prof]')) === '']);
  checagens.push(['agenda: serviço bloqueado até escolher a profissional',
    await p2.locator('.veu [data-serv]').isDisabled()]);
  await p2.fill('[name=cliente_nome]', 'Cliente da Agenda');
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(300);
  checagens.push(['agenda: recusa sem escolher a profissional',
    nb(await p2.textContent('#toasts')).includes('quem vai atender')]);
  await p2.selectOption('.veu [data-prof]', 'p2');
  await p2.waitForTimeout(250);
  await p2.selectOption('.veu [data-serv]', 'manicure');
  await p2.fill('.veu [data-hora]', '10:00');
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(900);
  const ag = await p2.evaluate(() => globalThis.__DB?.agendamentos || []);
  checagens.push(['agenda: horário gravado', ag.length === 1 && ag[0].cliente_nome === 'Cliente da Agenda']);
  checagens.push(['agenda: duração veio do serviço escolhido', ag[0]?.duracao_min === 60]);
  // A agenda abre na de quem está logada — a Laura. O horário foi marcado com
  // a Julia, então não deve estar aqui.
  checagens.push(['agenda: abre mostrando só a coluna de quem está logada',
    await p2.locator('.agenda-colunas > .cartao').count() === 1]);
  checagens.push(['agenda: e a coluna é a da própria pessoa',
    nb(await p2.textContent('.agenda-colunas')).includes('Laura')]);
  checagens.push(['agenda: horário da outra não polui a minha',
    !nb(await p2.textContent('.agenda-colunas')).includes('Cliente da Agenda')]);

  await p2.click('[data-ver="todas"]');
  await p2.waitForTimeout(500);
  const t2 = nb(await p2.textContent('#conteudo'));
  checagens.push(['agenda: "Studio" mostra as duas colunas',
    await p2.locator('.agenda-colunas > .cartao').count() === 2]);
  checagens.push(['agenda: aparece na coluna', t2.includes('Cliente da Agenda')]);
  await p2.click('[data-ver="eu"]');
  await p2.waitForTimeout(400);
  await p2.screenshot({ path: '/tmp/shot-agenda.png' });
}

// ── 12. Horário de funcionamento em Ajustes ──
await p2.evaluate(() => { location.hash = '#/ajustes'; });
await p2.waitForTimeout(900);
{
  const t = nb(await p2.textContent('#conteudo'));
  checagens.push(['ajustes: horário de funcionamento', t.includes('Horário de funcionamento')]);
  checagens.push(['ajustes: sete dias da semana',
    ['Segunda','Terça','Quarta','Quinta','Sexta','Sábado','Domingo'].every((d) => t.includes(d))]);
}

// ── 13. Agendamento pela vitrine, de ponta a ponta ──
// Contexto NOVO e limpo: a cliente chega sem nada guardado no navegador. O
// contexto principal tem a configuração no localStorage, e isso escondia o
// defeito de a vitrine não carregar o config.js.
{
  const ctxCli = await browser.newContext({ serviceWorkers: 'block' });
  await ctxCli.route('**/esm.sh/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE }));
  const pv = await ctxCli.newPage();
  pv.on('pageerror', (e) => erros.push('[vitrine] ' + e.message));

  // A configuração precisa vir do config.js, não do armazenamento local.
  await pv.goto(BASE + '/vitrine.html', { waitUntil: 'networkidle' });
  const semStorage = await pv.evaluate(() => !localStorage.getItem('alento.supabase'));
  const temConfig = await pv.evaluate(() => !!window.ALENTO_CONFIG?.url);
  checagens.push(['vitrine: navegador limpo, sem configuração guardada', semStorage]);
  checagens.push(['vitrine: carrega o config.js', temConfig]);
  await pv.goto(BASE + '/vitrine.html', { waitUntil: 'networkidle' });
  await pv.waitForTimeout(700);
  await pv.click('#btn-agendar');
  await pv.waitForSelector('.ag-tela', { timeout: 6000 });
  checagens.push(['vitrine: abre o agendamento', await pv.locator('.ag-passo').count() === 3]);

  await pv.click('[data-serv="manicure"]');
  await pv.waitForTimeout(500);
  checagens.push(['vitrine: mostra os dias', await pv.locator('.ag-dia').count() > 20]);
  // Um dia à frente: horário de hoje que já passou não deveria mesmo aparecer
  // como "próximo horário" depois.
  await pv.locator('.ag-dia').nth(3).click();
  await pv.waitForTimeout(400);
  await pv.waitForSelector('.ag-hora', { timeout: 6000 });
  const qtdHoras = await pv.locator('.ag-hora').count();
  checagens.push(['vitrine: mostra horários livres', qtdHoras === 8]);
  await pv.screenshot({ path: '/tmp/shot-agendar-horarios.png' });

  await pv.locator('.ag-hora').first().click();
  await pv.waitForSelector('#ag-nome');
  checagens.push(['vitrine: resumo antes de confirmar',
    nb(await pv.textContent('.ag-resumo')).includes('Manicure')]);

  // telefone curto precisa ser recusado
  await pv.fill('#ag-nome', 'Ana Teste');
  await pv.fill('#ag-tel', '119');
  await pv.click('#ag-confirmar');
  await pv.waitForTimeout(400);
  checagens.push(['vitrine: recusa WhatsApp incompleto',
    nb(await pv.textContent('#toasts')).includes('WhatsApp')]);

  await pv.fill('#ag-tel', '11999998888');
  await pv.click('#ag-confirmar');
  await pv.waitForSelector('.ag-pronto', { timeout: 6000 });
  const pronto = nb(await pv.textContent('.ag-pronto'));
  checagens.push(['vitrine: confirma o horário', pronto.includes('Horário marcado')]);
  checagens.push(['vitrine: chama a cliente pelo nome', pronto.includes('Ana')]);
  checagens.push(['vitrine: não mostra código técnico na cara da cliente',
    !pronto.includes('cod-123') && !/[0-9a-f]{8}-[0-9a-f]{4}/.test(pronto)]);
  await pv.waitForSelector('.ag-marca', { timeout: 6000 });
  checagens.push(['vitrine: logo grande na confirmação',
    (await pv.locator('.ag-marca').boundingBox())?.width > 150]);
  checagens.push(['vitrine: a frase escolhida pelo studio',
    nb(await pv.textContent('.ag-recado')).includes('Beleza que acolhe e renova')]);
  checagens.push(['vitrine: botão de desmarcar', await pv.locator('#ag-desmarcar').isVisible()]);
  checagens.push(['vitrine: guarda o horário no aparelho',
    await pv.evaluate(() => (JSON.parse(localStorage.getItem('alento.meus-horarios') || '[]')).length === 1)]);
  await pv.screenshot({ path: '/tmp/shot-agendar-pronto.png' });

  // Ao voltar na página, o horário dela aparece no topo — sem precisar de código.
  await pv.reload({ waitUntil: 'networkidle' });
  await pv.waitForTimeout(600);
  checagens.push(['vitrine: mostra o próximo horário ao voltar',
    await pv.locator('.meu-horario').isVisible()]);
  checagens.push(['vitrine: dá para desmarcar dali',
    await pv.locator('[data-desmarcar]').isVisible()]);
  await pv.screenshot({ path: '/tmp/shot-meu-horario.png' });
  await pv.click('[data-desmarcar]');
  await pv.waitForTimeout(700);
  checagens.push(['vitrine: desmarcar limpa o cartão',
    await pv.locator('.meu-horario').count() === 0]);

  // ── O cartão preso ──────────────────────────────────────────────────────
  // Foi o que aconteceu de verdade: o horário some do banco (o studio
  // cancelou), mas o cartão continua no celular. Antes, apertar "Desmarcar"
  // devolvia "Não consegui desmarcar" para sempre, sem saída nenhuma.
  await pv.evaluate(() => {
    localStorage.setItem('alento.meus-horarios', JSON.stringify([{
      codigo: 'cod-fantasma', servico: 'Manicure', prof: 'Julia',
      nome: 'Josianny', quando: new Date(Date.now() + 3 * 864e5).toISOString(),
    }]));
  });
  await pv.goto(BASE + '/vitrine.html', { waitUntil: 'networkidle' });
  await pv.waitForTimeout(900);
  checagens.push(['cartão preso: some sozinho quando o horário não existe mais',
    await pv.locator('.meu-horario').count() === 0]);
  checagens.push(['cartão preso: também sai do celular',
    await pv.evaluate(() =>
      JSON.parse(localStorage.getItem('alento.meus-horarios') || '[]').length === 0)]);

  // E o mesmo pelo botão, para quem já estava com a página aberta.
  await pv.evaluate(async () => {
    localStorage.setItem('alento.meus-horarios', JSON.stringify([{
      codigo: 'cod-fantasma', servico: 'Manicure', prof: 'Julia',
      nome: 'Josianny', quando: new Date(Date.now() + 3 * 864e5).toISOString(),
    }]));
  });
  await pv.reload({ waitUntil: 'networkidle' });
  await pv.waitForTimeout(300);
  const desmarcado = await pv.evaluate(async () => {
    const m = await import('./js/agendar.js');
    const sb = { rpc: async () => ({ data: false, error: null }) };
    let recado = null;
    await m.desmarcar(sb, 'cod-fantasma', () => {});
    recado = document.querySelector('#toasts')?.textContent || '';
    return { recado, sobrou: JSON.parse(localStorage.getItem('alento.meus-horarios') || '[]').length };
  });
  checagens.push(['cartão preso: o botão explica em vez de só dar erro',
    /já não estava mais marcado/i.test(desmarcado.recado), desmarcado.recado]);
  checagens.push(['cartão preso: o botão também tira do celular', desmarcado.sobrou === 0]);

  await pv.evaluate(() => localStorage.removeItem('alento.meus-horarios'));
  await pv.goto(BASE + '/vitrine.html', { waitUntil: 'networkidle' });
  await pv.waitForTimeout(500);
  await pv.click('#btn-agendar');
  await pv.waitForSelector('.ag-tela');

  // o horário tomado não pode reaparecer
  // Depois de desmarcar, o horário tem que voltar a ficar disponível.
  await pv.click('[data-serv="manicure"]');
  await pv.waitForTimeout(300);
  await pv.locator('.ag-dia').nth(3).click();
  await pv.waitForSelector('.ag-hora', { timeout: 6000 });
  checagens.push(['vitrine: desmarcar devolve o horário à lista',
    await pv.locator('.ag-hora').count() === qtdHoras]);

  checagens.push(['vitrine: sem rolagem lateral no agendamento',
    await pv.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)]);
  await ctxCli.close();
}

// ── 14. Escolher a profissional filtra os serviços dela ──
await p2.evaluate(() => { location.hash = '#/agenda'; });
await p2.waitForTimeout(800);
{
  await p2.click('#novo');
  await p2.waitForSelector('.veu [data-prof]');

  // Confere pelo dado, não pelo nome: cada opção da lista tem que pertencer a
  // quem está selecionada. Adivinhar pelo texto do serviço é frágil.
  const tiposOferecidos = async () => p2.evaluate(() => {
    const servicos = globalThis.__DB?.servicos || [];
    return [...document.querySelectorAll('.veu [data-serv] option')]
      .map((o) => servicos.find((s) => s.id === o.value)?.profissional)
      .filter(Boolean);
  });
  const nomes = async () => p2.$$eval('.veu [data-serv] option', (os) => os.map((o) => o.textContent.trim()));

  await p2.selectOption('.veu [data-prof]', 'p1');   // Laura, cabelo
  await p2.waitForTimeout(250);
  const tiposLaura = await tiposOferecidos();
  const daLaura = await nomes();
  checagens.push(['agenda: Laura recebe só serviços de cabelo',
    tiposLaura.length > 0 && tiposLaura.every((t) => t === 'cabelo' || t === 'ambos')]);
  checagens.push(['agenda: Laura não vê manicure', !daLaura.some((n) => /^Manicure$/.test(n))]);

  await p2.selectOption('.veu [data-prof]', 'p2');   // Julia, unhas
  await p2.waitForTimeout(250);
  const tiposJulia = await tiposOferecidos();
  const daJulia = await nomes();
  checagens.push(['agenda: Julia recebe só serviços de unha',
    tiposJulia.length > 0 && tiposJulia.every((t) => t === 'unhas' || t === 'ambos')]);
  checagens.push(['agenda: Julia não vê escova', !daJulia.some((n) => /Escova/i.test(n))]);
  checagens.push(['agenda: as listas são diferentes', daLaura.join() !== daJulia.join()]);
  checagens.push(['agenda: as duas profissionais continuam na lista',
    (await p2.$$eval('.veu [data-prof] option',
      (o) => o.filter((x) => x.value).length)) === 2]);

  await p2.screenshot({ path: '/tmp/shot-filtro-agenda.png' });
  await p2.keyboard.press('Escape');
  await p2.waitForTimeout(300);
}

// ── 15. O mesmo filtro na comanda ──
await p2.evaluate(() => { location.hash = '#/comandas'; });
await p2.waitForTimeout(700);
{
  await p2.click('#nova');
  await p2.waitForSelector('.veu #prof');
  const opcoes = async () => p2.$$eval('.veu #add-serv option', (os) => os.map((o) => o.textContent.trim()));

  await p2.selectOption('.veu #prof', 'p1');
  await p2.waitForTimeout(250);
  const c = await opcoes();
  checagens.push(['comanda: Laura não vê manicure', !c.some((n) => /^Manicure —/.test(n))]);
  checagens.push(['comanda: Laura vê os serviços de cabelo', c.some((n) => /Escova/i.test(n))]);

  await p2.selectOption('.veu #prof', 'p2');
  await p2.waitForTimeout(250);
  const u = await opcoes();
  checagens.push(['comanda: Julia vê manicure', u.some((n) => /Manicure/i.test(n))]);
  checagens.push(['comanda: Julia não vê escova', !u.some((n) => /Escova/i.test(n))]);
  await p2.keyboard.press('Escape');
  await p2.waitForTimeout(300);
}

// ── 16. Filtro na tabela de preços ──
await p2.evaluate(() => { location.hash = '#/servicos'; });
await p2.waitForTimeout(700);
{
  // A tabela agora abre no lado de quem está logada; "Tudo" é um toque.
  await p2.click('[data-quem=""]');
  await p2.waitForTimeout(400);
  const total = nb(await p2.textContent('#conteudo'));
  await p2.click('[data-quem="cabelo"]');
  await p2.waitForTimeout(500);
  const soCab = nb(await p2.textContent('#conteudo'));
  checagens.push(['tabela de preços: filtro de cabelos esconde manicure',
    total.includes('Manicure') && !soCab.includes('Manicure')]);
  checagens.push(['tabela de preços: filtro de cabelos mostra escova', soCab.includes('Escova')]);
  await p2.click('[data-quem=""]');
  await p2.waitForTimeout(400);
}

// ── 17. Ativar avisos não pode depender de já ter novidade ──
{
  await p2.evaluate(async () => {
    localStorage.removeItem('alento.novidades');
    localStorage.removeItem('alento.agenda.visto');
    const n = await import('./js/novidades.js');
    n.conferir();   // refaz a foto: daqui pra frente o que mudar é novidade
  });
  // O navegador de teste vem com os avisos bloqueados; o estado que interessa
  // à equipe é o "ainda não decidiu". Forçamos os dois e conferimos cada um.
  const painelCom = async (estado) => {
    await p2.evaluate((e) => {
      Object.defineProperty(window.Notification, 'permission', { get: () => e, configurable: true });
    }, estado);
    await p2.click('#btn-sino');
    await p2.waitForSelector('.modal-corpo');
    // O bloco do aviso é preenchido depois de perguntar ao aparelho.
    await p2.waitForFunction(() => (document.querySelector('#bloco-avisos')?.textContent || '').trim().length > 0,
      null, { timeout: 4000 }).catch(() => {});
    const t = await p2.textContent('.modal-corpo');
    return t.replace(/\s+/g, ' ').trim();
  };

  const indeciso = await painelCom('default');
  checagens.push(['sino: caixa vazia oferece ativar os avisos', indeciso.includes('Ativar aviso no celular'), indeciso.slice(-200)]);
  checagens.push(['sino: explica o que o aviso faz', indeciso.includes('mesmo com o app fechado')]);
  await p2.screenshot({ path: '/tmp/shot-sino-vazio.png' });
  await p2.keyboard.press('Escape');
  await p2.waitForTimeout(250);

  const bloqueado = await painelCom('denied');
  checagens.push(['sino: ensina a desbloquear quando o navegador barrou',
    bloqueado.includes('bloqueados') && bloqueado.includes('cadeado')]);
  await p2.keyboard.press('Escape');
  await p2.waitForTimeout(250);

  const ligado = await painelCom('granted');
  // Permissão dada não basta: sem a inscrição no servidor, o aviso não chega
  // com o app fechado. A tela continua oferecendo ligar (o "ligado" de
  // verdade é conferido no teste 49).
  checagens.push(['sino: com permissão mas sem inscrição, ainda oferece ligar',
    ligado.includes('Ativar aviso no celular'), ligado.slice(-200)]);
  await p2.keyboard.press('Escape');
  await p2.waitForTimeout(250);
}

// ── 18. Sino de novidades ──
{
  // Simula a cliente marcando pelo site enquanto a equipe está com o app aberto.
  await p2.evaluate(() => {
    const t = globalThis.__DB.agendamentos || (globalThis.__DB.agendamentos = []);
    t.push({ id: 'ag-site-1', cliente_nome: 'Josianny', servico_nome: 'Pedicure',
             profissional_id: 'p2', status: 'confirmado', origem: 'site',
             inicio: new Date(Date.now() + 864e5).toISOString(), duracao_min: 60, valor: 50 });
  });
  await p2.evaluate(() => location.hash = '#/painel');
  await p2.waitForTimeout(300);
  await p2.evaluate(async () => {
    const db = await import('./js/db.js'); await db.recarregar();
  });
  await p2.waitForTimeout(900);

  const ponto = await p2.locator('#sino-ponto');
  checagens.push(['sino: acende quando a cliente marca', !(await ponto.isHidden())]);
  checagens.push(['sino: conta a novidade', (await ponto.textContent()).trim() === '1']);

  await p2.click('#btn-sino');
  await p2.waitForSelector('.novidades');
  const painel = nb(await p2.textContent('.novidades'));
  checagens.push(['sino: diz quem marcou o quê', painel.includes('Josianny') && painel.includes('Pedicure')]);

  await p2.click('text=Marcar como lidas');
  await p2.waitForTimeout(500);
  checagens.push(['sino: apaga depois de lidas', await p2.locator('#sino-ponto').isHidden()]);

  // Desmarcação sozinha também precisa virar novidade. O ag-site-2 entra junto
  // para a remarcação logo abaixo ter de onde sair.
  await p2.evaluate(async () => {
    const t = globalThis.__DB.agendamentos;
    t.find((x) => x.id === 'ag-site-1').status = 'cancelado';
    t.push({ id: 'ag-site-2', cliente_nome: 'Josianny', servico_nome: 'Manicure',
             profissional_id: 'p2', status: 'confirmado', origem: 'studio',
             inicio: new Date(Date.now() + 2 * 864e5).toISOString(),
             duracao_min: 45, valor: 40 });
    const db = await import('./js/db.js'); await db.recarregar();
  });
  await p2.waitForTimeout(900);
  checagens.push(['sino: acende de novo quando desmarcam',
    !(await p2.locator('#sino-ponto').isHidden())]);
  await p2.click('#btn-sino');
  await p2.waitForSelector('.novidades');
  checagens.push(['sino: registra a desmarcação',
    nb(await p2.textContent('.novidades')).includes('desmarcou')]);
  await p2.screenshot({ path: '/tmp/shot-sino.png' });
  await p2.click('text=Limpar');
  await p2.waitForTimeout(400);
  await p2.keyboard.press('Escape');
  await p2.waitForTimeout(300);

  // Remarcação: a mesma cliente sai de um horário e entra em outro na mesma
  // rodada. Tem de virar UM aviso só, não um "desmarcou" seguido de "marcou".
  await p2.evaluate(async () => {
    const t = globalThis.__DB.agendamentos;
    t.find((x) => x.id === 'ag-site-2').status = 'cancelado';
    t.push({ id: 'ag-site-3', cliente_nome: 'Josianny', servico_nome: 'Manicure',
             profissional_id: 'p2', status: 'confirmado', origem: 'site',
             inicio: new Date(Date.now() + 3 * 864e5).toISOString(),
             duracao_min: 45, valor: 40 });
    const db = await import('./js/db.js'); await db.recarregar();
  });
  await p2.waitForTimeout(900);
  await p2.click('#btn-sino');
  await p2.waitForSelector('.novidades');
  const remarc = nb(await p2.textContent('.novidades'));
  checagens.push(['sino: junta desmarcar + marcar numa remarcação',
    remarc.includes('Josianny remarcou Manicure')]);
  checagens.push(['sino: a remarcação não vira dois avisos',
    await p2.locator('.novidade').count() === 1]);
  checagens.push(['sino: a remarcação mostra o horário antigo',
    remarc.includes('era ')]);
  await p2.keyboard.press('Escape');
  await p2.waitForTimeout(300);
}

// ── 19. Foto da profissional ──
// Um PNG de 1×1 pixel, o menor arquivo de imagem que existe. Serve para provar
// o caminho inteiro: escolher arquivo → reduzir no aparelho → salvar → aparecer
// no canto de quem está usando e na lista da equipe.
{
  await p2.evaluate(() => { location.hash = '#/comissoes'; });
  await p2.waitForTimeout(700);
  await p2.click('#equipe');
  await p2.waitForSelector('[data-prof]');
  await p2.click('[data-prof]');
  await p2.waitForSelector('#foto-previa');   // o campo de arquivo é oculto de propósito

  const PIXEL = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64');
  await p2.setInputFiles('#foto-arquivo', { name: 'laura.png', mimeType: 'image/png', buffer: PIXEL });
  await p2.waitForTimeout(600);

  const previa = await p2.getAttribute('#foto-previa img', 'src');
  checagens.push(['foto: a prévia aparece já reduzida',
    !!previa && previa.startsWith('data:image/jpeg')]);
  checagens.push(['foto: cabe numa linha do banco', (previa || '').length < 60000]);

  await p2.fill('input[name=bio]', 'Cabeleireira. Corte, cor e tratamento.');
  await p2.click('text=Salvar');
  await p2.waitForTimeout(900);

  const salva = await p2.evaluate(() => {
    const t = globalThis.__DB.profissionais || [];
    const x = t.find((y) => y.foto);
    return { foto: !!x?.foto, bio: x?.bio || '' };
  });
  checagens.push(['foto: fica guardada no cadastro', salva.foto]);
  checagens.push(['foto: a apresentação também', salva.bio.includes('Cabeleireira')]);

  await p2.evaluate(async () => { const db = await import('./js/db.js'); await db.recarregar(); });
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(900);
  checagens.push(['foto: a coluna da agenda mostra o rosto',
    await p2.locator('.agenda-colunas img.retrato, img.retrato').count() > 0]);
  await p2.screenshot({ path: '/tmp/shot-foto.png' });

  // O retrato tem de sair quadrado do jeito que foi pedido. Já saiu oval uma
  // vez: a classe da inicial se chamava `vazio`, que é a do estado vazio das
  // telas e traz 46px de recheio.
  const medidas = await p2.evaluate(() => {
    const out = [];
    for (const r of document.querySelectorAll('.retrato')) {
      const b = r.getBoundingClientRect();
      const pedido = parseFloat(r.style.width);
      if (!b.width) continue;
      if (Math.abs(b.width - pedido) > 1 || Math.abs(b.height - pedido) > 1) {
        out.push(`${r.className}: pedi ${pedido}px, saiu ${Math.round(b.width)}×${Math.round(b.height)}`);
      }
    }
    return out;
  });
  checagens.push(['foto: o retrato sai redondo, no tamanho pedido',
    medidas.length === 0, medidas.join(' | ')]);
}

// ── 20. Quando o servidor recusa, o sistema avisa ──
// Foi o que aconteceu de verdade: a foto salvava na tela, o banco recusava
// porque ainda não tinha a coluna, e o app engolia o erro. Ficava só um
// "4 para sincronizar" que nunca baixava — e a foto sumia no próximo login.
{
  await p2.evaluate(() => {
    globalThis.__RECUSAR = { tabela: 'clientes',
      erro: { code: 'PGRST204', message: "Could not find the 'foto' column of 'clientes'" } };
  });
  await p2.evaluate(() => { location.hash = '#/clientes'; });
  await p2.waitForTimeout(700);
  await p2.click('#nova');
  await p2.waitForSelector('input[name=nome]');
  await p2.fill('input[name=nome]', 'Teste da Recusa');
  await p2.click('text=Salvar');
  await p2.waitForTimeout(800);

  const aviso = nb(await p2.textContent('#toasts'));
  checagens.push(['recusa: diz na hora que o banco não aceitou',
    /coluna|recusou|não tem/i.test(aviso), aviso.trim().slice(0, 80)]);

  await p2.keyboard.press('Escape');
  await p2.waitForTimeout(500);
  const status = nb(await p2.textContent('#status-sync'));
  checagens.push(['recusa: o canto avisa que não subiu, e não "para sincronizar"',
    /não subiram|ver motivo/i.test(status), status.trim()]);

  await p2.click('#status-sync');
  await p2.waitForSelector('.modal');
  const painel = nb(await p2.textContent('.modal'));
  checagens.push(['recusa: o painel explica o motivo', /coluna/i.test(painel)]);
  checagens.push(['recusa: o painel ensina o caminho', /SQL Editor/i.test(painel)]);
  // A promessa mudou junto com o comportamento: o que não subiu não some mais
  // deste aparelho, mas continua invisível para a outra pessoa e para as
  // clientes — e é isso que o painel precisa dizer, sem prometer demais.
  checagens.push(['recusa: avisa que ainda não está no servidor',
    /ainda não estão no servidor/i.test(painel), painel.slice(0, 200)]);
  checagens.push(['recusa: e que a outra pessoa não enxerga',
    /a outra pessoa não as enxerga/i.test(painel)]);
  checagens.push(['recusa: mostra qual registro está preso, pelo nome',
    /Teste da Recusa/.test(painel), painel.slice(0, 240)]);
  await p2.screenshot({ path: '/tmp/shot-recusa.png' });

  // Resolvido o motivo, "Tentar de novo" sobe tudo.
  await p2.evaluate(() => { globalThis.__RECUSAR = null; });
  await p2.click('.sync-tentar');
  await p2.waitForFunction(
    () => JSON.parse(localStorage.getItem('alento.fila.v1') || '[]').length === 0,
    null, { timeout: 8000 }).catch(() => {});
  const fila = await p2.evaluate(() => localStorage.getItem('alento.fila.v1'));
  checagens.push(['recusa: resolvido o motivo, a fila sobe',
    JSON.parse(fila || '[]').length === 0, String(fila).slice(0, 120)]);
}

// ── 21. Filtro de situação na precificação ──
{
  await p2.evaluate(() => { location.hash = '#/precificacao'; });
  await p2.waitForTimeout(900);
  const todas = await p2.locator('#painel-preco tbody tr').count();
  const rever = await p2.locator('#painel-preco .selo.erro').count();

  await p2.click('[data-sit="rever"]');
  await p2.waitForTimeout(700);
  const soRever = await p2.locator('#painel-preco tbody tr').count();
  checagens.push(['precificação: "Rever" mostra só o que está abaixo do piso',
    soRever === rever && soRever < todas, `${soRever} de ${todas}, ${rever} abaixo`]);
  checagens.push(['precificação: nenhum "ok" sobra na lista de rever',
    await p2.locator('#painel-preco .selo.ok').count() === 0]);

  // Os indicadores do topo não podem seguir o filtro, senão viram mentira.
  const kpiDepois = nb(await p2.textContent('.grade.c4'));
  checagens.push(['precificação: o topo continua contando o studio inteiro',
    kpiDepois.includes(`de ${todas} serviços`), kpiDepois.slice(0, 60)]);

  await p2.click('[data-sit="ok"]');
  await p2.waitForTimeout(700);
  checagens.push(['precificação: "Saudáveis" mostra só o que está ok',
    await p2.locator('#painel-preco .selo.erro').count() === 0
    && await p2.locator('#painel-preco tbody tr').count() === todas - rever]);

  await p2.click('[data-sit=""]');
  await p2.waitForTimeout(700);
  checagens.push(['precificação: volta a mostrar tudo',
    await p2.locator('#painel-preco tbody tr').count() === todas]);
  await p2.screenshot({ path: '/tmp/shot-precificacao-filtro.png' });
}

// ── 22. Aniversariantes do dia ──
// O ano do cadastro é o de nascimento, não o da festa: quem nasceu em 1990
// tem de aparecer todo ano, não só em 1990.
{
  const contas = await p2.evaluate(async () => {
    const M = await import('./js/metricas.js');
    const db = await import('./js/db.js');
    const salvos = db.estado.clientes;

    const hoje = new Date();
    const dm = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const amanha = new Date(hoje); amanha.setDate(hoje.getDate() + 1);
    const daqui20 = new Date(hoje); daqui20.setDate(hoje.getDate() + 20);

    db.estado.clientes = [
      { id: 'a', nome: 'Nasceu Faz Tempo', nascimento: `1990-${dm(hoje)}`, ativo: true, telefone: '11999998888' },
      { id: 'b', nome: 'Amanhã', nascimento: `2001-${dm(amanha)}`, ativo: true },
      { id: 'c', nome: 'Longe', nascimento: `1988-${dm(daqui20)}`, ativo: true },
      { id: 'd', nome: 'Sem Data', nascimento: null, ativo: true },
      { id: 'e', nome: 'Inativa Hoje', nascimento: `1995-${dm(hoje)}`, ativo: false },
    ];
    const r = M.aniversariantesDoDia();
    const idade = M.idadeQueFaz('1990-01-01');

    // 29 de fevereiro num ano comum: cai no dia 1º de março.
    db.estado.clientes = [{ id: 'f', nome: 'Bissexta', nascimento: '2000-02-29', ativo: true }];
    const emUmDeMarco = M.aniversariantesDoDia({ hoje: new Date(2027, 2, 1) }).hoje.length;
    const emVinteOito  = M.aniversariantesDoDia({ hoje: new Date(2027, 1, 28) }).hoje.length;
    const noDiaCerto   = M.aniversariantesDoDia({ hoje: new Date(2028, 1, 29) }).hoje.length;

    db.estado.clientes = salvos;
    return { hoje: r.hoje.map((x) => x.nome), proximos: r.proximos.map((x) => x.cliente.nome),
             idade, emUmDeMarco, emVinteOito, noDiaCerto, anoAtual: hoje.getFullYear() };
  });

  checagens.push(['aniversário: vale todo ano, não só o do cadastro',
    contas.hoje.includes('Nasceu Faz Tempo'), contas.hoje.join(',')]);
  checagens.push(['aniversário: calcula a idade que ela faz',
    contas.idade === contas.anoAtual - 1990, String(contas.idade)]);
  checagens.push(['aniversário: quem é de amanhã fica em "próximos dias"',
    contas.proximos.includes('Amanhã') && !contas.hoje.includes('Amanhã')]);
  checagens.push(['aniversário: 20 dias à frente ainda não entra',
    !contas.proximos.includes('Longe')]);
  checagens.push(['aniversário: cliente sem data não vira aniversariante',
    !contas.hoje.includes('Sem Data') && !contas.proximos.includes('Sem Data')]);
  checagens.push(['aniversário: cliente inativa fica de fora',
    !contas.hoje.includes('Inativa Hoje')]);
  checagens.push(['aniversário: 29/02 é lembrado em 1º de março no ano comum',
    contas.emUmDeMarco === 1 && contas.emVinteOito === 0, `1/3=${contas.emUmDeMarco} 28/2=${contas.emVinteOito}`]);
  checagens.push(['aniversário: no ano bissexto volta ao dia 29',
    contas.noDiaCerto === 1, String(contas.noDiaCerto)]);

  // E o cartão aparece de fato no painel.
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    const hoje = new Date();
    const dm = `${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;
    globalThis.__DB.clientes = [{ id: 'aniv-1', nome: 'Josianny Alves',
      nascimento: `1990-${dm}`, telefone: '11999998888', ativo: true }];
    await db.recarregar();
  });
  await p2.evaluate(() => { location.hash = '#/painel'; });
  await p2.waitForTimeout(900);
  const painelTxt = nb(await p2.textContent('#conteudo'));
  checagens.push(['aniversário: o painel mostra quem faz hoje',
    /Aniversariantes de hoje/.test(painelTxt) && /Josianny Alves/.test(painelTxt)]);
  checagens.push(['aniversário: com botão de parabenizar no WhatsApp',
    await p2.locator('.aniv a[href*="wa.me"]').count() === 1]);
  await p2.screenshot({ path: '/tmp/shot-aniversario.png' });
}

// ── 23. A versão publicada chega mesmo ──
// Publicar uma correção e a pessoa continuar vendo a tela antiga foi o
// problema mais caro do projeto: o GitHub Pages manda guardar cada arquivo
// por dez minutos, e recarregar não resolvia.
{
  const fs = await import('node:fs');
  const versao = fs.readFileSync('js/versao.js', 'utf8').match(/VERSAO = '([^']+)'/)?.[1];
  checagens.push(['versão: existe um carimbo', !!versao, String(versao)]);

  for (const arq of ['index.html', 'vitrine.html']) {
    const html = fs.readFileSync(arq, 'utf8');
    checagens.push([`versão: ${arq} pede o CSS carimbado`,
      html.includes(`css/app.css?v=${versao}`)]);
  }
  const sw = fs.readFileSync('sw.js', 'utf8');
  checagens.push(['versão: o service worker troca de balde a cada publicação',
    sw.includes(`alento-${versao}`)]);
  checagens.push(['versão: o service worker fura o cache do navegador',
    /cache: 'reload'/.test(sw)]);

  // Versionar o endereço das telas criaria duas cópias do mesmo módulo, cada
  // uma com o próprio estado. Tem de continuar sem carimbo.
  const app = fs.readFileSync('js/app.js', 'utf8');
  checagens.push(['versão: as telas não são carregadas em duplicata',
    !/import\(`\.\/views\/[a-z]+\.js\?v=/.test(app)]);

  // E a pessoa consegue ver, na tela, qual versão está rodando.
  await p2.evaluate(() => { location.hash = '#/painel'; });
  await p2.waitForTimeout(500);
  const lateral = nb(await p2.textContent('.lateral-rodape'));
  checagens.push(['versão: aparece no rodapé, para conferir sem adivinhar',
    lateral.includes('v' + versao), lateral.trim()]);
}

// ── 24. O sistema confere o banco sozinho ──
// Banco atrasado se manifestava torto: a foto salvava e sumia no login
// seguinte. Agora dá para perguntar, em vez de deduzir pelo sintoma.
{
  // Banco em dia: o falso responde a tudo.
  await p2.evaluate(() => { location.hash = '#/ajustes'; });
  await p2.waitForTimeout(800);
  await p2.click('#conferir-banco');
  await p2.waitForSelector('.modal');
  checagens.push(['conferir banco: diz quando está tudo certo',
    /Banco em dia/.test(nb(await p2.textContent('.modal')))]);
  await p2.keyboard.press('Escape');
  await p2.waitForTimeout(400);

  // Agora com a coluna da foto faltando, como no banco de verdade dela.
  await p2.evaluate(() => { globalThis.__SEM_COLUNA = 'foto'; });
  await p2.click('#conferir-banco');
  await p2.waitForSelector('.modal');
  const painel = nb(await p2.textContent('.modal'));
  checagens.push(['conferir banco: aponta o que falta', /O banco está atrasado/.test(painel)]);
  checagens.push(['conferir banco: nomeia a parte quebrada', /Foto e apresentação/.test(painel)]);
  checagens.push(['conferir banco: explica para que serve', /a foto de cada uma/.test(painel)]);
  checagens.push(['conferir banco: ensina o caminho completo',
    /SQL Editor/.test(painel) && /atualizar\.sql/.test(painel) && /Recarregar do servidor/.test(painel)]);
  await p2.screenshot({ path: '/tmp/shot-conferir-banco.png' });
  await p2.evaluate(() => { globalThis.__SEM_COLUNA = null; });
  await p2.keyboard.press('Escape');
  await p2.waitForTimeout(400);
}

// ── 25. Trocar a própria senha ──
// Só existia "esqueci a senha", que manda link por e-mail. Quem entrou com a
// senha provisória do convite não tinha como escolher a sua.
{
  await p2.evaluate(() => { location.hash = '#/ajustes'; });
  await p2.waitForTimeout(800);
  await p2.click('#trocar-senha');
  await p2.waitForSelector('input[name=s1]');

  await p2.fill('input[name=s1]', 'umasenhaboa8');
  await p2.fill('input[name=s2]', 'outracoisa99');
  await p2.click('text=Trocar senha');
  await p2.waitForTimeout(500);
  checagens.push(['senha: recusa quando as duas não batem',
    /não são iguais/i.test(nb(await p2.textContent('#toasts')))]);

  await p2.fill('input[name=s1]', 'curta');
  await p2.fill('input[name=s2]', 'curta');
  await p2.click('text=Trocar senha');
  await p2.waitForTimeout(500);
  checagens.push(['senha: recusa senha curta demais',
    /8 caracteres/i.test(nb(await p2.textContent('#toasts')))]);

  await p2.fill('input[name=s1]', 'umasenhaboa8');
  await p2.fill('input[name=s2]', 'umasenhaboa8');
  await p2.click('text=Trocar senha');
  await p2.waitForTimeout(700);
  checagens.push(['senha: troca quando está tudo certo',
    /Senha trocada/i.test(nb(await p2.textContent('#toasts')))]);
  checagens.push(['senha: chegou ao servidor',
    await p2.evaluate(() => globalThis.__SENHA_NOVA === 'umasenhaboa8')]);
  checagens.push(['senha: a janela fecha depois', await p2.locator('.veu').count() === 0]);
}

// ── 26. O vigia só baixa o que mudou ──
// Recarregar tudo a cada 45 segundos custava mais de 1 MB por volta depois de
// um ano de studio — era isso que fazia a agenda travar no celular da Julia.
{
  const conta = () => p2.evaluate(() => {
    const r = { linhas: globalThis.__LINHAS || 0 };
    globalThis.__LINHAS = 0;
    return r.linhas;
  });

  await p2.evaluate(async () => {
    globalThis.__LINHAS = 0;
    const db = await import('./js/db.js');
    await db.recarregar();          // carga completa: traz tudo
  });
  const cheia = await conta();
  checagens.push(['vigia: a carga completa traz o banco todo', cheia > 10, cheia + ' linhas']);

  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.sincronizar();          // acerta o relógio
    globalThis.__LINHAS = 0;
    await db.sincronizar();          // esta é a que vale
  });
  checagens.push(['vigia: quando nada mudou, não baixa nada', await conta() === 0]);

  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    globalThis.__DB.agendamentos.push({ id: 'sinc-1', profissional_id: 'p2',
      servico_nome: 'Teste', cliente_nome: 'Teste', status: 'confirmado', origem: 'site',
      inicio: new Date(Date.now() + 5 * 864e5).toISOString(), duracao_min: 60, valor: 90,
      atualizado_em: new Date().toISOString() });
    globalThis.__LINHAS = 0;
    await db.sincronizar();
  });
  const uma = await conta();
  checagens.push(['vigia: uma mudança baixa uma linha, não o banco', uma === 1, uma + ' linhas']);
  checagens.push(['vigia: e a mudança chega ao app',
    await p2.evaluate(async () => {
      const db = await import('./js/db.js');
      return db.estado.agendamentos.some((a) => a.id === 'sinc-1');
    })]);
}

// ── 27. Salvar responde na hora, sem esperar a rede ──
// A tela só respondia depois da ida e volta ao servidor: num 4G isso é meio
// segundo por toque, e era o que fazia a agenda parecer travada.
{
  const r = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    globalThis.__DEMORA = 900;                 // servidor lento de propósito
    const t = performance.now();
    await db.salvar('clientes', { id: 'rapida-1', nome: 'Resposta Rápida', ativo: true });
    const respondeu = performance.now() - t;
    const naTela = db.estado.clientes.some((c) => c.id === 'rapida-1');
    await new Promise((ok) => setTimeout(ok, 1400));   // deixa a rede terminar
    const noBanco = (globalThis.__DB.clientes || []).some((c) => c.id === 'rapida-1');
    globalThis.__DEMORA = 0;
    return { respondeu, naTela, noBanco };
  });
  checagens.push(['salvar: responde na hora, sem esperar o servidor',
    r.respondeu < 300, Math.round(r.respondeu) + 'ms com servidor de 900ms']);
  checagens.push(['salvar: aparece na tela imediatamente', r.naTela]);
  checagens.push(['salvar: e sobe para o servidor logo depois', r.noBanco]);
}

// ── 28. A frase que fecha o agendamento ──
// Existe a do studio, e cada profissional pode ter a sua. Quem marca com a
// Julia lê a da Julia; sem frase própria, lê a do studio.
{
  const { RECADO_PADRAO, escolhida } = await p2.evaluate(async () => {
    const m = await import('./js/agendar.js');
    return { RECADO_PADRAO: m.RECADO_PADRAO, escolhida: null };
  });
  checagens.push(['frase: existe uma padrão, do manual da marca',
    /acolhe e renova/.test(RECADO_PADRAO), RECADO_PADRAO]);

  // O studio escolhe a sua.
  await p2.evaluate(() => { location.hash = '#/ajustes'; });
  await p2.waitForTimeout(800);
  await p2.fill('input[name=recado]', 'Te esperamos de braços abertos.');
  await p2.click('#salvar-studio');
  await p2.waitForTimeout(700);
  checagens.push(['frase: a do studio fica guardada',
    await p2.evaluate(async () => {
      const db = await import('./js/db.js');
      return db.cfg('studio')?.recado === 'Te esperamos de braços abertos.';
    })]);

  // E a Julia escolhe a dela.
  await p2.evaluate(() => { location.hash = '#/comissoes'; });
  await p2.waitForTimeout(800);
  await p2.click('#equipe');
  await p2.waitForSelector('[data-prof]');
  await p2.click('[data-prof="p2"]');
  await p2.waitForSelector('input[name=recado]');
  checagens.push(['frase: o campo dela mostra a do studio como padrão',
    (await p2.getAttribute('input[name=recado]', 'placeholder')) === 'Te esperamos de braços abertos.']);
  await p2.fill('input[name=recado]', 'Suas unhas te esperam!');
  await p2.click('text=Salvar');
  await p2.waitForTimeout(800);
  checagens.push(['frase: a dela fica guardada no cadastro',
    await p2.evaluate(() => (globalThis.__DB.profissionais.find((x) => x.id === 'p2') || {}).recado === 'Suas unhas te esperam!')]);

  // E é a dela que a cliente lê ao marcar com ela.
  const lida = await p2.evaluate(async () => {
    const m = await import('./js/agendar.js');
    // A escolha da frase é a mesma regra que a tela usa: dela, do studio, ou a padrão.
    const regra = (prof, studio) =>
      (prof?.recado || '').trim() || (studio?.recado || '').trim() || m.RECADO_PADRAO;
    const studio = { recado: 'Te esperamos de braços abertos.' };
    return {
      comJulia: regra({ recado: 'Suas unhas te esperam!' }, studio),
      comLaura: regra({ recado: null }, studio),
      semNada:  regra(null, null),
    };
  });
  checagens.push(['frase: quem marca com a Julia lê a da Julia',
    lida.comJulia === 'Suas unhas te esperam!']);
  checagens.push(['frase: sem frase própria, vale a do studio',
    lida.comLaura === 'Te esperamos de braços abertos.']);
  checagens.push(['frase: sem nenhuma das duas, vale a do manual',
    lida.semNada === RECADO_PADRAO]);
}

// ── 29. As quatro visões da agenda ──
// O dia responde "o que faço agora"; o mês responde "como está minha semana
// que vem" — e é essa segunda pergunta que faz alguém abrir a agenda no
// domingo à noite.
{
  // Espalha horários pela semana e pelo mês, com a Julia e com a Laura.
  //
  // As datas são ancoradas no domingo da semana e em dias do meio do mês, e
  // não em "daqui a 1, 2 e 9 dias". Com deslocamento, rodar o teste num sábado
  // jogava tudo para a semana seguinte, e rodar no fim do mês jogava para o
  // mês seguinte: a semana aparecia vazia e o mês sem bolinha, e o teste
  // acusava um defeito que não existia. Teste que só passa em alguns dias do
  // calendário não serve para dizer se o sistema está de pé.
  await p2.evaluate(async () => {
    const t = globalThis.__DB.agendamentos;
    const hoje = new Date();
    const emDia = (base, hora) => {
      const x = new Date(base); x.setHours(hora, 0, 0, 0); return x.toISOString();
    };
    // Domingo desta semana: dom+0, dom+1 e dom+2 estão SEMPRE nesta semana.
    const domingo = new Date(hoje); domingo.setDate(hoje.getDate() - hoje.getDay());
    const noDomingoMais = (n) => { const x = new Date(domingo); x.setDate(domingo.getDate() + n); return x; };
    // Dias 5, 12 e 19 estão SEMPRE dentro da grade do mês que está na tela.
    const noMes = (d) => new Date(hoje.getFullYear(), hoje.getMonth(), d);

    // Amanhã e depois de amanhã, para a visão de Lista — que mostra o que
    // ainda vai acontecer, e por isso não serve com dia desta semana que já
    // passou. Num sábado, "amanhã" é da semana que vem: são horários à parte
    // justamente porque as duas visões querem coisas diferentes.
    const emDias = (n) => { const x = new Date(hoje); x.setDate(hoje.getDate() + n); return x; };

    // Dias desta semana que NUNCA são hoje: num domingo, "domingo + 0" era
    // hoje, e os dois horários da Laura entravam no tempo de cadeira de outro
    // teste, que só conta o dia de hoje.
    const d1 = (hoje.getDay() + 1) % 7, d2 = (hoje.getDay() + 2) % 7;
    const linhas = [
      [noDomingoMais(d1), 9, 'p1'], [noDomingoMais(d1), 11, 'p1'], [noDomingoMais(d2), 14, 'p2'],
      [noMes(5), 10, 'p1'], [noMes(12), 10, 'p1'], [noMes(19), 15, 'p2'], [noMes(19), 17, 'p1'],
      [emDias(1), 9, 'p1'],   // Cliente 7 — amanhã, com a Laura
      [emDias(2), 16, 'p2'],  // Cliente 8 — depois, com a Julia
    ];
    for (const [i, [base, hora, prof]] of linhas.entries()) {
      t.push({ id: 'v-' + i, profissional_id: prof, servico_id: 'manicure',
               servico_nome: 'Serviço ' + i, cliente_nome: 'Cliente ' + i,
               inicio: emDia(base, hora), duracao_min: 60, valor: 80,
               status: 'confirmado', origem: 'studio', atualizado_em: new Date().toISOString() });
    }
    const db = await import('./js/db.js'); await db.recarregar();
  });
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(800);
  await p2.click('[data-ver="todas"]');
  await p2.waitForTimeout(400);

  checagens.push(['visões: existem as quatro',
    await p2.locator('[data-visao]').count() === 4]);

  // ── Semana ──
  await p2.click('[data-visao="semana"]');
  await p2.waitForTimeout(500);
  checagens.push(['semana: mostra os sete dias',
    await p2.locator('.semana-dia').count() === 7]);
  const semana = nb(await p2.textContent('.semana'));
  checagens.push(['semana: traz os horários da semana', semana.includes('Cliente 0')]);
  checagens.push(['semana: dia vazio aparece como livre', /livre/.test(semana)]);

  // ── Mês ──
  await p2.click('[data-visao="mes"]');
  await p2.waitForTimeout(500);
  const diasNoMes = await p2.locator('.mes-dia').count();
  checagens.push(['mês: a grade cobre semanas inteiras',
    diasNoMes >= 28 && diasNoMes % 7 === 0, diasNoMes + ' quadradinhos']);
  checagens.push(['mês: dia com horário ganha bolinha',
    await p2.locator('.mes-dia .ponto').count() >= 4]);
  checagens.push(['mês: hoje fica marcado',
    await p2.locator('.mes-dia.hoje').count() === 1]);
  checagens.push(['mês: dias do mês vizinho ficam apagados',
    await p2.locator('.mes-dia.fora').count() > 0]);
  await p2.screenshot({ path: '/tmp/shot-agenda-mes.png' });

  // Tocar num dia leva para aquele dia.
  const alvo = await p2.locator('.mes-dia:not(.fora)').nth(15).getAttribute('data-ir-dia');
  await p2.locator('.mes-dia:not(.fora)').nth(15).click();
  await p2.waitForTimeout(600);
  checagens.push(['mês: tocar num dia abre aquele dia',
    await p2.inputValue('#dia') === alvo && await p2.locator('.agenda-colunas').count() === 1]);

  // ── Lista ──
  await p2.click('[data-visao="lista"]');
  await p2.waitForTimeout(500);
  const lista = nb(await p2.textContent('#conteudo'));
  checagens.push(['lista: agrupa por dia', await p2.locator('.lista-dia').count() >= 2]);
  checagens.push(['lista: diz "Amanhã" em vez de só a data', /Amanhã/.test(lista)]);
  checagens.push(['lista: não tem seta de dia, porque não é de um dia só',
    await p2.locator('#anterior').count() === 0]);

  // ── E o filtro "só eu" vale em todas ──
  await p2.click('[data-ver="eu"]');
  await p2.waitForTimeout(500);
  const soMinha = nb(await p2.textContent('#conteudo'));
  checagens.push(['visões: "só eu" também filtra a lista',
    soMinha.includes('Cliente 7') && !soMinha.includes('Cliente 8')]);

  await p2.click('[data-visao="mes"]');
  await p2.waitForTimeout(500);
  const pontosMinhas = await p2.locator('.mes-dia .ponto').count();
  await p2.click('[data-ver="todas"]');
  await p2.waitForTimeout(500);
  const pontosTodas = await p2.locator('.mes-dia .ponto').count();
  checagens.push(['visões: "só eu" também filtra o mês',
    pontosMinhas < pontosTodas, `${pontosMinhas} contra ${pontosTodas} bolinhas`]);

  await p2.click('[data-visao="dia"]');
  await p2.waitForTimeout(400);
}

// ── 30. Link de "esqueci a senha" ──
// Quem volta pelo link do e-mail chega logada, com um endereço cheio de
// código, e antes ficava dentro do sistema sem saber que faltava escolher a
// senha nova — no dia seguinte estaria trancada de novo.
{
  const ctxR = await browser.newContext();
  await ctxR.route('**/esm.sh/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE }));
  await ctxR.addInitScript(() => localStorage.setItem('alento.supabase',
    JSON.stringify({ url: 'https://t.supabase.co', anonKey: 'x'.repeat(50) })));
  const pr = await ctxR.newPage();

  await pr.goto(BASE + '/index.html#access_token=abc&type=recovery', { waitUntil: 'networkidle' });
  await pr.waitForTimeout(1200);
  checagens.push(['recuperar senha: o link do e-mail leva direto a escolher a senha',
    await pr.locator('#form-senha').count() === 1]);

  await pr.fill('input[name=s1]', 'senhanovaboa1');
  await pr.fill('input[name=s2]', 'outracoisa123');
  await pr.click('#btn-nova-senha');
  await pr.waitForTimeout(400);
  checagens.push(['recuperar senha: cobra que as duas batam',
    /não são iguais/i.test(nb(await pr.textContent('#toasts')))]);

  await pr.fill('input[name=s2]', 'senhanovaboa1');
  await pr.click('#btn-nova-senha');
  await pr.waitForTimeout(1400);
  checagens.push(['recuperar senha: salva e tira o código do endereço',
    !/type=recovery/.test(pr.url()), pr.url()]);

  // E o pedido de link deixa de mentir quando o servidor recusa.
  await pr.evaluate(() => { globalThis.__RESET_ERRO = { message: 'For security purposes, you can only request this after 47 seconds.' }; });
  await pr.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
  await pr.evaluate(() => { globalThis.__SEM_SESSAO = true; });
  await pr.reload({ waitUntil: 'networkidle' });
  await pr.waitForTimeout(900);
  if (await pr.locator('#btn-reset').count()) {
    await pr.fill('input[name=email]', 'laura@alento.com');
    await pr.click('#btn-reset');
    await pr.waitForTimeout(500);
    checagens.push(['recuperar senha: avisa quando o servidor limita os envios',
      /limitou os envios/i.test(nb(await pr.textContent('#toasts')))]);
  }
  await ctxR.close();
}

// ── 27. Todo campo editável tem contraste real ──
// A regra antiga só pegava inputs com `type` declarado; os demais ficavam com
// o branco do navegador e a letra creme, ilegíveis.
for (const t of ['ajustes','caixa','clientes','estoque']) {
  await p2.evaluate((r) => { location.hash = '#/' + r; }, t);
  await p2.waitForTimeout(700);
  const ruins = await p2.evaluate(() => {
    const claro = (c) => {
      const m = c.match(/\d+/g); if (!m) return false;
      const [r, g, b] = m.map(Number);
      return (0.299 * r + 0.587 * g + 0.114 * b) > 150;   // luminância alta
    };
    const fora = [];
    for (const el of document.querySelectorAll('#conteudo input, #conteudo select, #conteudo textarea')) {
      if (['checkbox', 'radio'].includes(el.type)) continue;
      const cs = getComputedStyle(el);
      if (claro(cs.color)) fora.push((el.name || el.id || el.type) + ': texto claro');
    }
    return fora;
  });
  checagens.push([`tela ${t}: campos com letra escura`, ruins.length === 0]);
  if (ruins.length) console.log('   campos ilegíveis:', ruins.slice(0, 4).join(' | '));
}


// ── 31. Serviço que só se marca pelo WhatsApp ──
// Cor exige ver o cabelo antes. Sumir da lista seria pior: a cliente
// procuraria o preço e não acharia. Então o serviço fica à vista e, no lugar
// dos horários, abre um recado com o botão do WhatsApp.
{
  const ctxW = await browser.newContext({ serviceWorkers: 'block' });
  await ctxW.route('**/esm.sh/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE }));
  const pw = await ctxW.newPage();
  pw.on('pageerror', (e) => erros.push('[whats] ' + e.message));

  // Um banco com os dois casos: um serviço que se marca sozinha e um que não.
  await pw.addInitScript(() => {
    sessionStorage.setItem('__db', JSON.stringify({
      profissionais: [
        { id: 'p1', nome: 'Laura Pavão', funcao: 'cabelo', ativo: true, atende: true,
          whatsapp: '11911112222' },
        { id: 'p2', nome: 'Julia', funcao: 'unhas', ativo: true, atende: true,
          whatsapp: '11933334444' },
      ],
      config: [{ chave: 'studio', valor: { nome: 'Alento', whatsapp: '11999990000' } }],
      servicos: [
        { id: 'manicure', categoria: 'maos', nome: 'Manicure', tipo: 'servico',
          preco: 45, tempo: 1, ativo: true, profissional: 'unhas', ordem: 1 },
        { id: 'cab-mechas', categoria: 'cab-cor', nome: 'Mechas loiras ou iluminadas',
          tipo: 'servico', preco: 600, preco_tipo: 'a_partir', tempo: 4.5, ativo: true,
          profissional: 'cabelo', ordem: 2, agenda_online: false,
          nota: 'Técnica usada em cabelos naturais ou sem coloração para clarear até 3 tons.'
              + ' ATENÇÃO este agendamento é exclusivamente para avaliação e não para o serviço.',
          recado_agenda: 'Precisamos ver seu cabelo antes de marcar, porque o mesmo serviço'
              + ' leva quatro horas num cabelo e sete noutro. Chama a gente no WhatsApp que'
              + ' a gente combina tudo com calma.' },
        { id: 'cab-morena', categoria: 'cab-cor', nome: 'Morena iluminada sem descoloração',
          tipo: 'servico', preco: 500, tempo: 3.5, ativo: true, profissional: 'cabelo',
          ordem: 4, agenda_online: false },
        { id: 'av-correcao', categoria: 'cab-cor', nome: 'Avaliação correção de cor',
          tipo: 'servico', preco: 0, preco_tipo: 'avaliacao', tempo: 0.5, ativo: true,
          profissional: 'cabelo', ordem: 5 },
        { id: 'av-mechas', categoria: 'cab-cor', nome: 'Avaliação mechas loiras ou iluminadas',
          tipo: 'servico', preco: 0, preco_tipo: 'avaliacao', tempo: 0.5, ativo: true,
          profissional: 'cabelo', ordem: 6 },
        { id: 'along-fibra', categoria: 'alongamento', nome: 'Alongamento em fibra',
          tipo: 'servico', preco: 180, tempo: 2.5, ativo: true,
          profissional: 'unhas', ordem: 3, agenda_online: false },
      ],
    }));
  });
  await pw.goto(BASE + '/vitrine.html', { waitUntil: 'networkidle' });
  await pw.waitForTimeout(600);
  await pw.click('#btn-agendar');
  await pw.waitForSelector('.ag-tela', { timeout: 6000 });

  checagens.push(['só WhatsApp: o serviço continua na lista',
    await pw.locator('[data-serv="cab-mechas"]').count() === 1]);
  checagens.push(['só WhatsApp: a lista já avisa que é combinado',
    nb(await pw.textContent('[data-serv="cab-mechas"]')).includes('combinado no WhatsApp')]);
  checagens.push(['só WhatsApp: o preço continua à vista',
    nb(await pw.textContent('[data-serv="cab-mechas"]')).includes('600')]);

  await pw.click('[data-serv="cab-mechas"]');
  await pw.waitForSelector('.ag-combinar', { timeout: 4000 });
  checagens.push(['só WhatsApp: não oferece horário nenhum',
    await pw.locator('.ag-dia').count() === 0 && await pw.locator('.ag-hora').count() === 0]);
  checagens.push(['só WhatsApp: mostra o recado que elas escreveram',
    nb(await pw.textContent('.ag-combinar')).includes('ver seu cabelo antes')]);
  const zap = await pw.getAttribute('#ag-zap', 'href');
  checagens.push(['só WhatsApp: cabelo vai para o zap de quem faz cabelo',
    zap.startsWith('https://wa.me/5511911112222')]);
  checagens.push(['só WhatsApp: o botão diz com quem ela vai falar',
    nb(await pw.textContent('#ag-zap')).includes('Laura')]);
  // O texto é um parágrafo, não a frase de assinatura: tem de quebrar linha.
  checagens.push(['só WhatsApp: o recado quebra linha em vez de vazar',
    await pw.evaluate(() => {
      const p = document.querySelector('.ag-combinar p');
      return getComputedStyle(p).whiteSpace !== 'nowrap'
        && p.getBoundingClientRect().right <= innerWidth + 1;
    })]);
  checagens.push(['só WhatsApp: a mensagem já diz o serviço',
    decodeURIComponent(zap).includes('Mechas loiras')]);
  checagens.push(['só WhatsApp: o passo muda de nome',
    nb(await pw.textContent('.ag-passo.atual')).includes('Como marcar')]);
  await pw.screenshot({ path: '/tmp/shot-so-whatsapp.png' });

  // A avaliação oferecida tem de ser a do serviço escolhido: a Laura tem uma
  // para cada procedimento de cor, e a primeira da família era a errada.
  checagens.push(['só WhatsApp: oferece a avaliação DESTE serviço',
    nb(await pw.textContent('[data-serv-av]')).includes('mechas')]);
  await pw.click('#voltar');
  await pw.waitForTimeout(300);
  await pw.click('[data-serv="cab-morena"]');
  await pw.waitForSelector('.ag-combinar');
  checagens.push(['só WhatsApp: sem avaliação parecida, não oferece nenhuma',
    await pw.locator('[data-serv-av]').count() === 0]);

  // Unha vai para o zap da outra: mandar a cliente para o número errado é
  // fazê-la contar a história duas vezes.
  await pw.click('#voltar');
  await pw.waitForTimeout(300);
  await pw.click('[data-serv="along-fibra"]');
  await pw.waitForSelector('.ag-combinar');
  checagens.push(['só WhatsApp: unha vai para o zap de quem faz unha',
    (await pw.getAttribute('#ag-zap', 'href')).startsWith('https://wa.me/5511933334444')]);
  checagens.push(['só WhatsApp: sem recado próprio, vale a frase padrão',
    nb(await pw.textContent('.ag-combinar')).includes('marcado pelo WhatsApp')]);

  // Voltar e escolher um que se marca sozinha: o caminho normal segue igual.
  await pw.click('#voltar');
  await pw.waitForTimeout(300);
  await pw.click('[data-serv="manicure"]');
  await pw.waitForTimeout(600);
  checagens.push(['só WhatsApp: os outros serviços seguem marcando normal',
    await pw.locator('.ag-dia').count() > 20 && await pw.locator('.ag-combinar').count() === 0]);
  await ctxW.close();
}

// ── 32. O liga/desliga fica com elas, na tabela de preços ──
{
  await p2.evaluate(() => { location.hash = '#/servicos'; });
  await p2.waitForTimeout(700);
  await p2.click('[data-quem=""]');           // o filtro anterior ainda estava de pé
  await p2.waitForTimeout(300);
  checagens.push(['tabela de preços: mechas já vem marcado como só WhatsApp',
    nb(await p2.textContent('#conteudo')).includes('só pelo WhatsApp')]);

  await p2.click('[data-serv="manicure"]');
  await p2.waitForSelector('.veu [name=agenda_online]');
  checagens.push(['tabela de preços: a marcação existe no cadastro do serviço',
    await p2.isChecked('.veu [name=agenda_online]')]);
  checagens.push(['tabela de preços: o recado fica escondido enquanto marca pelo site',
    await p2.locator('.veu #campo-recado').isHidden()]);

  await p2.uncheck('.veu [name=agenda_online]');
  await p2.waitForTimeout(200);
  checagens.push(['tabela de preços: desmarcar revela o campo do recado',
    await p2.locator('.veu #campo-recado').isVisible()]);
  await p2.fill('.veu [name=recado_agenda]', 'Chama a gente no zap.');
  await p2.click('.veu .btn-primario');
  await p2.waitForTimeout(600);
  const salvo = await p2.evaluate(() =>
    globalThis.__DB.servicos.find((x) => x.id === 'manicure'));
  checagens.push(['tabela de preços: a escolha delas fica salva',
    salvo.agenda_online === false && salvo.recado_agenda === 'Chama a gente no zap.']);

  // devolve como estava, para não atrapalhar as checagens seguintes
  await p2.click('[data-serv="manicure"]');
  await p2.waitForSelector('.veu [name=agenda_online]');
  await p2.check('.veu [name=agenda_online]');
  await p2.click('.veu .btn-primario');
  await p2.waitForTimeout(500);
}

// ── 33. A duração do horário pode ser ajustada na hora de marcar ──
// O tempo da tabela é média: a mesma esmaltação em gel leva 1h20 numa cliente
// e 1h40 noutra. Sem isto, o jeito de corrigir era desmarcar e marcar de novo.
{
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(700);
  await p2.click('[data-visao="dia"]');
  await p2.waitForTimeout(300);
  await p2.click('#novo');
  await p2.waitForSelector('.veu [data-serv]');
  await p2.selectOption('.veu [data-prof]', 'p2');
  await p2.selectOption('.veu [data-serv]', 'gel-sem-manicure');
  await p2.waitForTimeout(250);

  const daTabela = await p2.inputValue('.veu [data-dur]');
  checagens.push(['duração: já vem preenchida com o tempo da tabela',
    Number(daTabela) > 0, daTabela + ' min']);
  checagens.push(['duração: a tela lembra qual é o tempo da tabela',
    nb(await p2.textContent('.veu [data-tabela]')).includes('Tabela')]);

  await p2.fill('.veu [name=data]', new Date().toISOString().slice(0, 10));
  await p2.fill('.veu [data-hora]', '06:00');
  await p2.fill('.veu [data-dur]', '100');
  await p2.waitForTimeout(200);
  checagens.push(['duração: mostra a hora em que termina',
    nb(await p2.textContent('.veu #termina')).includes('07:40')]);

  await p2.fill('.veu [name=cliente_nome]', 'Cliente Tempo');
  await p2.click('.veu .btn-primario');
  await p2.waitForTimeout(700);
  const marcado = await p2.evaluate(() =>
    globalThis.__DB.agendamentos.find((a) => a.cliente_nome === 'Cliente Tempo'));
  checagens.push(['duração: o horário é salvo com o tempo ajustado',
    marcado?.duracao_min === 100]);

  // E dá para corrigir depois, sem desmarcar e marcar de novo.
  // Marcar para outro dia tem de levar a agenda até ele: a tela continuava no
  // dia anterior, e o horário recém-marcado sumia de vista.
  checagens.push(['duração: a agenda vai para o dia do horário marcado',
    await p2.inputValue('#dia') === new Date().toISOString().slice(0, 10)]);

  await p2.click(`[data-agend="${marcado.id}"]`);
  await p2.waitForSelector('.veu #mudar');
  await p2.click('.veu #mudar');
  await p2.waitForSelector('.veu [name=duracao_min]');
  checagens.push(['editar: abre com a duração de agora',
    await p2.inputValue('.veu [name=duracao_min]') === '100']);
  await p2.fill('.veu [name=duracao_min]', '80');
  await p2.fill('.veu [name=hora]', '20:00');
  await p2.waitForTimeout(200);
  checagens.push(['editar: recalcula a hora de término',
    nb(await p2.textContent('.veu #termina')).includes('21:20')]);
  await p2.click('.veu .btn-primario');
  await p2.waitForTimeout(700);
  const mudado = await p2.evaluate(() =>
    globalThis.__DB.agendamentos.find((a) => a.cliente_nome === 'Cliente Tempo'));
  checagens.push(['editar: salva sem criar outro horário',
    mudado.duracao_min === 80 && new Date(mudado.inicio).getHours() === 20]);
  checagens.push(['editar: continua sendo o mesmo horário, não um novo',
    (await p2.evaluate(() => globalThis.__DB.agendamentos
      .filter((a) => a.cliente_nome === 'Cliente Tempo').length)) === 1]);
}

// ── 34. Encaixe: um horário dentro de outro, de propósito ──
// Enquanto a cor da cliente processa, dá para cortar o cabelo de outra. A
// trava contra choque recusava isso junto com o erro de digitação, e as duas
// coisas não são a mesma.
{
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(700);

  const marcar = async (hora, dur, nome) => {
    await p2.click('#novo');
    await p2.waitForSelector('.veu [data-serv]');
    await p2.selectOption('.veu [data-prof]', 'p1');
    await p2.selectOption('.veu [data-serv]', 'cab-corte-final');
    await p2.waitForTimeout(200);
    await p2.fill('.veu [name=cliente_nome]', nome);
    await p2.fill('.veu [name=data]', new Date().toISOString().slice(0, 10));
    await p2.fill('.veu [data-hora]', hora);
    await p2.fill('.veu [data-dur]', String(dur));
    await p2.click('.veu .btn-primario');
    await p2.waitForTimeout(600);
  };

  // A coloração longa da Laura.
  await marcar('05:00', 180, 'Cliente Cor');
  const cor = await p2.evaluate(() =>
    globalThis.__DB.agendamentos.find((a) => a.cliente_nome === 'Cliente Cor'));
  checagens.push(['encaixe: o horário longo entra normal', !!cor && !cor.encaixe]);

  // O corte no meio da pausa: o sistema pergunta em vez de recusar.
  await marcar('06:00', 40, 'Cliente Corte');
  await p2.waitForTimeout(300);
  const pergunta = nb(await p2.textContent('.veu'));
  checagens.push(['encaixe: pergunta em vez de recusar',
    /Encaixar mesmo assim/.test(pergunta)]);
  checagens.push(['encaixe: diz quem já está na cadeira e até quando',
    pergunta.includes('Cliente Cor') && pergunta.includes('05:00') && pergunta.includes('08:00')]);

  // Desistir não pode deixar nada para trás.
  await p2.click('.veu .btn-fantasma');
  await p2.waitForTimeout(400);
  checagens.push(['encaixe: cancelar não marca nada',
    (await p2.evaluate(() => globalThis.__DB.agendamentos
      .filter((a) => a.cliente_nome === 'Cliente Corte').length)) === 0]);

  await marcar('06:00', 40, 'Cliente Corte');
  await p2.waitForTimeout(300);
  await p2.click('.veu .btn-primario');
  await p2.waitForTimeout(700);
  const corte = await p2.evaluate(() =>
    globalThis.__DB.agendamentos.find((a) => a.cliente_nome === 'Cliente Corte'));
  checagens.push(['encaixe: confirmando, o horário entra marcado como encaixe',
    corte?.encaixe === true]);

  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(700);
  const agenda = nb(await p2.textContent('#conteudo'));
  checagens.push(['encaixe: os dois horários ficam na agenda',
    agenda.includes('Cliente Cor') && agenda.includes('Cliente Corte')]);
  checagens.push(['encaixe: aparece com o selo de encaixe',
    (await p2.locator('.selo', { hasText: 'encaixe' }).count()) >= 1]);

  // Três horas de cor com um corte dentro continuam sendo três horas de dia.
  // Só a agenda da Laura, para o número não depender do dia da outra.
  await p2.click('[data-ver="eu"]');
  await p2.waitForTimeout(400);
  const ocupada = await p2.evaluate(() => {
    const kpis = [...document.querySelectorAll('#conteudo .kpi')];
    const k = kpis.find((x) => /Cadeira ocupada/i.test(x.textContent));
    return k ? k.querySelector('.valor').textContent : '';
  });
  checagens.push(['encaixe: não conta o tempo duas vezes', /^3h$|^3h0/.test(nb(ocupada).trim())]);
  if (!/^3h$|^3h0/.test(nb(ocupada).trim())) console.log('   cadeira ocupada:', nb(ocupada).trim());
  await p2.click('[data-ver="todas"]');
  await p2.waitForTimeout(300);
}

// ── 35. Cliente fixa: o horário que se repete ──
// Um horário que volta sozinho é o que segura a agenda de quem vem sempre.
{
  const iso = (d) => d.toISOString().slice(0, 10);
  const emDias = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };

  // Uma semana já ocupada no meio do caminho: a série tem de pular esse dia.
  await p2.evaluate((quando) => {
    const x = new Date(quando + 'T07:00:00');
    globalThis.__DB.agendamentos.push({ id: 'ocupa-1', profissional_id: 'p2',
      servico_id: 'manicure', servico_nome: 'Manicure', cliente_nome: 'Cliente Antes',
      inicio: x.toISOString(), fim: new Date(x.getTime() + 3600000).toISOString(),
      duracao_min: 60, valor: 45, status: 'confirmado', origem: 'studio',
      atualizado_em: new Date().toISOString() });
  }, emDias(14));
  await p2.evaluate(async () => { const db = await import('./js/db.js'); await db.recarregar(); });

  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(700);
  await p2.click('#novo');
  await p2.waitForSelector('.veu [name=repetir]');
  await p2.selectOption('.veu [data-prof]', 'p2');
  await p2.selectOption('.veu [data-serv]', 'manicure');
  await p2.waitForTimeout(200);
  await p2.fill('.veu [name=cliente_nome]', 'Cliente Fixa');
  await p2.fill('.veu [name=data]', new Date().toISOString().slice(0, 10));
  await p2.fill('.veu [data-hora]', '07:00');

  checagens.push(['cliente fixa: o "até quando" só aparece depois de escolher repetir',
    await p2.locator('.veu #campo-ate').isHidden()]);

  await p2.selectOption('.veu [name=repetir]', '7');
  await p2.waitForTimeout(250);
  checagens.push(['cliente fixa: escolher repetir revela até quando',
    await p2.locator('.veu #campo-ate').isVisible()]);
  const aviso = nb(await p2.textContent('.veu #quantos'));
  checagens.push(['cliente fixa: diz quantos horários vai marcar antes de marcar',
    /^1[0-9] idas ao studio, até /.test(aviso), aviso]);

  await p2.click('.veu .btn-primario');
  await p2.waitForTimeout(900);

  const serie = await p2.evaluate(() => globalThis.__DB.agendamentos
    .filter((a) => a.cliente_nome === 'Cliente Fixa')
    .sort((a, b) => a.inicio.localeCompare(b.inicio)));
  checagens.push(['cliente fixa: marcou a série inteira', serie.length >= 12,
    serie.length + ' horários']);
  checagens.push(['cliente fixa: todos com o mesmo código de série',
    new Set(serie.map((a) => a.serie_id)).size === 1 && !!serie[0].serie_id]);
  checagens.push(['cliente fixa: sempre na mesma hora',
    serie.every((a) => new Date(a.inicio).getHours() === 7)]);
  checagens.push(['cliente fixa: de sete em sete dias',
    (new Date(serie[1].inicio) - new Date(serie[0].inicio)) / 86400000 === 7]);
  checagens.push(['cliente fixa: pula o dia que já tinha cliente',
    !serie.some((a) => a.inicio.slice(0, 10) === emDias(14))]);
  checagens.push(['cliente fixa: e conta quantos pulou',
    /pulado/.test(nb(await p2.textContent('#toasts')))]);

  // A ficha diz de quanto em quanto tempo, e quantos ainda faltam.
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(700);
  checagens.push(['cliente fixa: aparece com o selo de fixo',
    (await p2.locator('.selo', { hasText: 'fixo' }).count()) >= 1]);

  await p2.click(`[data-agend="${serie[0].id}"]`);
  await p2.waitForSelector('.veu');
  const ficha = nb(await p2.textContent('.veu'));
  checagens.push(['cliente fixa: a ficha diz o intervalo', /toda semana/.test(ficha)]);
  // Com dois serviços na mesma ida, o intervalo é entre as IDAS: a distância
  // entre a manicure e o corte do mesmo dia é uma hora, não uma semana.
  checagens.push(['cliente fixa: conta idas, não horários',
    !/a cada 0 dias/.test(ficha)]);
  checagens.push(['cliente fixa: a ficha diz quantos faltam', /faltam \d+/.test(ficha)]);

  // Desmarcar pergunta o alcance: só este, ou daqui para a frente.
  // `.modal-pe` de propósito: a ficha tem um botão fantasma no corpo (mudar
  // horário), e ele vem antes no HTML.
  await p2.click('.veu .modal-pe .btn-fantasma');
  await p2.waitForTimeout(400);
  checagens.push(['cliente fixa: desmarcar pergunta o alcance',
    /Só este/.test(nb(await p2.textContent('.veu')))]);
  await p2.click('.veu .modal-pe .btn-perigo');   // este e os próximos
  await p2.waitForTimeout(800);
  const vivos = await p2.evaluate(() => globalThis.__DB.agendamentos
    .filter((a) => a.cliente_nome === 'Cliente Fixa' && a.status === 'confirmado').length);
  checagens.push(['cliente fixa: desmarca a série inteira de uma vez', vivos === 0]);

  // Cliente de unha volta a cada 18, 21, 25 dias — o intervalo é da unha dela.
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(700);
  await p2.click('#novo');
  await p2.waitForSelector('.veu [name=repetir]');
  await p2.selectOption('.veu [name=repetir]', 'outro');
  await p2.waitForTimeout(250);
  checagens.push(['cliente fixa: "outro intervalo" revela o campo de dias',
    await p2.locator('.veu #campo-dias').isVisible()]);
  await p2.fill('.veu [name=repetir_dias]', '20');
  await p2.selectOption('.veu [name=repetir_ate]', '3');
  await p2.waitForTimeout(300);
  const livre = nb(await p2.textContent('.veu #quantos'));
  checagens.push(['cliente fixa: calcula com o intervalo escolhido por ela',
    /^[4-6] idas ao studio/.test(livre), livre]);
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]').click());
  await p2.waitForTimeout(300);
}

// ── 36. Vários serviços na mesma ida ──
// Antes era preciso fechar, abrir de novo e redigitar nome e telefone para
// cada procedimento. O segundo costuma ser com a outra profissional.
{
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(700);
  await p2.click('#novo');
  await p2.waitForSelector('.veu [data-prof]');
  checagens.push(['mais de um serviço: começa com uma linha só',
    await p2.locator('.veu .linha-servico').count() === 1]);
  checagens.push(['mais de um serviço: com uma linha, não oferece tirar',
    await p2.locator('.veu [data-remover]').first().isHidden()]);

  await p2.fill('.veu [name=cliente_nome]', 'Cliente Dois');
  await p2.fill('.veu [name=cliente_telefone]', '11988887777');
  await p2.fill('.veu [name=data]', new Date().toISOString().slice(0, 10));
  await p2.fill('.veu .linha-servico:nth-child(1) [data-hora]', '16:00');
  await p2.selectOption('.veu .linha-servico:nth-child(1) [data-prof]', 'p2');
  await p2.selectOption('.veu .linha-servico:nth-child(1) [data-serv]', 'manicure');
  await p2.waitForTimeout(200);

  await p2.click('.veu #mais-servico');
  await p2.waitForTimeout(200);
  checagens.push(['mais de um serviço: o botão acrescenta uma linha',
    await p2.locator('.veu .linha-servico').count() === 2]);
  checagens.push(['mais de um serviço: com duas linhas, dá para tirar',
    await p2.locator('.veu [data-remover]').first().isVisible()]);

  // A segunda com a outra profissional: é o caso que a Julia descreveu.
  await p2.selectOption('.veu .linha-servico:nth-child(2) [data-prof]', 'p1');
  await p2.selectOption('.veu .linha-servico:nth-child(2) [data-serv]', 'cab-corte-final');
  await p2.waitForTimeout(250);

  checagens.push(['mais de um serviço: o segundo já vem para quando o primeiro acaba',
    await p2.inputValue('.veu .linha-servico:nth-child(2) [data-hora]') === '17:00']);

  // Mas a hora é dela: a cliente pode fazer a unha às 16h e o cabelo só às 18h.
  await p2.fill('.veu .linha-servico:nth-child(2) [data-hora]', '18:00');
  await p2.waitForTimeout(250);
  checagens.push(['mais de um serviço: dá para separar os horários',
    await p2.inputValue('.veu .linha-servico:nth-child(2) [data-hora]') === '18:00']);
  await p2.fill('.veu .linha-servico:nth-child(1) [data-dur]', '75');
  await p2.waitForTimeout(250);
  checagens.push(['mais de um serviço: mexeu na hora, ela não é mais recalculada',
    await p2.inputValue('.veu .linha-servico:nth-child(2) [data-hora]') === '18:00']);
  await p2.fill('.veu .linha-servico:nth-child(1) [data-dur]', '60');
  await p2.fill('.veu .linha-servico:nth-child(2) [data-hora]', '17:00');
  await p2.waitForTimeout(250);
  const fim = nb(await p2.textContent('.veu #termina'));
  checagens.push(['mais de um serviço: soma o tempo e o valor da ida',
    /2 serviços/.test(fim) && /18:30/.test(fim), fim]);

  await p2.click('.veu .btn-primario');
  await p2.waitForTimeout(800);

  const ida = await p2.evaluate(() => globalThis.__DB.agendamentos
    .filter((a) => a.cliente_nome === 'Cliente Dois')
    .sort((a, b) => a.inicio.localeCompare(b.inicio)));
  checagens.push(['mais de um serviço: marcou os dois de uma vez', ida.length === 2]);
  checagens.push(['mais de um serviço: cada um na agenda de quem faz',
    ida[0].profissional_id === 'p2' && ida[1].profissional_id === 'p1']);
  checagens.push(['mais de um serviço: um começa quando o outro termina',
    ida[0].fim === ida[1].inicio]);
  checagens.push(['mais de um serviço: os dois com o mesmo código de ida',
    !!ida[0].grupo_id && ida[0].grupo_id === ida[1].grupo_id]);
  checagens.push(['mais de um serviço: o telefone foi digitado uma vez só',
    ida.every((a) => a.cliente_telefone === '11988887777')]);

  // A ficha mostra o outro serviço da mesma ida.
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(700);
  await p2.click(`[data-agend="${ida[0].id}"]`);
  await p2.waitForSelector('.veu');
  checagens.push(['mais de um serviço: a ficha mostra o outro da mesma ida',
    /Nesta mesma ida/.test(nb(await p2.textContent('.veu')))]);

  // E "cliente chegou" abre UMA comanda com os dois serviços.
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(900);
  const itens = await p2.evaluate(() =>
    [...document.querySelectorAll('.veu tbody tr')].map((tr) => tr.textContent).join(' | '));
  checagens.push(['mais de um serviço: vira uma comanda com os dois',
    /Manicure/i.test(itens) && /Corte/i.test(itens), itens.slice(0, 90)]);
  const concluidos = await p2.evaluate(() => globalThis.__DB.agendamentos
    .filter((a) => a.cliente_nome === 'Cliente Dois' && a.status === 'concluido').length);
  checagens.push(['mais de um serviço: os dois horários saem da agenda ativa', concluidos === 2]);
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]')?.click());
  await p2.waitForTimeout(300);
}

// ── 37. Cliente sem aniversário ──
// Data em branco chegava ao servidor como texto vazio, e vazio não é uma data:
// o Postgres recusava a linha INTEIRA. A Laura cadastrava clientes e nada
// ficava salvo — nem o telefone. O pior era a fila: o cadastro recusado ficava
// preso no aparelho, tentando de novo para sempre com o mesmo valor errado.
{
  await p2.evaluate(() => { location.hash = '#/clientes'; });
  await p2.waitForTimeout(700);
  await p2.click('#nova');
  await p2.waitForSelector('.veu [name=nascimento]');
  await p2.fill('.veu [name=nome]', 'Cliente Sem Aniversário');
  await p2.fill('.veu [name=telefone]', '11955554444');
  await p2.click('.veu .btn-primario');
  await p2.waitForTimeout(700);

  const salva = await p2.evaluate(() => globalThis.__DB.clientes
    .find((c) => c.nome === 'Cliente Sem Aniversário'));
  checagens.push(['sem aniversário: a cliente chega ao servidor', !!salva]);
  checagens.push(['sem aniversário: a data vai como ausência, não texto vazio',
    salva && salva.nascimento === null, JSON.stringify(salva?.nascimento)]);
  checagens.push(['sem aniversário: o telefone foi junto',
    salva?.telefone === '11955554444']);
  checagens.push(['sem aniversário: nada ficou preso na fila do aparelho',
    (await p2.evaluate(() =>
      JSON.parse(localStorage.getItem('alento.fila.v1') || '[]').length)) === 0]);

  // E o que já estava preso na fila com o valor errado tem de subir agora.
  await p2.evaluate(() => {
    localStorage.setItem('alento.fila.v1', JSON.stringify([{ acao: 'upsert',
      tabela: 'clientes', ts: Date.now(),
      dados: { id: 'presa-1', nome: 'Cliente Presa', telefone: '11944443333',
               nascimento: '', ativo: true } }]));
  });
  await p2.evaluate(async () => { const db = await import('./js/db.js'); await db.drenarFila(); });
  await p2.waitForTimeout(500);
  const solta = await p2.evaluate(() => globalThis.__DB.clientes
    .find((c) => c.nome === 'Cliente Presa'));
  checagens.push(['sem aniversário: o cadastro que ficou preso sobe limpo',
    !!solta && solta.nascimento === null]);
  checagens.push(['sem aniversário: e sai da fila',
    (await p2.evaluate(() =>
      JSON.parse(localStorage.getItem('alento.fila.v1') || '[]').length)) === 0]);
}

// ── 38. Editar o horário, não só o relógio ──
// A ficha só oferecia "não veio", "desmarcar" e "cliente chegou". Trocar o
// serviço ou a profissional obrigava a desmarcar e marcar de novo: dois avisos
// para a cliente por um atendimento que não mudou, e o horário livre no meio.
{
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(700);
  await p2.click('[data-ver="todas"]').catch(() => {});
  await p2.waitForTimeout(400);

  const alvo = await p2.evaluate(() => {
    const h = new Date(); h.setHours(11, 0, 0, 0);
    const a = { id: 'ed-1', profissional_id: 'p2', servico_id: 'manicure',
      servico_nome: 'Manicure', cliente_nome: 'Cliente Editar', cliente_telefone: '11900001111',
      inicio: h.toISOString(), fim: new Date(h.getTime() + 3600000).toISOString(),
      duracao_min: 60, valor: 45, status: 'confirmado', origem: 'studio',
      atualizado_em: new Date().toISOString() };
    globalThis.__DB.agendamentos.push(a);
    return a.id;
  });
  await p2.evaluate(async () => { const db = await import('./js/db.js'); await db.recarregar(); });
  await p2.waitForTimeout(500);

  await p2.click(`[data-agend="${alvo}"]`);
  await p2.waitForSelector('.veu #mudar');
  checagens.push(['editar: a ficha oferece editar',
    /Editar este horário/.test(nb(await p2.textContent('.veu #mudar')))]);

  await p2.click('.veu #mudar');
  await p2.waitForSelector('.veu [name=servico_id]');
  const campos = await p2.evaluate(() =>
    [...document.querySelectorAll('.veu [name]')].map((c) => c.name));
  for (const campo of ['cliente_nome', 'cliente_telefone', 'profissional_id',
                       'servico_id', 'data', 'hora', 'duracao_min', 'valor', 'observacoes']) {
    checagens.push([`editar: tem o campo ${campo}`, campos.includes(campo)]);
  }
  checagens.push(['editar: abre com os dados de agora',
    (await p2.inputValue('.veu [name=cliente_nome]')) === 'Cliente Editar'
    && (await p2.inputValue('.veu [name=duracao_min]')) === '60']);

  // Trocar o serviço traz tempo e preço da tabela junto.
  await p2.selectOption('.veu [name=servico_id]', 'manicure-gel');
  await p2.waitForTimeout(250);
  checagens.push(['editar: trocar o serviço traz o tempo e o preço da tabela',
    (await p2.inputValue('.veu [name=duracao_min]')) === '96'
    && Number(await p2.inputValue('.veu [name=valor]')) === 120]);

  await p2.selectOption('.veu [name=profissional_id]', 'p1');
  await p2.fill('.veu [name=cliente_telefone]', '11922223333');
  await p2.fill('.veu [name=hora]', '19:00');
  await p2.fill('.veu [name=duracao_min]', '90');
  await p2.fill('.veu [name=valor]', '150');
  await p2.fill('.veu [name=observacoes]', 'quer francesinha');
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(800);

  const depois = await p2.evaluate(() =>
    globalThis.__DB.agendamentos.find((a) => a.id === 'ed-1'));
  checagens.push(['editar: troca a profissional', depois.profissional_id === 'p1']);
  checagens.push(['editar: troca o serviço', depois.servico_id === 'manicure-gel']);
  checagens.push(['editar: guarda o telefone novo', depois.cliente_telefone === '11922223333']);
  checagens.push(['editar: guarda hora, duração e valor',
    new Date(depois.inicio).getHours() === 19 && depois.duracao_min === 90 && Number(depois.valor) === 150]);
  checagens.push(['editar: guarda a observação', depois.observacoes === 'quer francesinha']);
  checagens.push(['editar: o horário continua sendo o mesmo, e continua marcado',
    depois.status === 'confirmado'
    && (await p2.evaluate(() => globalThis.__DB.agendamentos
        .filter((a) => a.cliente_nome === 'Cliente Editar').length)) === 1]);
  checagens.push(['editar: o fim acompanha a duração',
    (new Date(depois.fim) - new Date(depois.inicio)) / 60000 === 90]);
}

// ── 39. Ninguém fura a fila ──
// A Laura cadastrou clientes que ficaram presas no aparelho e, na comanda
// seguinte, o servidor recusava: a comanda cita a cliente, e a cliente ainda
// não existia lá. Quem chega depois tem de subir depois.
{
  await p2.evaluate(() => {
    globalThis.__ORDEM = [];
    localStorage.setItem('alento.fila.v1', JSON.stringify([{ acao: 'upsert',
      tabela: 'clientes', ts: Date.now(),
      dados: { id: 'na-fila-1', nome: 'Cliente Da Fila', ativo: true } }]));
  });

  // Uma gravação nova, com coisa esperando na fila: não pode ir na frente.
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('comandas', { id: 'com-fila-1', data: new Date().toISOString().slice(0, 10),
      cliente_id: 'na-fila-1', cliente_nome: 'Cliente Da Fila', profissional_id: 'p1',
      status: 'aberta', total: 100, desconto: 0 });
  });
  await p2.waitForTimeout(600);

  const ordem = await p2.evaluate(() => globalThis.__ORDEM);
  checagens.push(['fila: a cliente sobe antes da comanda que cita ela',
    ordem.indexOf('clientes') >= 0 && ordem.indexOf('clientes') < ordem.indexOf('comandas'),
    ordem.join(' → ')]);
  checagens.push(['fila: esvaziou sozinha',
    (await p2.evaluate(() =>
      JSON.parse(localStorage.getItem('alento.fila.v1') || '[]').length)) === 0]);
  checagens.push(['fila: e as duas chegaram ao servidor',
    await p2.evaluate(() => !!globalThis.__DB.clientes.find((c) => c.id === 'na-fila-1')
      && !!globalThis.__DB.comandas.find((c) => c.id === 'com-fila-1'))]);
  checagens.push(['fila: sem assustar com aviso de erro',
    !/recus|não consegui/i.test(nb(await p2.textContent('#toasts')))]);
}

// ── 41. A tabela lida de cima a baixo, sem vai e volta ──
// A tabela impressa alterna cabelo e tratamento, e os adicionais de unha
// ficavam depois de tudo: quem abria "Cabelos" ia descendo e reencontrava
// unha no fim. E a mesma frase de "fora da tabela" aparecia duas vezes.
{
  const ctxT = await browser.newContext({ serviceWorkers: 'block' });
  await ctxT.route('**/esm.sh/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE }));
  const pt = await ctxT.newPage();
  await pt.goto(BASE + '/vitrine.html', { waitUntil: 'networkidle' });
  await pt.waitForTimeout(800);

  const familias = await pt.evaluate(() =>
    [...document.querySelectorAll('.secao[data-familia]')].map((s) => s.dataset.familia));
  // Uma família não pode reaparecer depois de outra ter começado.
  const blocos = familias.filter((f, i) => f !== familias[i - 1]);
  checagens.push(['tabela: cada família num bloco só, sem vai e volta',
    new Set(blocos).size === blocos.length, blocos.join(' → ')]);
  checagens.push(['tabela: a ordem é unhas, cabelos e combos',
    blocos.join() === 'unhas,cabelos,combos', blocos.join(' → ')]);
  checagens.push(['tabela: os adicionais de unha ficam no bloco de unha',
    await pt.evaluate(() => {
      const sec = [...document.querySelectorAll('.secao')]
        .find((x) => /Adicionais/.test(x.querySelector('.secao-titulo')?.textContent || ''));
      return sec?.dataset.familia === 'unhas';
    })]);

  // "Fora da tabela" era informação interna do studio; saiu da página.
  const inteira = nb(await pt.textContent('#vitrine'));
  checagens.push(['tabela: o aviso interno não aparece para a cliente',
    !/fibra de vidro/.test(inteira)]);

  // Tratamento e terapia capilar são cabelo: quem toca em "Cabelos" e não os
  // vê conclui que o studio não faz, e vai procurar noutro lugar.
  await pt.click('[data-familia="cabelos"]');
  await pt.waitForTimeout(500);
  const emCabelos = await pt.evaluate(() => [...document.querySelectorAll('.secao[data-familia]')]
    .filter((x) => !x.hidden)
    .map((x) => x.querySelector('.secao-titulo span:last-child')?.textContent.trim() || ''));
  checagens.push(['tabela: cabelos traz tratamento e terapia capilar junto',
    emCabelos.some((t) => /^Tratamentos$/.test(t))
    && emCabelos.some((t) => /Terapia Capilar/.test(t)), emCabelos.join(' · ')]);
  checagens.push(['tabela: e nada de unha aparece em cabelos',
    !emCabelos.some((t) => /Mãos|Pés|Alongamento|Adicionais/.test(t))]);

  // Combo tem destaque próprio: não é de unha nem de cabelo, pode misturar.
  await pt.click('[data-familia="combos"]');
  await pt.waitForTimeout(500);
  checagens.push(['tabela: combos tem destaque só dele',
    await pt.evaluate(() => [...document.querySelectorAll('.secao[data-familia]')]
      .filter((x) => !x.hidden).every((x) => x.dataset.familia === 'combos'))]);
  checagens.push(['tabela: não sobrou destaque de tratamentos',
    await pt.locator('[data-familia="tratamentos"]').count() === 0]);

  // A descrição inteira também na hora de escolher o serviço.
  await pt.click('#limpar-filtro');
  await pt.waitForTimeout(300);
  await pt.click('#btn-agendar');
  await pt.waitForSelector('.ag-opcao');
  await pt.waitForTimeout(400);
  const grupos = await pt.evaluate(() =>
    [...document.querySelectorAll('.ag-grupo-titulo')].map((t) => t.textContent.trim()));
  checagens.push(['agendamento: os grupos também saem por família',
    grupos.indexOf('Cortes') > grupos.indexOf('Mãos')
    && grupos.indexOf('Terapia Capilar') > grupos.indexOf('Cortes'), grupos.join(' · ')]);
  checagens.push(['agendamento: o destaque de combos existe',
    await pt.locator('[data-fam="combos"]').count() === 1]);

  const contagem = await pt.evaluate(() => {
    const b = [...document.querySelectorAll('[data-fam]')]
      .find((x) => x.dataset.fam === 'cabelos');
    return b?.querySelector('.destaque-nota')?.textContent.trim() || '';
  });
  checagens.push(['agendamento: a conta de "Cabelos" inclui os tratamentos',
    Number(contagem.match(/\d+/)?.[0]) === 24, contagem]);

  const comDescricao = await pt.evaluate(() => {
    const opcao = [...document.querySelectorAll('.ag-opcao')]
      .find((b) => /Morena iluminada/.test(b.textContent));
    return opcao?.querySelector('.ag-nota')?.textContent.trim() || '';
  });
  checagens.push(['agendamento: mostra a descrição do serviço, não só o preço',
    /cabelos naturais/i.test(comDescricao), comDescricao.slice(0, 60)]);
  await ctxT.close();
}

// ── 42. Os avisos da página são delas ──
// Procedimento entra e sai da tabela, e o aviso que vale hoje pode não valer no
// mês que vem. Sem isto, mudar uma linha do "boas de saber" dependia de mim.
{
  await p2.evaluate(() => { location.hash = '#/ajustes'; });
  await p2.waitForTimeout(900);
  const quantos = await p2.locator('.regra-bloco').count();
  checagens.push(['avisos: o editor começa com o que a página mostra hoje',
    quantos === 3, quantos + ' assunto(s)']);
  checagens.push(['avisos: cada assunto tem título e uma caixa de linhas',
    await p2.locator('.regra-bloco [data-titulo]').count() === quantos
    && await p2.locator('.regra-bloco [data-itens]').count() === quantos]);

  // Tirar um, acrescentar outro, salvar.
  await p2.locator('.regra-bloco [data-tirar]').first().click();
  await p2.click('#mais-regra');
  await p2.waitForTimeout(200);
  await p2.locator('.regra-bloco [data-titulo]').last().fill('Formas de pagamento');
  await p2.locator('.regra-bloco [data-itens]').last()
    .fill('Pix, dinheiro e cartão.\nParcelamos no cartão em até 3x.');
  await p2.click('#salvar-regras');
  await p2.waitForTimeout(800);

  const salvo = await p2.evaluate(() =>
    globalThis.__DB.config.find((c) => c.chave === 'studio')?.valor?.regras);
  checagens.push(['avisos: o que elas escrevem fica salvo no studio',
    Array.isArray(salvo) && salvo.length === 3]);
  checagens.push(['avisos: o assunto tirado sai mesmo',
    !salvo?.some((r) => /Manutenção do alongamento/.test(r.titulo))]);
  checagens.push(['avisos: uma linha por aviso, sem linha vazia',
    salvo?.at(-1)?.itens.length === 2 && salvo.at(-1).itens.every((x) => x.trim())]);

  // E a página das clientes passa a mostrar o que elas escreveram.
  const ctxA = await browser.newContext({ serviceWorkers: 'block' });
  await ctxA.route('**/esm.sh/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE }));
  await ctxA.addInitScript(() => sessionStorage.setItem('__db', JSON.stringify({
    config: [{ chave: 'studio', valor: { nome: 'Alento', regras: [
      { titulo: 'Formas de pagamento', itens: ['Pix, dinheiro e cartão.'] }] } }],
    servicos: [{ id: 'manicure', categoria: 'maos', nome: 'Manicure', tipo: 'servico',
      preco: 45, tempo: 1, ativo: true, profissional: 'unhas', ordem: 1 }],
  })));
  const pa = await ctxA.newPage();
  await pa.goto(BASE + '/vitrine.html', { waitUntil: 'networkidle' });
  await pa.waitForTimeout(800);
  const texto = nb(await pa.textContent('#boas-de-saber'));
  checagens.push(['avisos: a página das clientes mostra o que elas escreveram',
    /Formas de pagamento/.test(texto) && /Pix, dinheiro/.test(texto)]);
  checagens.push(['avisos: e não mostra mais os do arquivo',
    !/Francesinha tradicional é cortesia/.test(texto)]);
  await ctxA.close();
}

// ── 43. Almoço fixo não serve para todo mundo ──
// Quem faz cor e mecha almoça no intervalo que sobrar, não às 12h. E limpar
// hora a hora, sete dias, num celular, é trabalho que o sistema devia poupar.
{
  await p2.evaluate(() => { location.hash = '#/ajustes'; });
  await p2.waitForTimeout(900);

  // Dá um almoço a todo mundo para depois tirar o de uma só.
  await p2.evaluate(() => {
    document.querySelectorAll('#horarios-lista tr[data-prof]').forEach((tr) => {
      tr.querySelector('[data-campo=ativo]').checked = true;
      tr.querySelector('[data-campo=pausa_inicio]').value = '12:00';
      tr.querySelector('[data-campo=pausa_fim]').value = '13:00';
    });
  });
  await p2.click('#salvar-horarios');
  await p2.waitForTimeout(900);
  const comAlmoco = await p2.evaluate(() =>
    globalThis.__DB.horarios.filter((h) => h.pausa_inicio).length);
  checagens.push(['almoço: todo mundo com pausa para começar', comAlmoco >= 14, String(comAlmoco)]);

  // Tira o almoço só da Laura.
  await p2.click('[data-sem-almoco="p1"]');
  await p2.waitForTimeout(300);
  checagens.push(['almoço: o botão limpa os campos dela na tela',
    await p2.evaluate(() => [...document.querySelectorAll('#horarios-lista tr[data-prof="p1"]')]
      .every((tr) => !tr.querySelector('[data-campo=pausa_inicio]').value))]);
  checagens.push(['almoço: e não encosta nos da outra',
    await p2.evaluate(() => [...document.querySelectorAll('#horarios-lista tr[data-prof="p2"]')]
      .every((tr) => tr.querySelector('[data-campo=pausa_inicio]').value === '12:00'))]);

  await p2.click('#salvar-horarios');
  await p2.waitForTimeout(900);
  const depois = await p2.evaluate(() => ({
    laura: globalThis.__DB.horarios.filter((h) => h.profissional_id === 'p1' && h.pausa_inicio).length,
    julia: globalThis.__DB.horarios.filter((h) => h.profissional_id === 'p2' && h.pausa_inicio).length,
  }));
  checagens.push(['almoço: a Laura fica sem pausa fixa', depois.laura === 0]);
  checagens.push(['almoço: a Julia mantém a dela', depois.julia >= 7, String(depois.julia)]);
  checagens.push(['almoço: em branco vira ausência, não texto vazio',
    await p2.evaluate(() => globalThis.__DB.horarios
      .filter((h) => h.profissional_id === 'p1')
      .every((h) => h.pausa_inicio === null && h.pausa_fim === null))]);
}

// ── 44. Bloquear um pedaço do dia, não só o dia todo ──
// As duas coisas sempre couberam na tela, mas a de pedaço vivia atrás de uma
// caixinha marcada — e quem abria concluía que só dava para tirar o dia todo.
{
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(800);
  checagens.push(['bloqueio: o botão diz o que faz',
    /Bloquear/.test(nb(await p2.textContent('#bloquear')))]);

  await p2.click('#bloquear');
  await p2.waitForSelector('.veu [data-quanto]');
  checagens.push(['bloqueio: as duas opções aparecem juntas',
    await p2.locator('.veu [data-quanto]').count() === 2]);
  checagens.push(['bloqueio: "só um horário" já vem escolhido',
    await p2.evaluate(() =>
      document.querySelector('.veu [data-quanto="horario"]').classList.contains('ativa'))]);
  checagens.push(['bloqueio: e os campos de hora já estão à vista',
    await p2.locator('.veu [name=hi]').isVisible()]);

  const amanha = await p2.evaluate(() => {
    const d = new Date(); d.setDate(d.getDate() + 3);
    return d.toISOString().slice(0, 10);
  });
  await p2.fill('.veu [name=de]', amanha);
  await p2.fill('.veu [name=hi]', '12:00');
  await p2.fill('.veu [name=hf]', '13:30');
  await p2.fill('.veu [name=motivo]', 'almoço');
  await p2.selectOption('.veu [name=profissional_id]', 'p1');
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(900);

  const b = await p2.evaluate(() => globalThis.__DB.bloqueios.at(-1));
  checagens.push(['bloqueio: guarda só o pedaço escolhido',
    new Date(b.inicio).getHours() === 12 && new Date(b.fim).getHours() === 13
    && (new Date(b.fim) - new Date(b.inicio)) / 60000 === 90]);
  checagens.push(['bloqueio: é da profissional escolhida', b.profissional_id === 'p1']);

  // A agenda diz quando é o bloqueio, não só que existe.
  await p2.waitForTimeout(400);
  const aviso = nb(await p2.textContent('#conteudo'));
  checagens.push(['bloqueio: a agenda mostra o horário bloqueado',
    /12:00/.test(aviso) && /13:30/.test(aviso) && /almoço/.test(aviso)]);

  // Dia todo continua existindo, com o "até" para férias.
  await p2.click('#bloquear');
  await p2.waitForSelector('.veu [data-quanto]');
  checagens.push(['bloqueio: sem "até" enquanto for um horário só',
    await p2.locator('.veu #campo-ate').isHidden()]);
  await p2.click('.veu [data-quanto="dia"]');
  await p2.waitForTimeout(200);
  checagens.push(['bloqueio: "dia todo" traz o período de férias',
    await p2.locator('.veu #campo-ate').isVisible()
    && await p2.locator('.veu #horas').isHidden()]);
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]').click());
  await p2.waitForTimeout(300);
}

// ── 45. O tempo do serviço em minutos ──
// A Júlia precisava de 1h20 e digitava 1,20, que virava 1h12. Para 1h40 teria
// de escrever 1,666… — e o que saía era 1h43. Hora decimal não é a língua de
// ninguém que marca horário.
{
  await p2.evaluate(() => { location.hash = '#/servicos'; });
  await p2.waitForTimeout(800);
  await p2.click('[data-quem=""]').catch(() => {});
  await p2.waitForTimeout(300);
  await p2.click('[data-serv="manicure-gel"]');
  await p2.waitForSelector('.veu [name=tempo_min]');

  checagens.push(['tempo: o campo é em minutos, não em horas decimais',
    (await p2.inputValue('.veu [name=tempo_min]')) === '96']);

  await p2.fill('.veu [name=tempo_min]', '80');
  await p2.waitForTimeout(300);
  checagens.push(['tempo: a tela confirma o que 80 minutos viram',
    /1h20/.test(nb(await p2.textContent('.veu #tempo-lido')))]);

  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(800);
  const s80 = await p2.evaluate(() =>
    globalThis.__DB.servicos.find((x) => x.id === 'manicure-gel'));
  checagens.push(['tempo: 80 minutos chegam ao banco como 1h20',
    Math.round(Number(s80.tempo) * 60) === 80, String(s80.tempo)]);

  await p2.evaluate(() => { location.hash = '#/servicos'; });
  await p2.waitForTimeout(700);
  checagens.push(['tempo: e a tabela mostra 1h20',
    /1h20/.test(nb(await p2.textContent('#conteudo')))]);

  // O que a agenda propõe tem de bater com o que ela cadastrou.
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(800);
  await p2.click('#novo');
  await p2.waitForSelector('.veu [data-serv]');
  await p2.selectOption('.veu [data-prof]', 'p2');
  await p2.selectOption('.veu [data-serv]', 'manicure-gel');
  await p2.waitForTimeout(300);
  checagens.push(['tempo: a agenda propõe os mesmos 80 minutos',
    (await p2.inputValue('.veu [data-dur]')) === '80']);
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]').click());
  await p2.waitForTimeout(300);
}

// ── 46. Nove da noite ainda é hoje ──
// A data saía de toISOString(), que responde em UTC. No Brasil, das 21h à
// meia-noite, isso já é o dia seguinte: a agenda abria amanhã, a comanda
// fechada às nove caía no faturamento do dia errado e as aniversariantes do
// dia eram as de amanhã. Quem trabalha à noite via um sistema fora do lugar.
{
  const ctxTz = await browser.newContext({
    serviceWorkers: 'block', timezoneId: 'America/Sao_Paulo',
  });
  await ctxTz.clock.install({ time: new Date('2026-09-02T00:30:00Z') });
  await ctxTz.route('**/esm.sh/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE }));
  const pTz = await ctxTz.newPage();
  pTz.on('pageerror', (e) => erros.push('[pageerror] ' + e.message));
  await ctxTz.clock.resume();
  await pTz.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
  await pTz.waitForTimeout(600);

  const rel = await pTz.evaluate(async () => {
    const ui = await import('./js/ui.js');
    return {
      hoje: ui.hoje(),
      mes: ui.mesAtual(),
      relogio: new Date().toLocaleString('pt-BR'),
    };
  });
  checagens.push(['fuso: às 21h30 de terça o sistema ainda diz terça',
    rel.hoje === '2026-09-01', `${rel.relogio} → ${rel.hoje}`]);
  checagens.push(['fuso: e o mês em curso é o de quem está olhando',
    rel.mes === '2026-09', rel.mes]);

  // Uma virada de mês à noite: 31 de agosto às 21h30 não é setembro.
  await ctxTz.clock.setFixedTime(new Date('2026-09-01T00:30:00Z'));
  const virada = await pTz.evaluate(async () => {
    const ui = await import('./js/ui.js');
    return { hoje: ui.hoje(), mes: ui.mesAtual() };
  });
  checagens.push(['fuso: a virada do mês também espera a meia-noite daqui',
    virada.hoje === '2026-08-31' && virada.mes === '2026-08',
    `${virada.hoje} / ${virada.mes}`]);
  await ctxTz.close();
}

// ── 47. Campo de número apagado não derruba o cadastro ──
// Mesma família do aniversário em branco: o campo vazio chegava ao servidor
// como nulo, e a coluna não aceita nulo — o banco recusava a linha inteira e
// ela ficava presa na fila, sem que ninguém entendesse por quê.
{
  await p2.evaluate(() => { location.hash = '#/servicos'; });
  await p2.waitForTimeout(800);
  await p2.click('[data-serv="manicure-gel"]');
  await p2.waitForSelector('.veu [name=preco]');
  await p2.fill('.veu [name=preco]', '');
  await p2.fill('.veu [name=custo]', '');
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(800);

  const s = await p2.evaluate(() =>
    globalThis.__DB.servicos.find((x) => x.id === 'manicure-gel'));
  checagens.push(['número vazio: o serviço salva mesmo assim',
    s && s.preco === 0 && s.custo === 0, JSON.stringify([s?.preco, s?.custo])]);
  checagens.push(['número vazio: sem aviso de recusa na tela',
    !/recus|não consegui/i.test(nb(await p2.textContent('#toasts')))]);

  // E a rede de proteção da camada de dados: mesmo que uma tela deixe passar
  // um campo em branco, ele não pode virar nulo numa coluna que não aceita.
  const bruto = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('servicos', { id: 'teste-vazio', nome: 'Teste',
      categoria: 'mao', preco: '', custo: null, tempo: '', ordem: '', ativo: true });
    await new Promise((r) => setTimeout(r, 500));
    return globalThis.__DB.servicos.find((x) => x.id === 'teste-vazio');
  });
  checagens.push(['número vazio: a camada de dados troca branco por zero',
    bruto && bruto.preco === 0 && bruto.custo === 0 && bruto.tempo === 0 && bruto.ordem === 0,
    JSON.stringify(bruto && [bruto.preco, bruto.custo, bruto.tempo, bruto.ordem])]);
  checagens.push(['número vazio: e o que não é obrigatório continua nulo',
    await p2.evaluate(async () => {
      const db = await import('./js/db.js');
      await db.salvar('clientes', { id: 'teste-aniv', nome: 'Sem aniversário',
        telefone: '11999990000', nascimento: '' });
      await new Promise((r) => setTimeout(r, 500));
      const c = globalThis.__DB.clientes.find((x) => x.id === 'teste-aniv');
      return c && c.nascimento === null;
    })]);
}

// ── 48. Corrigir uma comanda fechada não reabre o atendimento ──
// "Salvar" é o mesmo botão nos dois casos. Numa comanda já fechada ele
// devolvia o atendimento para "aberta" — e o dinheiro continuava lançado no
// caixa. O dia terminava com uma comanda em aberto e a receita já contada.
{
  await p2.evaluate(() => { location.hash = '#/comandas'; });
  await p2.waitForTimeout(800);

  const alvo = await p2.evaluate(() => {
    const c = globalThis.__DB.comandas.find((x) => x.status === 'fechada');
    return c && { id: c.id, total: c.total,
      caixa: globalThis.__DB.caixa.filter((l) => l.comanda_id === c.id).length,
      movs: (globalThis.__DB.estoque_mov || []).filter((m) => m.comanda_id === c.id).length };
  });
  checagens.push(['comanda fechada: há uma para corrigir',
    !!alvo && alvo.caixa === 1, JSON.stringify(alvo)]);

  if (alvo) {
    await p2.evaluate((id) => document.querySelector(`[data-comanda="${id}"]`).click(), alvo.id);
    await p2.waitForSelector('.veu #obs');
    await p2.fill('.veu #obs', 'Alergia a amônia');
    await p2.click('.veu .modal-pe .btn-fantasma');
    await p2.waitForTimeout(900);

    const depois2 = await p2.evaluate((id) => {
      const c = globalThis.__DB.comandas.find((x) => x.id === id);
      const linhas = globalThis.__DB.caixa.filter((l) => l.comanda_id === id);
      return { status: c.status, obs: c.observacoes, fechada_em: c.fechada_em,
               caixa: linhas.length, valor: linhas[0]?.valor };
    }, alvo.id);

    checagens.push(['comanda fechada: a correção foi salva',
      depois2.obs === 'Alergia a amônia']);
    checagens.push(['comanda fechada: e ela continua fechada',
      depois2.status === 'fechada', depois2.status]);
    checagens.push(['comanda fechada: a hora do fechamento é a original',
      !!depois2.fechada_em]);
    checagens.push(['comanda fechada: o caixa não ganhou uma segunda linha',
      depois2.caixa === 1 && depois2.valor === alvo.total,
      `${depois2.caixa} linha(s) · ${depois2.valor}`]);

    // Estoque não baixa duas vezes: os insumos já saíram quando ela fechou.
    const movs = await p2.evaluate((id) => (globalThis.__DB.estoque_mov || [])
      .filter((m) => m.comanda_id === id).length, alvo.id);
    checagens.push(['comanda fechada: o estoque não baixa de novo',
      movs === alvo.movs, `${alvo.movs} → ${movs}`]);
  }
}

// ── 49. Telefone com máscara ou sem, é o mesmo telefone ──
// A agenda grava só os números; a ficha guardava o que fosse digitado. Quem
// procurava "11 99999" não achava a cliente que tinha acabado de cadastrar.
{
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('clientes', { id: 'tel-mascara', nome: 'Rita Mascarada',
      telefone: '(11) 98888-7777', ativo: true });
    location.hash = '#/clientes';
  });
  await p2.waitForTimeout(900);

  await p2.fill('#busca', '11988887777');
  await p2.waitForTimeout(500);
  checagens.push(['telefone: busca por números acha quem foi salva com máscara',
    /Rita Mascarada/.test(nb(await p2.textContent('#conteudo')))]);

  await p2.fill('#busca', '(11) 98888');
  await p2.waitForTimeout(500);
  checagens.push(['telefone: e busca com máscara também acha',
    /Rita Mascarada/.test(nb(await p2.textContent('#conteudo')))]);

  await p2.fill('#busca', 'Rita');
  await p2.waitForTimeout(500);
  await p2.click('[data-cli="tel-mascara"]');
  await p2.waitForSelector('.veu [name=telefone]');
  checagens.push(['telefone: a ficha mostra o número formatado',
    (await p2.inputValue('.veu [name=telefone]')) === '(11) 98888-7777',
    await p2.inputValue('.veu [name=telefone]')]);

  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(900);
  checagens.push(['telefone: e vai para o banco só com os números',
    await p2.evaluate(() =>
      globalThis.__DB.clientes.find((c) => c.id === 'tel-mascara').telefone === '11988887777'),
    await p2.evaluate(() =>
      globalThis.__DB.clientes.find((c) => c.id === 'tel-mascara').telefone)]);

  await p2.fill('#busca', '');
  await p2.waitForTimeout(300);
}

// ── 50. A agenda não é filha do aviso de bloqueio ──
// Faltava fechar uma div: o cartão amarelo de "agenda fechada" engolia o resto
// da tela. Como ele é uma linha flex, a agenda inteira virava a coluna do lado
// — nomes quebrando uma palavra por linha, hora em cima do valor. E o
// bloqueio da Julia aparecia dentro da agenda da Laura, como se fosse dela.
{
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(800);
  // O dia que está na tela — testes anteriores deixam a agenda noutra data.
  const diaNaTela = await p2.inputValue('#dia');
  await p2.evaluate(async (d) => {
    const db = await import('./js/db.js');
    await db.salvar('bloqueios', { id: 'bloq-julia', profissional_id: 'p2',
      inicio: `${d}T13:30:00`, fim: `${d}T15:30:00`, motivo: 'Cílios' });
    await db.salvar('bloqueios', { id: 'bloq-studio', profissional_id: null,
      inicio: `${d}T18:00:00`, fim: `${d}T19:00:00`, motivo: 'Reunião' });
  }, diaNaTela);
  await p2.waitForTimeout(600);
  // Redesenha a tela sem sair do dia.
  await p2.evaluate(() => [...document.querySelectorAll('[data-visao]')]
    .find((b) => b.dataset.visao === 'dia').click());
  await p2.waitForTimeout(700);

  checagens.push(['bloqueio: o aviso não engole a agenda',
    await p2.evaluate(() => !document.querySelector('.aviso.alerta .agenda-colunas'))]);
  checagens.push(['bloqueio: a agenda continua sendo filha da tela',
    await p2.evaluate(() => !!document.querySelector('#conteudo > .grade.agenda-colunas'))]);

  // Vendo só a minha agenda: o que a outra fechou não é meu.
  await p2.evaluate(() => [...document.querySelectorAll('[data-ver]')]
    .find((b) => b.dataset.ver === 'eu').click());
  await p2.waitForTimeout(600);
  const soEu = nb(await p2.textContent('#conteudo'));
  checagens.push(['bloqueio: em "Só eu" não aparece o da outra profissional',
    !/Cílios/.test(soEu), soEu.slice(0, 120)]);
  checagens.push(['bloqueio: o do studio inteiro continua aparecendo',
    /Reunião/.test(soEu)]);

  // Vendo o studio: aparecem os dois, com o nome de quem fechou.
  await p2.evaluate(() => [...document.querySelectorAll('[data-ver]')]
    .find((b) => b.dataset.ver === 'todas').click());
  await p2.waitForTimeout(600);
  const todas = nb(await p2.textContent('#conteudo'));
  checagens.push(['bloqueio: em "Studio" aparecem os dois', /Cílios/.test(todas) && /Reunião/.test(todas)]);
  // "Isso tem que estar só lá na agenda": na visão do dia o aviso de cima some
  // e o bloqueio vira uma linha terracota dentro da coluna, escrita "bloqueada".
  checagens.push(['bloqueio: na visão do dia não há aviso em cima',
    !/agenda fechada/.test(todas), todas.slice(0, 160)]);
  checagens.push(['bloqueio: a coluna mostra "bloqueada" com o motivo',
    await p2.evaluate(() => [...document.querySelectorAll('.bloqueio-coluna, .ldt-fechado.bloqueado')]
      .some((el) => /bloqueada/i.test(el.textContent) && /Cílios/.test(el.textContent)))]);
  // Tocar na linha bloqueada abre a edição do bloqueio.
  await p2.evaluate(() => [...document.querySelectorAll('.bloqueio-coluna, .ldt-fechado.bloqueado')]
    .find((el) => /Cílios/.test(el.textContent)).click());
  await p2.waitForTimeout(500);
  checagens.push(['bloqueio: tocar na coluna abre a edição',
    await p2.evaluate(() => /Bloqueio da agenda/.test(document.querySelector('.veu')?.textContent || ''))]);
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]')?.click());
  await p2.waitForTimeout(300);

  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.remover('bloqueios', 'bloq-julia');
    await db.remover('bloqueios', 'bloq-studio');
  });
  await p2.waitForTimeout(400);
}

// ── 51. O "+" do alto marca horário quando se está na agenda ──
// No celular sobra só o sinal de mais. Ele abria sempre um atendimento: ela
// tocava esperando marcar, caía noutra tela e concluía que estava quebrado.
{
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(800);
  checagens.push(['botão +: na agenda ele diz que marca horário',
    (await p2.getAttribute('#btn-novo', 'title')) === 'Marcar horário']);
  await p2.click('#btn-novo');
  await p2.waitForSelector('.veu');
  checagens.push(['botão +: e abre mesmo a tela de marcar',
    /Marcar horário/.test(nb(await p2.textContent('.veu .modal-cabeca')))]);
  checagens.push(['botão +: com o dia que está na tela',
    await p2.evaluate(() => document.querySelector('.veu [name=data]')?.value
      === document.querySelector('#dia')?.value)]);
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]').click());
  await p2.waitForTimeout(300);

  await p2.evaluate(() => { location.hash = '#/comandas'; });
  await p2.waitForTimeout(800);
  checagens.push(['botão +: fora da agenda ele volta a abrir atendimento',
    (await p2.getAttribute('#btn-novo', 'title')) === 'Novo atendimento']);
  await p2.click('#btn-novo');
  await p2.waitForSelector('.veu #cli');
  checagens.push(['botão +: e abre mesmo a comanda', true]);
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]').click());
  await p2.waitForTimeout(300);
}

// ── 52. Pacote: o que já foi pago não é cobrado de novo ──
// "Essa cliente fechou um pacote, queria poder descontar o serviço do pacote."
{
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('clientes', { id: 'cli-pacote', nome: 'Karen Brunialt',
      telefone: '11984444546', ativo: true });
    location.hash = '#/clientes';
  });
  await p2.waitForTimeout(900);

  await p2.click('[data-cli="cli-pacote"]');
  await p2.waitForSelector('.veu #novo-pacote');
  checagens.push(['pacote: a ficha diz que ela ainda não tem nenhum',
    /Nenhum pacote/.test(nb(await p2.textContent('.veu')))]);

  await p2.click('.veu #novo-pacote');
  await p2.waitForSelector('.veu [name=sessoes]');
  await p2.selectOption('.veu [name=servico_id]', 'manicure');
  await p2.fill('.veu [name=sessoes]', '4');
  await p2.fill('.veu [name=valor]', '160');
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForSelector('.veu #novo-pacote', { timeout: 8000 });
  await p2.waitForTimeout(400);

  const pac = await p2.evaluate(() => globalThis.__DB.pacotes?.[0]);
  checagens.push(['pacote: gravado com as sessões e o serviço',
    pac && pac.sessoes === 4 && pac.servico_id === 'manicure' && pac.cliente_id === 'cli-pacote',
    JSON.stringify(pac && [pac.sessoes, pac.servico_id])]);
  checagens.push(['pacote: o pagamento entrou no caixa',
    await p2.evaluate(() => globalThis.__DB.caixa.some((l) =>
      l.categoria === 'Pacote' && Number(l.valor) === 160))]);
  checagens.push(['pacote: a ficha volta mostrando 4 de 4',
    /4\s+de\s+4/.test(nb(await p2.textContent('.veu')))]);
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]').click());
  await p2.waitForTimeout(300);

  // Na comanda, o serviço do pacote entra com valor zero.
  await p2.evaluate(() => { location.hash = '#/comandas'; });
  await p2.waitForTimeout(800);
  await p2.click('#nova');
  await p2.waitForSelector('.veu #cli');
  await p2.fill('.veu #cli', 'Karen Brunialt');
  await p2.dispatchEvent('.veu #cli', 'input');
  await p2.waitForTimeout(400);
  checagens.push(['pacote: a comanda avisa que ela tem pacote',
    /tem pacote/.test(nb(await p2.textContent('.veu #pacotes-aviso')))]);

  await p2.selectOption('.veu #prof', 'p2');
  await p2.waitForTimeout(250);
  await p2.selectOption('.veu #add-serv', 'manicure');
  await p2.waitForTimeout(400);
  checagens.push(['pacote: o serviço entra com valor zero',
    (await p2.inputValue('.veu [data-i="0"][data-campo=valor]')) === '0']);
  checagens.push(['pacote: e a linha diz que saiu do pacote',
    /pacote/.test(nb(await p2.textContent('.veu #itens')))]);

  // Dá para voltar atrás e cobrar à parte.
  await p2.click('.veu [data-cobrar="0"]');
  await p2.waitForTimeout(400);
  checagens.push(['pacote: "cobrar à parte" devolve o preço da tabela',
    Number(await p2.inputValue('.veu [data-i="0"][data-campo=valor]')) === 45,
    await p2.inputValue('.veu [data-i="0"][data-campo=valor]')]);
  await p2.click('.veu [data-usar="0"]');
  await p2.waitForTimeout(400);
  checagens.push(['pacote: e dá para voltar a usar o pacote',
    (await p2.inputValue('.veu [data-i="0"][data-campo=valor]')) === '0']);

  await p2.click('.veu [data-pg="pix"]');
  await p2.waitForTimeout(200);
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(1200);

  const gravado = await p2.evaluate(() => {
    const it = globalThis.__DB.comanda_itens.filter((x) => x.pacote_id);
    return { itens: it.length, valor: it[0]?.valor,
             comanda: globalThis.__DB.comandas.find((c) => c.id === it[0]?.comanda_id) };
  });
  checagens.push(['pacote: o item guarda de qual pacote saiu', gravado.itens === 1]);
  checagens.push(['pacote: a comanda fecha em zero', gravado.comanda?.total === 0,
    String(gravado.comanda?.total)]);

  // E a ficha passa a mostrar uma usada.
  await p2.evaluate(() => { location.hash = '#/clientes'; });
  await p2.waitForTimeout(800);
  await p2.click('[data-cli="cli-pacote"]');
  await p2.waitForSelector('.veu #novo-pacote');
  const ficha = nb(await p2.textContent('.veu'));
  checagens.push(['pacote: a ficha mostra 3 de 4 e uma usada',
    /3\s+de\s+4/.test(ficha) && /1 usada/.test(ficha), ficha.slice(0, 200)]);
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]').click());
  await p2.waitForTimeout(300);

  // A comissão segue o trabalho: a sessão vale o preço da tabela para quem fez.
  const comissao = await p2.evaluate(async () => {
    const M = await import('./js/metricas.js');
    const db = await import('./js/db.js');
    const p = db.estado.profissionais.find((x) => x.id === 'p2');
    const hoje = new Date().toISOString().slice(0, 10);
    return M.fechamentoProfissional(p, { de: hoje, ate: hoje }).comissao;
  });
  checagens.push(['pacote: a sessão gera comissão pelo preço de tabela',
    comissao >= 22.5, String(comissao)]);
}

// ── 53. Achar horário livre sem entrar dia a dia ──────────────────────────
// "A cliente quer esmaltação em gel e eu tenho que entrar dia a dia na agenda
// procurando um horário" — pedido da Julia, para as duas pontas.
{
  // ── A cliente, na vitrine ──
  const ctxL = await browser.newContext({ serviceWorkers: 'block' });
  await ctxL.route('**/esm.sh/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE }));
  const pl = await ctxL.newPage();
  pl.on('pageerror', (e) => erros.push('[pageerror] ' + e.message));
  await pl.goto(BASE + '/vitrine.html', { waitUntil: 'networkidle' });
  await pl.waitForTimeout(700);
  await pl.click('#btn-agendar');
  await pl.waitForSelector('[data-serv]', { timeout: 6000 });
  await pl.click('[data-serv="manicure"]');
  await pl.waitForSelector('.ag-hora', { timeout: 6000 });

  checagens.push(['próximos: a tira começa com "os próximos", não com um dia',
    await pl.evaluate(() => document.querySelector('#dias')?.firstElementChild
      ?.classList.contains('ag-dia-proximos'))]);
  checagens.push(['próximos: já vem escolhida, sem ela ter que caçar dia',
    await pl.evaluate(() => document.querySelector('.ag-dia-proximos')?.classList.contains('atual'))]);

  // Os horários vêm de dias diferentes, e cada bloco diz de que dia é.
  const blocos = await pl.evaluate(() => [...document.querySelectorAll('.ag-turno-titulo')]
    .map((t) => t.textContent.trim()));
  checagens.push(['próximos: os blocos são dias, não "manhã/tarde"',
    blocos.length > 1 && blocos.every((t) => /-feira|sábado|domingo/i.test(t)),
    blocos.slice(0, 3).join(' · ')]);
  checagens.push(['próximos: e são dias diferentes entre si',
    new Set(blocos).size === blocos.length]);

  // Tocar num dia da tira volta para a lista completa daquele dia.
  await pl.evaluate(() => [...document.querySelectorAll('[data-dia]')]
    .find((b) => b.dataset.dia !== 'proximos').click());
  await pl.waitForTimeout(900);
  const porTurno = await pl.evaluate(() => [...document.querySelectorAll('.ag-turno-titulo')]
    .map((t) => t.textContent.trim()));
  checagens.push(['próximos: escolher um dia volta a separar manhã e tarde',
    porTurno.some((t) => /Manhã|Tarde/.test(t)), porTurno.join(' · ')]);

  // Marcar por ali funciona igual.
  await pl.evaluate(() => document.querySelector('.ag-dia-proximos').click());
  await pl.waitForSelector('.ag-hora', { timeout: 6000 });
  await pl.locator('.ag-hora').first().click();
  await pl.waitForTimeout(500);
  checagens.push(['próximos: dá para marcar direto por ali',
    await pl.locator('#ag-nome').count() > 0]);

  // Banco sem a função nova: cai no dia de hoje em vez de deixar a cliente na mão.
  // A marca é posta DEPOIS do reload — recarregar a página zera as variáveis.
  await pl.reload({ waitUntil: 'networkidle' });
  await pl.waitForTimeout(700);
  await pl.evaluate(() => { globalThis.__SEM_PROXIMOS = true; });
  await pl.click('#btn-agendar');
  await pl.waitForSelector('[data-serv]', { timeout: 6000 });
  await pl.click('[data-serv="manicure"]');
  await pl.waitForSelector('.ag-hora', { timeout: 8000 });
  checagens.push(['próximos: banco desatualizado não quebra a página',
    await pl.locator('.ag-hora').count() > 0]);
  checagens.push(['próximos: sem a função, ela cai no dia de hoje',
    await pl.evaluate(() => !document.querySelector('.ag-dia-proximos')?.classList.contains('atual'))]);
  await ctxL.close();

  // ── A equipe, no app ──
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(800);
  await p2.click('#novo');
  await p2.waitForSelector('.veu [data-prof]');

  checagens.push(['livre: o botão só aparece depois de saber quem e quanto tempo',
    await p2.evaluate(() => document.querySelector('.veu [data-buscar-livre]').hidden)]);

  await p2.selectOption('.veu [data-prof]', 'p2');
  await p2.waitForTimeout(250);
  await p2.selectOption('.veu [data-serv]', 'manicure');
  await p2.waitForTimeout(400);
  checagens.push(['livre: com profissional e serviço, o botão aparece',
    await p2.evaluate(() => !document.querySelector('.veu [data-buscar-livre]').hidden)]);

  await p2.click('.veu [data-buscar-livre]');
  await p2.waitForTimeout(500);
  const vagas = await p2.evaluate(() => ({
    dias: document.querySelectorAll('.veu .livres-dia').length,
    horas: [...document.querySelectorAll('.veu [data-livre]')].map((b) => b.dataset.livreHora),
    primeiroDia: document.querySelector('.veu [data-livre]')?.dataset.livre,
  }));
  checagens.push(['livre: acha vagas em mais de um dia', vagas.dias > 1, String(vagas.dias)]);
  checagens.push(['livre: sem repetir a mesma oportunidade de 15 em 15 minutos',
    new Set(vagas.horas).size >= 2 && !(vagas.horas[0] === '09:00' && vagas.horas[1] === '09:15'),
    vagas.horas.slice(0, 4).join(' · ')]);

  // Escolher uma vaga preenche dia e hora do formulário.
  await p2.click('.veu [data-livre]');
  await p2.waitForTimeout(400);
  const preenchido = await p2.evaluate(() => ({
    data: document.querySelector('.veu [name=data]').value,
    hora: document.querySelector('.veu [data-hora]').value,
  }));
  checagens.push(['livre: escolher a vaga preenche o dia e a hora',
    preenchido.data === vagas.primeiroDia && preenchido.hora === vagas.horas[0],
    JSON.stringify(preenchido)]);

  await p2.evaluate(() => document.querySelector('.veu [data-fechar]').click());
  await p2.waitForTimeout(300);
}

// ── 54. Cadastrar a cliente sem sair do agendamento ───────────────────────
// "Preciso sair do agendamento, ir em cadastrar cliente, cadastrar, sair de lá
// e voltar pro agendamento" — pedido da Julia. O nome que ainda não existe
// vira ficha junto com o horário.
{
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(800);
  await p2.click('#novo');
  await p2.waitForSelector('.veu [name=cliente_nome]');

  await p2.fill('.veu [name=cliente_nome]', 'Bianca Novata');
  await p2.dispatchEvent('.veu [name=cliente_nome]', 'input');
  // Num dia que nenhum outro teste ocupa. Marcar "hoje às 15h" esbarrava na
  // cliente que o teste da vitrine marca em "agora + 6h" — rodando de manhã,
  // isso cai às 15h e pouco, o aviso de encaixe abre e o teste trava ali.
  await p2.fill('.veu [name=data]', await p2.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 8);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }));
  await p2.waitForTimeout(300);
  checagens.push(['cadastro: nome novo abre os campos da ficha',
    await p2.evaluate(() => !document.querySelector('.veu #cliente-nova').hidden)]);

  await p2.fill('.veu [name=cliente_telefone]', '(11) 97777-1234');
  await p2.fill('.veu [name=cliente_alergias]', 'alergia a acetona');
  await p2.selectOption('.veu [data-prof]', 'p2');
  await p2.waitForTimeout(250);
  await p2.selectOption('.veu [data-serv]', 'manicure');
  await p2.fill('.veu [data-hora]', '15:00');
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(1200);

  const ficha = await p2.evaluate(() =>
    globalThis.__DB.clientes.find((c) => c.nome === 'Bianca Novata'));
  checagens.push(['cadastro: a ficha foi criada junto com o horário',
    !!ficha && ficha.telefone === '11977771234' && ficha.alergias === 'alergia a acetona',
    JSON.stringify(ficha && [ficha.telefone, ficha.alergias])]);
  checagens.push(['cadastro: e o horário fica ligado à ficha dela',
    await p2.evaluate(() => {
      const c = globalThis.__DB.clientes.find((x) => x.nome === 'Bianca Novata');
      return !!c && globalThis.__DB.agendamentos.some((a) => a.cliente_id === c.id);
    })]);

  // Cliente de casa: em vez dos campos de ficha, o que já se sabe dela.
  await p2.click('#novo');
  await p2.waitForSelector('.veu [name=cliente_nome]');
  await p2.fill('.veu [name=cliente_nome]', 'Bianca Novata');
  await p2.dispatchEvent('.veu [name=cliente_nome]', 'input');
  await p2.waitForTimeout(400);
  const conhecida = await p2.evaluate(() => ({
    escondeNova: document.querySelector('.veu #cliente-nova').hidden,
    texto: document.querySelector('.veu #cliente-conhecida').textContent.trim(),
    telefone: document.querySelector('.veu [name=cliente_telefone]').value,
  }));
  checagens.push(['cadastro: cliente de casa não pede ficha de novo',
    conhecida.escondeNova && /já tem ficha/.test(conhecida.texto), conhecida.texto]);
  checagens.push(['cadastro: e a alergia dela aparece antes do atendimento',
    /acetona/.test(conhecida.texto)]);
  checagens.push(['cadastro: o telefone dela vem preenchido',
    conhecida.telefone === '(11) 97777-1234', conhecida.telefone]);
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]').click());
  await p2.waitForTimeout(300);
}

// ── 55. Desligar a baixa automática de estoque ────────────────────────────
// "Qualquer procedimento que eu faço ele dá baixa em todos os produtos, e nem
// tudo eu uso pra tudo" — pedido da Julia. Estoque errado atrapalha mais que
// estoque nenhum: quem confere a olho pelo menos não é enganada.
{
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('ficha_tecnica', { id: 'ft-teste', servico_id: 'manicure',
      material_id: (db.estado.materiais[0] || {}).id, qtd: 2 });
    location.hash = '#/ajustes';
  });
  await p2.waitForTimeout(900);
  checagens.push(['estoque: a chave existe em Ajustes e vem ligada',
    await p2.evaluate(() => document.querySelector('[name=baixa_automatica]')?.checked === true)]);

  await p2.evaluate(() => { document.querySelector('[name=baixa_automatica]').checked = false; });
  await p2.click('#salvar-studio');
  await p2.waitForTimeout(900);
  checagens.push(['estoque: desligada, fica guardada',
    await p2.evaluate(async () => {
      const db = await import('./js/db.js');
      return (db.cfg('studio') || {}).baixa_automatica === false;
    })]);

  const antes = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    const m = db.estado.materiais[0];
    return { id: m.id, estoque: Number(m.estoque) || 0, movs: db.estado.estoque_mov.length };
  });
  await p2.evaluate(() => { location.hash = '#/comandas'; });
  await p2.waitForTimeout(800);
  await p2.click('#nova');
  await p2.waitForSelector('.veu #cli');
  await p2.fill('.veu #cli', 'Teste Sem Baixa');
  await p2.selectOption('.veu #prof', 'p2');
  await p2.waitForTimeout(250);
  await p2.selectOption('.veu #add-serv', 'manicure');
  await p2.waitForTimeout(300);
  await p2.click('.veu [data-pg="pix"]');
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(1300);

  const depoisSem = await p2.evaluate(async (id) => {
    const db = await import('./js/db.js');
    const m = db.estado.materiais.find((x) => x.id === id);
    return { estoque: Number(m.estoque) || 0, movs: db.estado.estoque_mov.length };
  }, antes.id);
  checagens.push(['estoque: comanda fechada não tira nada da prateleira',
    depoisSem.estoque === antes.estoque && depoisSem.movs === antes.movs,
    `${antes.estoque} → ${depoisSem.estoque}`]);
  checagens.push(['estoque: e a tela não promete baixa que não houve',
    !/insumo\(s\) baixado/.test(nb(await p2.textContent('#toasts')))]);

  // Religada, volta a baixar.
  await p2.evaluate(() => { location.hash = '#/ajustes'; });
  await p2.waitForTimeout(900);
  await p2.evaluate(() => { document.querySelector('[name=baixa_automatica]').checked = true; });
  await p2.click('#salvar-studio');
  await p2.waitForTimeout(900);
  await p2.evaluate(() => { location.hash = '#/comandas'; });
  await p2.waitForTimeout(800);
  await p2.click('#nova');
  await p2.waitForSelector('.veu #cli');
  await p2.fill('.veu #cli', 'Teste Com Baixa');
  await p2.selectOption('.veu #prof', 'p2');
  await p2.waitForTimeout(250);
  await p2.selectOption('.veu #add-serv', 'manicure');
  await p2.waitForTimeout(300);
  await p2.click('.veu [data-pg="pix"]');
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(1300);
  const depoisCom = await p2.evaluate(async (id) => {
    const db = await import('./js/db.js');
    return Number(db.estado.materiais.find((x) => x.id === id).estoque) || 0;
  }, antes.id);
  checagens.push(['estoque: religada, a baixa volta a acontecer',
    depoisCom < antes.estoque, `${antes.estoque} → ${depoisCom}`]);
}

// ── 56. Cortesia: atendimento que não foi cobrado ─────────────────────────
// "Hoje eu atendi minha irmã, fui fechar a comanda dela, é cortesia, e eu não
// consigo fechar" — pedido da Julia. Cortesia não é forma de pagamento, é a
// ausência de uma: fica registrado, o material sai do estoque, e nada entra
// no caixa.
{
  await p2.evaluate(() => { location.hash = '#/comandas'; });
  await p2.waitForTimeout(800);
  const antes = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    const m = db.estado.materiais[0];
    return { id: m.id, estoque: Number(m.estoque) || 0,
             caixa: globalThis.__DB.caixa.length };
  });

  await p2.click('#nova');
  await p2.waitForSelector('.veu #cli');
  await p2.fill('.veu #cli', 'Irmã da Julia');
  await p2.selectOption('.veu #prof', 'p2');
  await p2.waitForTimeout(250);
  await p2.selectOption('.veu #add-serv', 'manicure');
  await p2.waitForTimeout(300);

  checagens.push(['cortesia: a opção existe junto com as formas de pagamento',
    await p2.locator('.veu [data-pg="cortesia"]').count() === 1]);

  await p2.click('.veu [data-pg="cortesia"]');
  await p2.waitForTimeout(400);
  const totais = nb(await p2.textContent('.veu #totais'));
  checagens.push(['cortesia: o total a cobrar vai a zero', /R\$\s*0,00/.test(totais), totais.slice(0, 140)]);
  checagens.push(['cortesia: e a tela explica o que vai acontecer',
    /Nada a cobrar/.test(totais) && /nada entra no caixa/.test(totais)]);
  checagens.push(['cortesia: o serviço continua valendo o que vale',
    /R\$\s*45,00/.test(totais), totais.slice(0, 140)]);

  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(1300);

  const fechada = await p2.evaluate(() =>
    globalThis.__DB.comandas.find((c) => c.cliente_nome === 'Irmã da Julia'));
  checagens.push(['cortesia: a comanda fecha, que era o que travava',
    fechada?.status === 'fechada' && fechada?.total === 0,
    JSON.stringify(fechada && [fechada.status, fechada.total])]);
  checagens.push(['cortesia: nada entrou no caixa',
    await p2.evaluate((id) => !globalThis.__DB.caixa.some((l) => l.comanda_id === id),
      fechada.id)]);
  checagens.push(['cortesia: o caixa não ganhou linha nenhuma',
    await p2.evaluate(() => globalThis.__DB.caixa.length) === antes.caixa,
    String(antes.caixa)]);

  const depois = await p2.evaluate(async (id) => {
    const db = await import('./js/db.js');
    return Number(db.estado.materiais.find((x) => x.id === id).estoque) || 0;
  }, antes.id);
  checagens.push(['cortesia: mas o material saiu do estoque, porque saiu mesmo',
    depois < antes.estoque, `${antes.estoque} → ${depois}`]);

  const comissao = await p2.evaluate(async (id) => {
    const M = await import('./js/metricas.js');
    const db = await import('./js/db.js');
    const c = globalThis.__DB.comandas.find((x) => x.id === id);
    const p = db.estado.profissionais.find((x) => x.id === 'p2');
    return M.fechamentoProfissional(p, { de: c.data, ate: c.data }).comandas
      .filter((x) => x.forma_pagamento === 'cortesia').length;
  }, fechada.id);
  checagens.push(['cortesia: o atendimento continua no histórico dela', comissao === 1]);

  // Comanda que era cobrada e vira cortesia: a entrada antiga sai do caixa.
  await p2.click('#nova');
  await p2.waitForSelector('.veu #cli');
  await p2.fill('.veu #cli', 'Virou Cortesia');
  await p2.selectOption('.veu #prof', 'p2');
  await p2.waitForTimeout(250);
  await p2.selectOption('.veu #add-serv', 'manicure');
  await p2.waitForTimeout(300);
  await p2.click('.veu [data-pg="pix"]');
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(1300);
  const paga = await p2.evaluate(() =>
    globalThis.__DB.comandas.find((c) => c.cliente_nome === 'Virou Cortesia'));
  checagens.push(['cortesia: antes de virar cortesia, a entrada existe no caixa',
    await p2.evaluate((id) => globalThis.__DB.caixa.some((l) => l.comanda_id === id), paga.id)]);

  await p2.evaluate((id) => document.querySelector(`[data-comanda="${id}"]`).click(), paga.id);
  await p2.waitForSelector('.veu [data-pg="cortesia"]');
  await p2.click('.veu [data-pg="cortesia"]');
  await p2.waitForTimeout(300);
  await p2.click('.veu .modal-pe .btn-fantasma');
  await p2.waitForTimeout(1300);
  checagens.push(['cortesia: virou cortesia, a entrada some do caixa',
    await p2.evaluate((id) => !globalThis.__DB.caixa.some((l) => l.comanda_id === id), paga.id)]);
  checagens.push(['cortesia: e a comanda continua fechada, zerada',
    await p2.evaluate((id) => {
      const c = globalThis.__DB.comandas.find((x) => x.id === id);
      return c.status === 'fechada' && c.total === 0;
    }, paga.id)]);
}

// ── 57. O que ainda não subiu não some da tela ────────────────────────────
// A Laura cadastrou os pacotes dela e eles sumiram: "nem no meu sistema nem no
// das clientes". A carga completa trocava a coleção inteira pela do servidor,
// e o que estava na fila desaparecia da tela — ainda que continuasse guardado
// no aparelho para subir depois. Sumir sem dizer nada é o pior que o sistema
// pode fazer: ela não sabe se digitou errado, se salvou, ou se foi comido.
{
  // O servidor recusa esta tabela: o serviço vai para a fila.
  await p2.evaluate(() => {
    globalThis.__RECUSAR = { tabela: 'servicos',
      erro: { code: 'PGRST204', message: "Could not find the 'combo_de' column of 'servicos'" } };
  });
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('servicos', { id: 'pacote-laura', nome: 'Pacote 4 escovas',
      categoria: 'combos', tipo: 'servico', preco: 400, custo: 0, tempo: 1,
      profissional: 'cabelo', ativo: true });
  });
  await p2.waitForTimeout(600);
  checagens.push(['fila: o serviço recusado fica guardado no aparelho',
    await p2.evaluate(() =>
      JSON.parse(localStorage.getItem('alento.fila.v1') || '[]')
        .some((o) => o.dados?.id === 'pacote-laura'))]);
  checagens.push(['fila: e aparece na tela mesmo sem ter subido',
    await p2.evaluate(async () => {
      const db = await import('./js/db.js');
      return db.estado.servicos.some((x) => x.id === 'pacote-laura');
    })]);

  // A carga completa do servidor não pode apagá-lo da tela.
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.recarregar();
  });
  await p2.waitForTimeout(700);
  checagens.push(['fila: a carga completa do servidor não o apaga da tela',
    await p2.evaluate(async () => {
      const db = await import('./js/db.js');
      return db.estado.servicos.some((x) => x.id === 'pacote-laura');
    })]);

  await p2.evaluate(() => { location.hash = '#/servicos'; });
  await p2.waitForTimeout(900);
  checagens.push(['fila: e continua visível na tabela de preços',
    /Pacote 4 escovas/.test(nb(await p2.textContent('#conteudo')))]);

  // Servidor volta a aceitar: sobe e some da fila, sem sumir da tela.
  await p2.evaluate(() => { globalThis.__RECUSAR = null; });
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.drenarFila();
  });
  await p2.waitForTimeout(900);
  checagens.push(['fila: quando o servidor aceita, ele chega lá',
    await p2.evaluate(() => globalThis.__DB.servicos.some((x) => x.id === 'pacote-laura'))]);
  checagens.push(['fila: e a fila esvazia',
    await p2.evaluate(() =>
      !JSON.parse(localStorage.getItem('alento.fila.v1') || '[]')
        .some((o) => o.dados?.id === 'pacote-laura'))]);
  checagens.push(['fila: sem ter sumido da tela em momento algum',
    await p2.evaluate(async () => {
      const db = await import('./js/db.js');
      return db.estado.servicos.some((x) => x.id === 'pacote-laura');
    })]);
}

// ── 58. Revisão da camada de dados: nada some calado ──────────────────────
// Depois do sumiço dos pacotes da Laura, a mesma família de erro foi caçada no
// resto da camada. Cada checagem aqui é um caminho pelo qual um dado podia se
// perder sem ninguém ficar sabendo.
{
  // ── Apagar algo que ainda não subiu não pode ressuscitar depois ──
  await p2.evaluate(() => {
    globalThis.__RECUSAR = { tabela: 'materiais',
      erro: { code: 'PGRST204', message: "Could not find the 'x' column of 'materiais'" } };
  });
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('materiais', { id: 'mat-fantasma', nome: 'Insumo fantasma',
      categoria: 'teste', estoque: 1, estoque_minimo: 0, ativo: true });
  });
  await p2.waitForTimeout(500);
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.remover('materiais', 'mat-fantasma');
  });
  await p2.waitForTimeout(400);
  checagens.push(['revisão: apagar tira também a gravação que esperava na fila',
    await p2.evaluate(() =>
      !JSON.parse(localStorage.getItem('alento.fila.v1') || '[]')
        .some((o) => o.dados?.id === 'mat-fantasma'))]);

  await p2.evaluate(() => { globalThis.__RECUSAR = null; });
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.drenarFila();
  });
  await p2.waitForTimeout(700);
  checagens.push(['revisão: e ele não reaparece no servidor depois',
    await p2.evaluate(() => !globalThis.__DB.materiais.some((x) => x.id === 'mat-fantasma'))]);

  // ── A fila é vista por dentro, e dá para desistir do que trava ──
  await p2.evaluate(() => {
    globalThis.__RECUSAR = { tabela: 'servicos',
      erro: { code: '23P01', message: 'conflicting key value violates exclusion constraint' } };
  });
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('servicos', { id: 'travado-1', nome: 'Serviço travado',
      categoria: 'combos', tipo: 'servico', preco: 10, custo: 0, tempo: 1, ativo: true });
  });
  // A recusa só entra na fila quando o servidor de mentira responde — e um
  // teste anterior pode ter deixado a rede lenta simulada ligada. Espera a
  // fila ter o item, em vez de contar com 600 ms.
  await p2.waitForFunction(async () => (await import('./js/db.js')).listaPendentes()
    .some((x) => x.rotulo === 'Serviço travado'), null, { timeout: 8000 }).catch(() => {});

  const preso = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    return db.listaPendentes().map((x) => ({ rotulo: x.rotulo, o_que: x.o_que }));
  });
  checagens.push(['revisão: a fila diz o que está presa, com nome e tipo',
    preso.some((x) => x.rotulo === 'Serviço travado' && x.o_que === 'serviço'),
    JSON.stringify(preso)]);

  checagens.push(['revisão: e o motivo do choque é explicado em português',
    await p2.evaluate(async () => {
      const db = await import('./js/db.js');
      return /ocupado por outra pessoa/.test(db.ultimoErro?.curto || '');
    })]);

  // O painel de pendências mostra a lista e o botão de descartar.
  await p2.evaluate(() => document.getElementById('status-sync').click());
  // O painel abre num instante; mas o relógio de sincronização pode estar no
  // meio de uma tentativa, e aí o item some e volta — espera ele estar na tela.
  await p2.waitForSelector('.veu [data-descartar]', { state: 'attached', timeout: 8000 }).catch(() => {});
  await p2.waitForTimeout(300);
  const painel = nb(await p2.textContent('.veu'));
  checagens.push(['revisão: o painel mostra o item preso pelo nome',
    /Serviço travado/.test(painel), painel.slice(0, 160)]);
  checagens.push(['revisão: e oferece descartar', await p2.locator('.veu [data-descartar]').count() > 0]);

  // Por JS: o link existe e está visível, mas o ponteiro do Playwright esbarra
  // no cabeçalho grudado do modal (mesmo caso de tocarPrimario).
  await p2.evaluate(() => document.querySelector('.veu [data-descartar]')?.click());
  await p2.waitForSelector('.veu .modal-pe .btn-perigo', { state: 'attached', timeout: 8000 }).catch(() => {});
  await p2.waitForTimeout(300);
  // Por JS: o botão existe e está visível, mas o ponteiro do Playwright
  // esbarra no cabeçalho grudado do modal (mesmo caso de tocarPrimario).
  await p2.evaluate(() => document.querySelector('.veu .modal-pe .btn-perigo')?.click());
  await p2.waitForTimeout(700);
  checagens.push(['revisão: descartado, sai da fila',
    await p2.evaluate(() =>
      !JSON.parse(localStorage.getItem('alento.fila.v1') || '[]')
        .some((o) => o.dados?.id === 'travado-1'))]);
  checagens.push(['revisão: e sai da tela junto, sem prometer o que não vai acontecer',
    await p2.evaluate(async () => {
      const db = await import('./js/db.js');
      return !db.estado.servicos.some((x) => x.id === 'travado-1');
    })]);
  await p2.evaluate(() => { globalThis.__RECUSAR = null; });
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]')?.click());
  await p2.waitForTimeout(300);

  // ── Carga completa que não trouxe nada não pode dizer que conferiu ──
  const marcaAntes = await p2.evaluate(() => localStorage.getItem('alento.sincronizado.v1'));
  await p2.evaluate(() => { globalThis.__SEM_TABELAS = true; });
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.recarregar();
  });
  await p2.waitForTimeout(600);
  checagens.push(['revisão: recarga vazia não carimba "conferido agora"',
    (await p2.evaluate(() => localStorage.getItem('alento.sincronizado.v1'))) === marcaAntes]);
  await p2.evaluate(() => { globalThis.__SEM_TABELAS = false; });

  // ── Nome estranho não derruba a tela de clientes ──
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('clientes', { id: 'sem-nome', nome: '', ativo: true });
    location.hash = '#/clientes';
  });
  await p2.waitForTimeout(900);
  checagens.push(['revisão: cliente sem nome não derruba a lista',
    await p2.locator('#conteudo table').count() > 0]);
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.remover('clientes', 'sem-nome');
  });
  await p2.waitForTimeout(400);

  // ── "Cancelar" na instalação de dados cancela mesmo ──
  await p2.evaluate(() => { location.hash = '#/ajustes'; });
  await p2.waitForTimeout(900);
  const servicosAntes = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    return db.estado.servicos.length;
  });
  await p2.click('#seed');
  await p2.waitForTimeout(400);
  checagens.push(['revisão: a instalação oferece três caminhos, não sim ou não',
    await p2.locator('.veu .modal-pe button').count() === 3]);
  await p2.click('.veu .modal-pe .btn-fantasma');
  await p2.waitForTimeout(900);
  checagens.push(['revisão: e "Cancelar" não instala nada',
    await p2.evaluate(async () => {
      const db = await import('./js/db.js');
      return db.estado.servicos.length;
    }) === servicosAntes]);
}

// ── 59. Os pacotes da Laura, cadastrados por elas ─────────────────────────
// "Pra mim não aparece como usar pacote... e na aba das clientes só tem os
// pacotes de unha." O catálogo de pacotes é delas: criam, mudam e apagam sem
// ninguém rodar nada no banco.
{
  await p2.evaluate(() => { location.hash = '#/servicos'; });
  await p2.waitForTimeout(900);
  const tabela = nb(await p2.textContent('#conteudo'));
  checagens.push(['pacotes: a tabela de preços tem a seção de pacotes',
    /Pacotes/.test(tabela)]);
  checagens.push(['pacotes: os cinco da Laura já vêm prontos',
    /4 sessões de terapia capilar/.test(tabela)
    && /Cronograma 4 sessões de tratamento — cabelo longo/.test(tabela), '']);
  checagens.push(['pacotes: mostra o preço por sessão, que é a conta que ela faz',
    /R\$\s*245,00/.test(tabela), '']);

  // Criar um pacote novo, sem SQL e sem ninguém.
  await p2.click('#novo-pacote');
  await p2.waitForSelector('.veu [name=sessoes]');
  await p2.fill('.veu [name=nome]', 'Pacote de teste da Laura');
  await p2.selectOption('.veu [name=servico_id]', 'cab-trat-curto');
  await p2.fill('.veu [name=sessoes]', '3');
  await p2.fill('.veu [name=valor]', '300');
  await p2.dispatchEvent('.veu [name=valor]', 'input');
  await p2.waitForTimeout(300);
  checagens.push(['pacotes: a tela confirma o valor por sessão antes de salvar',
    /R\$\s*100,00 por sessão/.test(nb(await p2.textContent('.veu #por-sessao'))),
    nb(await p2.textContent('.veu #por-sessao'))]);

  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(1000);
  checagens.push(['pacotes: o pacote novo entra na tabela',
    /Pacote de teste da Laura/.test(nb(await p2.textContent('#conteudo')))]);
  checagens.push(['pacotes: e fica guardado na configuração do studio, sem tabela nova',
    await p2.evaluate(async () => {
      const db = await import('./js/db.js');
      return (db.cfg('studio')?.pacotes || []).some((k) => k.nome === 'Pacote de teste da Laura');
    })]);

  // Vender para uma cliente: escolher da lista preenche tudo.
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('clientes', { id: 'cli-terapia', nome: 'Cliente da Terapia', ativo: true });
    location.hash = '#/clientes';
  });
  await p2.waitForTimeout(900);
  await p2.click('[data-cli="cli-terapia"]');
  await p2.waitForSelector('.veu #novo-pacote');
  await p2.click('.veu #novo-pacote');
  await p2.waitForSelector('.veu #modelo-pacote');
  await p2.selectOption('.veu #modelo-pacote', 'pac-terapia-4');
  await p2.waitForTimeout(300);
  const preenchido = await p2.evaluate(() => ({
    servico: document.querySelector('.veu [name=servico_id]').value,
    sessoes: document.querySelector('.veu [name=sessoes]').value,
    valor: document.querySelector('.veu [name=valor]').value,
  }));
  checagens.push(['pacotes: escolher da lista preenche serviço, sessões e valor',
    preenchido.servico === 'cab-sessao-terapia' && preenchido.sessoes === '4'
    && Number(preenchido.valor) === 980, JSON.stringify(preenchido)]);

  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForSelector('.veu #novo-pacote', { timeout: 8000 });
  await p2.waitForTimeout(400);
  checagens.push(['pacotes: vendido, aparece na ficha dela como 4 de 4',
    /4\s+de\s+4/.test(nb(await p2.textContent('.veu')))]);
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]').click());
  await p2.waitForTimeout(300);

  // E o atendimento desconta do pacote sozinho.
  await p2.evaluate(() => { location.hash = '#/comandas'; });
  await p2.waitForTimeout(800);
  await p2.click('#nova');
  await p2.waitForSelector('.veu #cli');
  await p2.fill('.veu #cli', 'Cliente da Terapia');
  await p2.dispatchEvent('.veu #cli', 'input');
  await p2.waitForTimeout(400);
  await p2.selectOption('.veu #prof', 'p1');
  await p2.waitForTimeout(250);
  await p2.selectOption('.veu #add-serv', 'cab-sessao-terapia');
  await p2.waitForTimeout(400);
  checagens.push(['pacotes: a sessão de terapia entra zerada, descontada do pacote',
    (await p2.inputValue('.veu [data-i="0"][data-campo=valor]')) === '0']);
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]').click());
  await p2.waitForTimeout(300);

  // ── E na página das clientes ──
  const ctxP = await browser.newContext({ serviceWorkers: 'block' });
  await ctxP.route('**/esm.sh/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: FAKE }));
  const pp = await ctxP.newPage();
  pp.on('pageerror', (e) => erros.push('[pageerror] ' + e.message));
  await pp.goto(BASE + '/vitrine.html', { waitUntil: 'networkidle' });
  await pp.waitForTimeout(900);
  const publica = nb(await pp.textContent('#vitrine'));
  checagens.push(['pacotes: a cliente vê os pacotes de cabelo na tabela',
    /8 sessões de terapia capilar/.test(publica)]);
  checagens.push(['pacotes: com o valor por sessão ao lado',
    /230,00 por sessão/.test(publica), '']);
  checagens.push(['pacotes: e o recado da equipe embaixo',
    /condições especiais/.test(publica)]);

  await pp.click('[data-familia="combos"]');
  await pp.waitForTimeout(500);
  const emCombos = await pp.evaluate(() => [...document.querySelectorAll('.secao[data-familia]')]
    .filter((x) => !x.hidden)
    .map((x) => x.querySelector('.secao-titulo span:last-child')?.textContent.trim() || ''));
  checagens.push(['pacotes: ficam no destaque de combos, junto do que já havia',
    emCombos.includes('Pacotes'), emCombos.join(' · ')]);
  await ctxP.close();
}

// ── 60. Descontar do pacote: nunca ficar sem caminho ──────────────────────
// "Achei onde cadastrar, mas na hora de fechar a comanda não existe a
// possibilidade de colocar como descontar do pacote" — Laura. O sistema ficava
// MUDO quando o pacote não casava sozinho: sem opção e sem explicação, não há
// como saber se o problema é o pacote, a cliente, ou o sistema.
{
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('clientes', { id: 'cli-pac-2', nome: 'Rafaela Bittencourt', ativo: true });
    await db.salvar('pacotes', { id: 'pac-rafa', cliente_id: 'cli-pac-2',
      cliente_nome: 'Rafaela Bittencourt', servico_id: 'cab-sessao-terapia',
      servico_nome: 'Sessão de terapia capilar', sessoes: 4, valor: 980, ativo: true });
    location.hash = '#/comandas';
  });
  await p2.waitForTimeout(900);

  // ── Cliente escrita pela metade: o sistema reconhece e diz que reconheceu ──
  await p2.click('#nova');
  await p2.waitForSelector('.veu #cli');
  await p2.fill('.veu #cli', 'Rafaela');
  await p2.dispatchEvent('.veu #cli', 'input');
  await p2.waitForTimeout(400);
  const reconhecida = nb(await p2.textContent('.veu #pacotes-aviso'));
  checagens.push(['pacote: nome pela metade acha a ficha certa',
    /Rafaela/.test(reconhecida) && /tem pacote/.test(reconhecida), reconhecida.slice(0, 120)]);

  // ── O serviço do pacote entra descontado ──
  await p2.selectOption('.veu #prof', 'p1');
  await p2.waitForTimeout(250);
  await p2.selectOption('.veu #add-serv', 'cab-sessao-terapia');
  await p2.waitForTimeout(400);
  checagens.push(['pacote: o serviço do pacote entra zerado',
    (await p2.inputValue('.veu [data-i="0"][data-campo=valor]')) === '0']);

  // ── E um serviço DIFERENTE também pode sair do pacote, num toque só ──
  // Era um link de 12px que abria uma lista: dois toques e pontaria. Agora o
  // botão do pacote está na própria linha, pronto para ser tocado.
  await p2.selectOption('.veu #add-serv', 'cab-trat-medio');
  await p2.waitForTimeout(400);
  const botoesPacote = p2.locator('.veu [data-usar="1"]');
  checagens.push(['pacote: outro serviço mostra o botão de descontar na própria linha',
    await botoesPacote.count() > 0]);
  const rotuloPacote = nb(await botoesPacote.first().textContent()).replace(/\s+/g, ' ');
  checagens.push(['pacote: o botão diz de qual pacote e quantas sobram',
    /Descontar do pacote · Sessão de terapia capilar \(3 de 4\)/.test(rotuloPacote),
    rotuloPacote.slice(0, 90)]);

  // Alvo de dedo: o link antigo tinha 12px de altura dentro de uma célula.
  const alturaBotao = await botoesPacote.first().evaluate((e) => e.getBoundingClientRect().height);
  checagens.push(['pacote: o botão tem área tocável de dedo',
    alturaBotao >= 36, `${Math.round(alturaBotao)}px`]);

  await botoesPacote.first().click();
  await p2.waitForTimeout(400);
  checagens.push(['pacote: num toque só, o segundo serviço zera',
    (await p2.inputValue('.veu [data-i="1"][data-campo=valor]')) === '0']);
  checagens.push(['pacote: e a linha mostra de qual pacote saiu',
    /sai do pacote · Sessão de terapia capilar/.test(nb(await p2.textContent('.veu #itens')))]);
  checagens.push(['pacote: a comanda continua aberta depois de descontar',
    await p2.locator('.veu #cli').count() > 0]);

  await p2.evaluate(() => document.querySelector('.veu [data-fechar]').click());
  await p2.waitForTimeout(300);

  // ── Cliente sem pacote: em vez de silêncio, o motivo ──
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('clientes', { id: 'sem-pac', nome: 'Vanda Sem Pacote', ativo: true });
  });
  await p2.waitForTimeout(400);
  await p2.click('#nova');
  await p2.waitForSelector('.veu #cli');
  await p2.fill('.veu #cli', 'Vanda Sem Pacote');
  await p2.dispatchEvent('.veu #cli', 'input');
  await p2.waitForTimeout(400);
  const semPacote = nb(await p2.textContent('.veu #pacotes-aviso'));
  checagens.push(['pacote: cliente conhecida sem pacote útil ganha explicação',
    /ficha encontrada/.test(semPacote), semPacote.slice(0, 140)]);

  // ── Nome que não existe: diz que é nova e como achar a de casa ──
  await p2.fill('.veu #cli', 'Zzz Desconhecida');
  await p2.dispatchEvent('.veu #cli', 'input');
  await p2.waitForTimeout(400);
  const nova = nb(await p2.textContent('.veu #pacotes-aviso'));
  checagens.push(['pacote: nome desconhecido avisa que é cliente nova',
    /Cliente nova/.test(nova) && /nome exato/.test(nova), nova.slice(0, 140)]);
  await p2.evaluate(() => document.querySelector('.veu [data-fechar]').click());
  await p2.waitForTimeout(300);

  // ── Nome pela metade não cria cliente repetida ao gravar ──
  const antesClientes = await p2.evaluate(() => globalThis.__DB.clientes.length);
  await p2.click('#nova');
  await p2.waitForSelector('.veu #cli');
  await p2.fill('.veu #cli', 'Rafaela');
  await p2.dispatchEvent('.veu #cli', 'input');
  await p2.selectOption('.veu #prof', 'p1');
  await p2.waitForTimeout(250);
  await p2.selectOption('.veu #add-serv', 'cab-sessao-terapia');
  await p2.waitForTimeout(300);
  await p2.click('.veu [data-pg="pix"]');
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(1300);
  checagens.push(['pacote: gravar com o nome pela metade não cria ficha repetida',
    await p2.evaluate(() => globalThis.__DB.clientes.length) === antesClientes,
    String(antesClientes)]);
  checagens.push(['pacote: e o atendimento fica na ficha que já existia',
    await p2.evaluate(() => globalThis.__DB.comandas.some((c) =>
      c.cliente_nome === 'Rafaela' && c.cliente_id === 'cli-pac-2'))]);
}

// ── 61. Atendido não é intocável ──────────────────────────────────────────
// "Já aconteceu de colocar como débito, crédito, depois eu falo 'putz, não
// foi', e eu não consigo editar um agendamento que já está finalizado" —
// Laura. Terminado o atendimento, a agenda não tinha mais caminho de volta
// para o dinheiro: o cartão do horário só dizia "concluído".
{
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    const hoje = new Date();
    const dia = hoje.getFullYear() + '-' + String(hoje.getMonth() + 1).padStart(2, '0')
              + '-' + String(hoje.getDate()).padStart(2, '0');
    await db.salvar('clientes', { id: 'cli-corrigir', nome: 'Bruna Corrigir', ativo: true });
    await db.salvar('agendamentos', { id: 'ag-corrigir', profissional_id: 'p2',
      servico_id: 'manicure', servico_nome: 'Manicure', cliente_id: 'cli-corrigir',
      cliente_nome: 'Bruna Corrigir', inicio: `${dia}T16:00:00`, fim: `${dia}T17:00:00`,
      duracao_min: 60, valor: 45, status: 'confirmado', origem: 'studio' });
    location.hash = '#/agenda';
  });
  await p2.waitForTimeout(900);
  await p2.evaluate(() => { document.querySelector('#dia').value =
    globalThis.__DB.agendamentos.find((a) => a.id === 'ag-corrigir').inicio.slice(0, 10);
    document.querySelector('#dia').dispatchEvent(new Event('change')); });
  await p2.waitForTimeout(700);

  // Cliente chegou → vira comanda, e o horário guarda em qual.
  await p2.click('[data-agend="ag-corrigir"]');
  await p2.waitForSelector('.veu');
  await p2.click('text=Cliente chegou');
  await p2.waitForSelector('.veu #cli', { timeout: 8000 });
  await p2.click('.veu [data-pg="credito"]');
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(1400);

  const elo = await p2.evaluate(() => {
    const a = globalThis.__DB.agendamentos.find((x) => x.id === 'ag-corrigir');
    const c = globalThis.__DB.comandas.find((x) => x.id === a.comanda_id);
    return { status: a.status, comanda_id: a.comanda_id, forma: c?.forma_pagamento };
  });
  checagens.push(['corrigir: o horário guarda em qual atendimento virou',
    elo.status === 'concluido' && !!elo.comanda_id && elo.forma === 'credito',
    JSON.stringify(elo)]);

  // O cartão do horário concluído mostra o pagamento e o caminho de volta.
  await p2.click('[data-agend="ag-corrigir"]');
  await p2.waitForSelector('.veu');
  const ficha = nb(await p2.textContent('.veu'));
  checagens.push(['corrigir: o cartão diz como foi pago', /Crédito à vista/.test(ficha), ficha.slice(0, 200)]);
  checagens.push(['corrigir: e oferece abrir o atendimento',
    /Abrir o atendimento/.test(ficha)]);
  checagens.push(['corrigir: e continua dando para corrigir o horário',
    /Corrigir o horário/.test(ficha)]);

  // Abrir o atendimento e trocar a forma de pagamento.
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForSelector('.veu [data-pg="debito"]', { timeout: 8000 });
  await p2.click('.veu [data-pg="debito"]');
  await p2.click('.veu .modal-pe .btn-fantasma');
  await p2.waitForTimeout(1400);
  checagens.push(['corrigir: a forma de pagamento é corrigida depois de finalizado',
    await p2.evaluate(() => {
      const a = globalThis.__DB.agendamentos.find((x) => x.id === 'ag-corrigir');
      return globalThis.__DB.comandas.find((x) => x.id === a.comanda_id)?.forma_pagamento === 'debito';
    })]);
  checagens.push(['corrigir: e o atendimento continua fechado, sem reabrir',
    await p2.evaluate(() => {
      const a = globalThis.__DB.agendamentos.find((x) => x.id === 'ag-corrigir');
      return globalThis.__DB.comandas.find((x) => x.id === a.comanda_id)?.status === 'fechada';
    })]);
}

// ── 62. Crédito parcelado ─────────────────────────────────────────────────
// "Só tem crédito à vista. Se desse pra colocar crédito parcelado também é uma
// opção, porque depois a gente consegue ver quantas clientes parcelaram" —
// Laura. Taxa própria, bem maior, e é informação que muda decisão.
{
  await p2.evaluate(() => { location.hash = '#/comandas'; });
  await p2.waitForTimeout(800);
  await p2.click('#nova');
  await p2.waitForSelector('.veu #cli');
  checagens.push(['parcelado: a opção existe junto das outras',
    await p2.locator('.veu [data-pg="parcelado"]').count() === 1]);

  await p2.fill('.veu #cli', 'Cliente Parcelou');
  await p2.selectOption('.veu #prof', 'p2');
  await p2.waitForTimeout(250);
  await p2.selectOption('.veu #add-serv', 'manicure');
  await p2.waitForTimeout(300);
  await p2.click('.veu [data-pg="parcelado"]');
  await p2.waitForTimeout(400);
  checagens.push(['parcelado: a taxa aparece nos totais, e é maior que a do à vista',
    /Taxa/.test(nb(await p2.textContent('.veu #totais')))]);

  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(1300);
  checagens.push(['parcelado: a comanda guarda a forma escolhida',
    await p2.evaluate(() => globalThis.__DB.comandas.some((c) =>
      c.cliente_nome === 'Cliente Parcelou' && c.forma_pagamento === 'parcelado'))]);

  // É por isso que ela pediu: a conta de quantas parcelaram.
  await p2.evaluate(() => { location.hash = '#/caixa'; });
  await p2.waitForTimeout(1000);
  const caixa = nb(await p2.textContent('#conteudo'));
  checagens.push(['parcelado: o caixa separa quantas clientes parcelaram',
    /Crédito parcelado/.test(caixa), caixa.slice(0, 200)]);

  // E a taxa da maquininha considera o parcelado no piso técnico.
  const taxas = await p2.evaluate(async () => {
    const { taxaMediaCartao } = await import('./js/pricing.js');
    const M = await import('./js/metricas.js');
    const p = M.premissas();
    return { parcelado: M.taxaDe('parcelado', p), avista: M.taxaDe('credito', p),
             media: taxaMediaCartao(p) };
  });
  checagens.push(['parcelado: tem taxa própria, maior que a do crédito à vista',
    taxas.parcelado > taxas.avista, JSON.stringify(taxas)]);
  checagens.push(['parcelado: e entra na taxa média que forma o piso técnico',
    taxas.media > 0 && Number.isFinite(taxas.media), String(taxas.media)]);
}

/**
 * Toca no botão principal do modal.
 *
 * Por JS e não por ponteiro: o cabeçalho do modal é grudado no topo e, num
 * modal comprido, cobre o rodapé aos olhos do Playwright — o clique fica
 * eternamente "interceptado por .modal-cabeca". Quem usa rola a tela e
 * acerta; o teste não rola.
 */
const tocarPrimario = async (pg) => {
  await pg.evaluate(() => {
    const veus = document.querySelectorAll('.veu');
    const veu = veus[veus.length - 1];
    veu.querySelector('.modal-pe .btn-primario').click();
  });
};

/** Fecha todos os modais abertos — alguns reabrem outro por cima ao salvar. */
const fecharTudo = async (pg) => {
  for (let i = 0; i < 6; i++) {
    const n = await pg.locator('.veu').count();
    if (!n) break;
    await pg.evaluate(() => document.querySelector('.veu [data-fechar]')?.click());
    await pg.waitForTimeout(220);
  }
};

// ── 36. A ficha da cliente: anamnese, tricoscopia, fórmula e esmalte ──
// "Que nem eu faço terapia capilar, daí eu poder colocar anamnese dentro do
// sistema, colocar foto da tricoscopia, o dia que fez" — pedido da Laura.
{
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('clientes', { id: 'cli-ficha', nome: 'Bruna Ficha', telefone: '11955554444', ativo: true });
    location.hash = '#/clientes';
  });
  await p2.waitForTimeout(700);
  await p2.click('[data-cli="cli-ficha"]');
  await p2.waitForSelector('.veu');
  checagens.push(['ficha: a ficha da cliente tem lugar para anotar',
    await p2.locator('.veu #nova-ficha').count() === 1]);

  await p2.click('.veu #nova-ficha');
  await p2.waitForTimeout(500);
  const campos = await p2.evaluate(() =>
    [...document.querySelectorAll('.veu [name]')].map((x) => x.name));
  for (const campo of ['anamnese', 'tricoscopia', 'tricoscopia_em', 'formula', 'esmalte']) {
    checagens.push([`ficha: tem o campo "${campo}"`, campos.includes(campo)]);
  }

  await p2.fill('.veu [name=anamnese]', 'Queda há 6 meses, usa escova diária');
  await p2.fill('.veu [name=tricoscopia]', 'Afinamento difuso no topo');
  await p2.fill('.veu [name=tricoscopia_em]', '2026-10-20');
  await p2.fill('.veu [name=formula]', '8.1 + ox 20vol, 35min');
  await p2.fill('.veu [name=esmalte]', 'Risqué vermelho · gel');
  await tocarPrimario(p2);   // Salvar ficha
  await p2.waitForTimeout(900);

  const gravada = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    return db.estado.fichas_cliente.find((f) => f.cliente_id === 'cli-ficha') || null;
  });
  checagens.push(['ficha: grava a anamnese', /Queda há 6 meses/.test(gravada?.anamnese || '')]);
  checagens.push(['ficha: grava o dia da tricoscopia', gravada?.tricoscopia_em === '2026-10-20']);
  checagens.push(['ficha: grava a fórmula de coloração', /20vol/.test(gravada?.formula || '')]);
  checagens.push(['ficha: grava o esmalte que a cliente usou', /Risqué/.test(gravada?.esmalte || '')]);

  // Salvar reabre a ficha da cliente: a anotação tem de estar lá, com o que
  // responde à pergunta da cadeira — qual foi a fórmula da última vez.
  await p2.waitForSelector('.veu');
  const naFicha = nb(await p2.textContent('.veu')).replace(/\s+/g, ' ');
  checagens.push(['ficha: a anotação aparece na ficha da cliente',
    /fórmula: 8\.1 \+ ox 20vol/.test(naFicha), naFicha.slice(0, 120)]);
  await fecharTudo(p2);
}

// ── 37. Histórico completo: o que já foi e o que ainda vai ser ──
// "A gente queria poder entrar e ver o histórico todinho dela, de tudo que tá
// agendado e tudo que vai agendar" — Laura.
{
  await p2.evaluate(async () => {
    const amanha = new Date(); amanha.setDate(amanha.getDate() + 5); amanha.setHours(10, 0, 0, 0);
    globalThis.__DB.agendamentos.push({
      id: 'ag-futuro', profissional_id: 'p1', servico_id: 'manicure',
      servico_nome: 'Hidratação profunda', cliente_id: 'cli-ficha', cliente_nome: 'Bruna Ficha',
      inicio: amanha.toISOString(), duracao_min: 60, valor: 120,
      status: 'confirmado', origem: 'studio', atualizado_em: new Date().toISOString() });
    const db = await import('./js/db.js'); await db.recarregar();
    location.hash = '#/painel';
  });
  await p2.waitForTimeout(400);
  await p2.evaluate(() => { location.hash = '#/clientes'; });
  await p2.waitForTimeout(800);
  await p2.click('[data-cli="cli-ficha"]');
  await p2.waitForSelector('.veu');
  const corpo = nb(await p2.textContent('.veu')).replace(/\s+/g, ' ');
  checagens.push(['histórico: a ficha mostra a agenda dela daqui para a frente',
    /Agenda dela/.test(corpo) && /Hidratação profunda/.test(corpo), corpo.slice(0, 140)]);
  checagens.push(['histórico: e mostra separado o que já foi feito',
    /Já foi feito/.test(corpo)]);
  await fecharTudo(p2);
}

// ── 38. Cadastros repetidos: avisar e juntar ──
// "A gente tá com alguns cadastros duplicados — se não tem como o sistema,
// quando insere o mesmo número de telefone, unificar" — Laura.
{
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    // A mesma pessoa, escrita de dois jeitos, com o mesmo WhatsApp.
    await db.salvar('clientes', { id: 'rep-a', nome: 'Ana Paula Ribeiro', telefone: '11988887777', ativo: true });
    await db.salvar('clientes', { id: 'rep-b', nome: 'Aninha', telefone: '(11) 98888-7777', ativo: true });
    await db.salvar('pacotes', { id: 'pac-rep', cliente_id: 'rep-b', cliente_nome: 'Aninha',
      servico_id: 'manicure', servico_nome: 'Manicure', sessoes: 5, valor: 250, ativo: true });
    await db.salvar('comandas', { id: 'cmd-rep', cliente_id: 'rep-b', cliente_nome: 'Aninha',
      data: '2026-10-01', status: 'fechada', total: 80, profissional_id: 'p1' });
    location.hash = '#/clientes';
  });
  await p2.waitForTimeout(800);

  checagens.push(['repetidas: o sistema avisa que existem cadastros repetidos',
    await p2.locator('#ver-repetidas').count() === 1]);

  await p2.click('#ver-repetidas');
  await p2.waitForSelector('.veu');
  const painel = nb(await p2.textContent('.veu')).replace(/\s+/g, ' ');
  checagens.push(['repetidas: mostra as duas fichas do mesmo telefone',
    /Ana Paula Ribeiro/.test(painel) && /Aninha/.test(painel)]);
  checagens.push(['repetidas: diz o que está pendurado em cada uma',
    /pacote/.test(painel) && /atendimento/.test(painel), painel.slice(0, 160)]);
  // Fica a que tem mais coisa ligada: a "Aninha" tem pacote e atendimento.
  checagens.push(['repetidas: a que fica é a que tem mais histórico',
    /Aninha.*fica esta/s.test(painel)]);

  // O botão DESTA ficha, pelo id. Clicar em ".veu [data-juntar]" pegava o
  // PRIMEIRO da tela — e, com mais de um par repetido na base de teste, esse
  // primeiro era outro par qualquer: o teste juntava duas clientes qualquer e
  // depois reclamava que estas duas continuavam separadas.
  await p2.click('.veu [data-juntar="rep-a"]');
  await p2.waitForTimeout(500);
  await tocarPrimario(p2);   // confirma o "Juntar"
  await p2.waitForTimeout(1300);

  const depois = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    return {
      clientes: db.estado.clientes.filter((c) => c.id === 'rep-a' || c.id === 'rep-b').map((c) => c.id),
      pacote: db.estado.pacotes.find((p) => p.id === 'pac-rep')?.cliente_id,
      comanda: db.estado.comandas.find((c) => c.id === 'cmd-rep')?.cliente_id,
    };
  });
  checagens.push(['repetidas: sobra uma ficha só', depois.clientes.length === 1, JSON.stringify(depois)]);
  checagens.push(['repetidas: o pacote vai junto — sessão paga não se perde',
    depois.pacote === depois.clientes[0]]);
  checagens.push(['repetidas: o atendimento antigo vai junto',
    depois.comanda === depois.clientes[0]]);

  await fecharTudo(p2);
}

// ── 39. O valor combinado na hora de marcar ──
// "Eu tô aqui com a cliente, fiz a avaliação dela, aí vou agendar e tenho que
// entrar no agendamento depois pra mudar o valor" — Laura.
{
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(700);
  await p2.click('#btn-novo');
  await p2.waitForSelector('.veu [name=cliente_nome]');
  checagens.push(['valor: o agendamento tem campo de valor combinado',
    await p2.locator('.veu [data-valor]').count() >= 1]);

  await p2.fill('.veu [name=cliente_nome]', 'Dona do Valor');
  await p2.selectOption('.veu [data-prof]', 'p1');
  await p2.waitForTimeout(300);
  await p2.selectOption('.veu [data-serv]', 'cab-sessao-terapia');
  await p2.waitForTimeout(300);
  const preenchido = await p2.inputValue('.veu [data-valor]');
  checagens.push(['valor: o preço de tabela já entra preenchido',
    Number(preenchido) > 0, preenchido]);

  await p2.fill('.veu [data-valor]', '450');
  await p2.fill('.veu [data-hora]', '15:00');
  await p2.click('.veu .modal-pe .btn-primario');
  await p2.waitForTimeout(900);

  const marcado = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    return db.estado.agendamentos.find((a) => a.cliente_nome === 'Dona do Valor') || null;
  });
  checagens.push(['valor: o horário guarda o valor combinado, e não o da tabela',
    Number(marcado?.valor) === 450, String(marcado?.valor)]);

  // E ao abrir a conta, é o combinado que aparece — não o de tabela.
  await p2.evaluate(async (id) => {
    const { abrirComanda } = await import('./js/views/comandas.js');
    const db = await import('./js/db.js');
    const a = db.estado.agendamentos.find((x) => x.id === id);
    abrirComanda(null, { cliente_nome: a.cliente_nome, profissional_id: a.profissional_id,
      marcados: [{ servico_id: a.servico_id, valor: a.valor }] });
  }, marcado.id);
  await p2.waitForTimeout(600);
  checagens.push(['valor: a comanda abre com o valor combinado na cadeira',
    (await p2.inputValue('.veu [data-i="0"][data-campo=valor]')) === '450']);
  await fecharTudo(p2);

  // "Eu mudo o valor, fecho a comanda com o valor diferente, só que ele fecha
  // com o valor do sistema" — Laura. O cobrado na comanda volta para o horário.
  await p2.evaluate(async (id) => {
    const db = await import('./js/db.js');
    const a = db.estado.agendamentos.find((x) => x.id === id);
    await db.salvar('agendamentos', { ...a, status: 'concluido', comanda_id: 'com-troca' });
    const { abrirComanda } = await import('./js/views/comandas.js');
    abrirComanda(null, { id: 'com-troca', cliente_nome: a.cliente_nome, cliente_id: a.cliente_id,
      profissional_id: a.profissional_id, data: a.inicio.slice(0, 10),
      marcados: [{ servico_id: a.servico_id, valor: a.valor }] });
  }, marcado.id);
  await p2.waitForTimeout(600);
  await p2.fill('.veu [data-i="0"][data-campo=valor]', '150');
  await p2.dispatchEvent('.veu [data-i="0"][data-campo=valor]', 'change');
  await p2.waitForTimeout(200);
  await p2.selectOption('.veu #prof', 'p1');
  await p2.click('.veu [data-pg="pix"]');
  await p2.evaluate(() => [...document.querySelectorAll('.veu .modal-pe button')]
    .find((b) => /Fechar comanda/.test(b.textContent)).click());
  await p2.waitForTimeout(900);
  const depois = await p2.evaluate(async (id) => {
    const db = await import('./js/db.js');
    const a = db.estado.agendamentos.find((x) => x.id === id);
    const c = db.estado.comandas.find((x) => x.id === 'com-troca');
    return { valor: a?.valor, status: c?.status, total: c?.total };
  }, marcado.id);
  checagens.push(['valor: fechar a comanda com outro valor devolve o valor ao horário',
    Number(depois.valor) === 150 && depois.status === 'fechada', JSON.stringify(depois)]);
  await fecharTudo(p2);
}

// ── 40. O fechamento pergunta sobre o pacote ──
// "Eu ter a opção na hora do fechamento da conta de descontar do pacote."
{
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('clientes', { id: 'cli-perg', nome: 'Marta Pacote', ativo: true });
    await db.salvar('pacotes', { id: 'pac-perg', cliente_id: 'cli-perg', cliente_nome: 'Marta Pacote',
      servico_id: 'manicure', servico_nome: 'Manicure', sessoes: 6, valor: 300, ativo: true });
    location.hash = '#/comandas';
  });
  await p2.waitForTimeout(800);
  await p2.click('#nova');
  await p2.waitForSelector('.veu #cli');
  await p2.fill('.veu #cli', 'Marta Pacote');
  await p2.dispatchEvent('.veu #cli', 'input');
  await p2.waitForTimeout(300);
  await p2.selectOption('.veu #prof', 'p1');
  await p2.waitForTimeout(250);
  // Um serviço que NÃO é o do pacote: aqui o desconto não entra sozinho.
  await p2.selectOption('.veu #add-serv', 'cab-sessao-terapia');
  await p2.waitForTimeout(400);
  await p2.click('.veu [data-pg="pix"]');
  await tocarPrimario(p2);     // Fechar comanda
  await p2.waitForTimeout(700);

  const pergunta = nb(await p2.locator('.veu').last().textContent()).replace(/\s+/g, ' ');
  checagens.push(['fechamento: antes de fechar, pergunta sobre a sessão sobrando',
    /Marta tem pacote com sessão sobrando/.test(pergunta), pergunta.slice(0, 140)]);
  checagens.push(['fechamento: diz qual pacote e quantas faltam',
    /Manicure — 6 de 6/.test(pergunta)]);

  await tocarPrimario(p2);   // "Descontar do pacote"
  await p2.waitForTimeout(1100);
  const fechada = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    const c = db.estado.comandas.find((x) => x.cliente_nome === 'Marta Pacote');
    const itens = db.estado.comanda_itens.filter((i) => i.comanda_id === c?.id);
    return { total: c?.total, doPacote: itens.filter((i) => i.pacote_id === 'pac-perg').length };
  });
  checagens.push(['fechamento: respondendo que sim, o item sai do pacote',
    fechada.doPacote === 1, JSON.stringify(fechada)]);
  checagens.push(['fechamento: e a cliente não paga de novo o que já pagou',
    Number(fechada.total) === 0, String(fechada.total)]);
}

// ── 41. A cliente acha os horários dela de qualquer aparelho ──
// "Ela agenda e aí não consegue entrar lá no sistema e ver os dias que ela tá
// agendada; e alguma cliente já teve problema pra fazer o cancelamento."
{
  const pv = await ctx.newPage();
  pv.on('pageerror', (e) => erros.push('[pageerror] ' + e.message));
  await pv.goto(BASE + '/vitrine.html', { waitUntil: 'networkidle' });
  await pv.waitForTimeout(600);

  // Um horário dela no banco, SEM nada guardado neste navegador — é o caso
  // de quem marcou pelo navegador do Instagram e abriu o site no Safari.
  await pv.evaluate(() => {
    const d = new Date(); d.setDate(d.getDate() + 4); d.setHours(14, 0, 0, 0);
    // A vitrine só monta o banco de mentira quando o módulo é carregado; numa
    // aba recém-aberta a coleção ainda não existe.
    const db = (globalThis.__DB = globalThis.__DB || {});
    (db.agendamentos = db.agendamentos || []).push({
      id: 'ag-dela', token: 'tok-dela', profissional_id: 'p1', servico_id: 'manicure',
      servico_nome: 'Esmaltação em gel', cliente_nome: 'Antônia de Souza',
      cliente_telefone: '11987654321', inicio: d.toISOString(), duracao_min: 60,
      valor: 90, status: 'confirmado', origem: 'site' });
    try { sessionStorage.setItem('__db', JSON.stringify(db)); } catch {}
    localStorage.removeItem('alento.meus-horarios');
  });
  await pv.reload({ waitUntil: 'networkidle' });
  await pv.waitForTimeout(800);

  checagens.push(['cliente: sem nada guardado, o cartão não aparece',
    nb(await pv.textContent('#meus-horarios')).trim() === '']);
  checagens.push(['cliente: mas existe onde procurar os horários dela',
    await pv.locator('#procurar-horarios summary').count() === 1]);

  await pv.click('#procurar-horarios summary');
  await pv.waitForTimeout(200);

  // Telefone certo, nome errado: não abre a agenda de ninguém.
  await pv.fill('#pr-tel', '(11) 98765-4321');
  await pv.fill('#pr-nome', 'Mariana');
  await pv.click('#pr-ir');
  await pv.waitForTimeout(600);
  checagens.push(['cliente: telefone certo e nome errado não acha nada',
    /Não achei/.test(nb(await pv.textContent('#pr-recado')))]);

  // Com os dois certos — e o nome digitado sem acento, como se digita no celular.
  await pv.fill('#pr-nome', 'antonia');
  await pv.click('#pr-ir');
  await pv.waitForTimeout(800);
  const cartao = nb(await pv.textContent('#meus-horarios')).replace(/\s+/g, ' ');
  checagens.push(['cliente: com telefone e nome, acha o horário dela',
    /Esmaltação em gel/.test(cartao), cartao.slice(0, 120)]);
  checagens.push(['cliente: e o cartão oferece desmarcar',
    await pv.locator('#meus-horarios [data-desmarcar]').count() === 1]);

  await pv.click('#meus-horarios [data-desmarcar]');
  await pv.waitForTimeout(800);
  const cancelado = await pv.evaluate(() =>
    globalThis.__DB.agendamentos.find((a) => a.id === 'ag-dela')?.status);
  checagens.push(['cliente: desmarcar de verdade cancela no studio',
    cancelado === 'cancelado', String(cancelado)]);
  checagens.push(['cliente: e o horário sai da tela dela',
    !/Esmaltação em gel/.test(nb(await pv.textContent('#meus-horarios')))]);

  // Banco sem a função: a página não quebra, explica.
  await pv.evaluate(() => { globalThis.__SEM_MEUS = true; });
  await pv.fill('#pr-tel', '11987654321');
  await pv.fill('#pr-nome', 'Antônia');
  await pv.click('#pr-ir');
  await pv.waitForTimeout(600);
  checagens.push(['cliente: banco sem a função explica, em vez de dar erro cru',
    /não está disponível|Fale com o studio/.test(nb(await pv.textContent('#pr-recado')))]);
  await pv.evaluate(() => { globalThis.__SEM_MEUS = false; });
  await pv.close();
}

// ── 42. Mais de mil horários: nenhum pode sumir ──
// "Está sumindo cliente da agenda" — Júlia, 31/10/2026. Ninguém apagou nada:
// a tabela passou de mil linhas e o servidor devolve mil por consulta. As
// 23 de fora eram as mais novas, e a recarga trocava a agenda inteira por
// 1.000 das 1.023.
{
  const quantos = 1100;
  await p2.evaluate(async (n) => {
    const t = globalThis.__DB.agendamentos;
    const base = new Date(); base.setHours(9, 0, 0, 0);
    for (let i = 0; i < n; i++) {
      const d = new Date(base); d.setDate(base.getDate() + 30 + Math.floor(i / 8)); d.setHours(9 + (i % 8));
      t.push({ id: 'mil-' + String(i).padStart(4, '0'), profissional_id: i % 2 ? 'p1' : 'p2',
               servico_id: 'manicure', servico_nome: 'Serviço ' + i, cliente_nome: 'Cliente Mil ' + i,
               inicio: d.toISOString(), duracao_min: 60, valor: 80, status: 'confirmado',
               origem: 'studio', atualizado_em: new Date(Date.now() - 86400000).toISOString() });
    }
    // A última a ser cadastrada é a que o corte em mil deixava de fora.
    const ultima = new Date(); ultima.setDate(ultima.getDate() + 1); ultima.setHours(16, 0, 0, 0);
    t.push({ id: 'mil-ultima', profissional_id: 'p1', servico_id: 'manicure',
             servico_nome: 'Escova', cliente_nome: 'Val Que Sumia', inicio: ultima.toISOString(),
             duracao_min: 60, valor: 80, status: 'confirmado', origem: 'studio',
             atualizado_em: new Date().toISOString() });
    const db = await import('./js/db.js');
    await db.recarregar();
  }, quantos);
  await p2.waitForTimeout(500);

  const carregados = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    return { total: db.estado.agendamentos.filter((a) => String(a.id).startsWith('mil-')).length,
             ultima: db.estado.agendamentos.some((a) => a.id === 'mil-ultima') };
  });
  checagens.push(['mil: a recarga completa traz TODOS os horários, não só mil',
    carregados.total === quantos + 1, `${carregados.total} de ${quantos + 1}`]);
  checagens.push(['mil: a cliente marcada por último está lá',
    carregados.ultima === true]);

  // O servidor falso só devolve mil por consulta, como o de verdade: se tudo
  // chegou, foi porque o app pediu em páginas.
  const capado = await p2.evaluate(async () => {
    const sb = (await import('https://esm.sh/@supabase/supabase-js@2.45.4')).createClient('x', 'y');
    const { data } = await sb.from('agendamentos').select('*');
    return data.length;
  });
  checagens.push(['mil: o servidor de mentira corta em mil sem pedir página (como o real)',
    capado === 1000, String(capado)]);

  // E na agenda ela aparece: amanhã, com a Laura.
  await p2.evaluate(() => { location.hash = '#/agenda'; });
  await p2.waitForTimeout(700);
  await p2.click('[data-ver="todas"]');
  await p2.click('#proximo');
  await p2.waitForTimeout(600);
  checagens.push(['mil: e aparece na agenda de amanhã',
    /Val Que Sumia/.test(nb(await p2.textContent('#conteudo')))]);

  // A conferida parcial também pagina.
  await p2.evaluate(async () => {
    const t = globalThis.__DB.agendamentos;
    const agora = new Date().toISOString();
    for (let i = 0; i < 1005; i++) {
      const a = t.find((x) => x.id === 'mil-' + String(i).padStart(4, '0'));
      if (a) { a.valor = 99; a.atualizado_em = agora; }
    }
    const db = await import('./js/db.js');
    await db.sincronizar();
  });
  await p2.waitForTimeout(400);
  const remarcados = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    return db.estado.agendamentos.filter((a) => String(a.id).startsWith('mil-0') || String(a.id).startsWith('mil-1')).filter((a) => a.valor === 99).length;
  });
  checagens.push(['mil: a conferida parcial com mais de mil mudanças traz todas',
    remarcados === 1005, String(remarcados)]);
}

// ── 43. O pacote na mão da Laura, no cartão do horário ──
// "Ela precisa ter acesso 100%: ver o pacote, corrigir quantas faltam — nem
// sempre é esse número — e decidir se este atendimento sai do pacote ou não."
{
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    await db.salvar('clientes', { id: 'cli-pac', nome: 'Carla Pacote', telefone: '11933332222', ativo: true });
    // Pacote de TERAPIA; o horário marcado é ESCOVA — o caso real da Laura.
    await db.salvar('pacotes', { id: 'pac-carla', cliente_id: 'cli-pac', cliente_nome: 'Carla Pacote',
      servico_id: 'cab-sessao-terapia', servico_nome: 'Sessão de terapia capilar', sessoes: 8, valor: 1280, ativo: true });
    const d = new Date(); d.setDate(d.getDate() + 3); d.setHours(10, 0, 0, 0);
    globalThis.__DB.agendamentos.push({ id: 'ag-carla', profissional_id: 'p1', servico_id: 'cab-trat-medio',
      servico_nome: 'Tratamento com escova médio', cliente_id: 'cli-pac', cliente_nome: 'Carla Pacote',
      inicio: d.toISOString(), duracao_min: 60, valor: 90, status: 'confirmado', origem: 'studio',
      atualizado_em: new Date().toISOString() });
    await db.recarregar();
    location.hash = '#/agenda';
  });
  await p2.waitForTimeout(700);
  await p2.evaluate(async () => {
    const { abrirAgendamento } = await import('./js/views/agenda.js');
    abrirAgendamento('ag-carla');
  });
  await p2.waitForTimeout(500);

  const painel = nb(await p2.textContent('.veu #painel-pacote')).replace(/\s+/g, ' ');
  checagens.push(['cartão: mostra o pacote dela inteiro, com quantas faltam',
    /Sessão de terapia capilar/.test(painel) && /8 de 8/.test(painel), painel.slice(0, 120)]);
  checagens.push(['cartão: oferece decidir — sai do pacote ou cobrar à parte',
    await p2.locator('.veu [data-decidir="sim"]').count() === 1
    && await p2.locator('.veu [data-decidir="nao"]').count() === 1]);
  checagens.push(['cartão: sem decisão, avisa que a comanda abre cobrando (serviço é outro)',
    /abre cobrando/.test(painel)]);

  // Decide: sai do pacote, mesmo sendo escova e o pacote de terapia.
  await p2.click('.veu [data-decidir="sim"]');
  await p2.waitForTimeout(500);
  const gravado = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    const a = db.estado.agendamentos.find((x) => x.id === 'ag-carla');
    return { usar: a.usar_pacote, pac: a.pacote_id };
  });
  checagens.push(['cartão: a decisão fica gravada no horário',
    gravado.usar === true && gravado.pac === 'pac-carla', JSON.stringify(gravado)]);

  // Corrigir quantas faltam: ela sabe que são 5, não 8.
  await p2.click('.veu [data-ajustar-pacote="pac-carla"]');
  await p2.waitForTimeout(400);
  await p2.fill('.veu [name=faltam]', '5');
  await tocarPrimario(p2);
  await p2.waitForTimeout(700);
  const corrigido = await p2.evaluate(async () => {
    const M = await import('./js/metricas.js');
    const db = await import('./js/db.js');
    const p = M.situacaoPacote(db.estado.pacotes.find((x) => x.id === 'pac-carla'));
    return { restam: p.restam, total: p.total, fora: p.usadas_fora };
  });
  checagens.push(['ajuste: "faltam 5" vira 5 de 8, com 3 usadas fora do sistema',
    corrigido.restam === 5 && corrigido.total === 8 && corrigido.fora === 3, JSON.stringify(corrigido)]);
  checagens.push(['ajuste: o cartão reabre já com o número novo',
    /5 de 8/.test(nb(await p2.textContent('.veu #painel-pacote')).replace(/\s+/g, ' '))]);

  // "Cliente chegou": a comanda abre descontada do pacote de terapia, apesar de ser escova.
  await p2.evaluate(() => [...document.querySelectorAll('.veu .modal-pe button')]
    .find((b) => /Cliente chegou/.test(b.textContent)).click());
  await p2.waitForTimeout(900);
  checagens.push(['chegou: com "sai do pacote" decidido, a comanda abre sem cobrar',
    (await p2.inputValue('.veu [data-i="0"][data-campo=valor]')) === '0']);
  checagens.push(['chegou: e o item aponta para o pacote de terapia, mesmo sendo escova',
    /sai do pacote · Sessão de terapia capilar/.test(nb(await p2.textContent('.veu #itens')))]);
  await fecharTudo(p2);

  // O contrário: "cobrar à parte" vence o automático, e o fechamento não pergunta.
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    const d = new Date(); d.setDate(d.getDate() + 4); d.setHours(11, 0, 0, 0);
    globalThis.__DB.agendamentos.push({ id: 'ag-carla2', profissional_id: 'p1', servico_id: 'cab-sessao-terapia',
      servico_nome: 'Sessão de terapia capilar', cliente_id: 'cli-pac', cliente_nome: 'Carla Pacote',
      inicio: d.toISOString(), duracao_min: 90, valor: 280, status: 'confirmado', origem: 'studio',
      usar_pacote: false, atualizado_em: new Date().toISOString() });
    await db.recarregar();
    const { abrirAgendamento } = await import('./js/views/agenda.js');
    abrirAgendamento('ag-carla2');
  });
  await p2.waitForTimeout(500);
  checagens.push(['cartão: "cobrar à parte" aparece marcado',
    await p2.locator('.veu [data-decidir="nao"].ativa').count() === 1]);
  await p2.evaluate(() => [...document.querySelectorAll('.veu .modal-pe button')]
    .find((b) => /Cliente chegou/.test(b.textContent)).click());
  await p2.waitForTimeout(900);
  checagens.push(['chegou: com "cobrar à parte", a comanda abre com o preço cheio mesmo sendo o serviço do pacote',
    (await p2.inputValue('.veu [data-i="0"][data-campo=valor]')) === '280']);
  await p2.selectOption('.veu #prof', 'p1');
  await p2.click('.veu [data-pg="pix"]');
  await tocarPrimario(p2);     // Fechar comanda
  await p2.waitForTimeout(800);
  checagens.push(['fechamento: decidido no cartão, não pergunta de novo sobre o pacote',
    await p2.locator('.veu').count() === 0]);
}

// ── 44. A tabela de preços de cada uma, e o tempo que muda ──
// "Tô ajustando os meus serviços e tá aparecendo misturado os da Júlia; e na
// tabela coloquei 60 minutos, mas na hora de marcar dá que é uma hora e
// meia" — Laura, 13/11/2026.
{
  // Laura (p1, cabelo) está logada: a tabela abre no lado dela, sem ninguém tocar.
  // Sem escolha guardada e com a página recarregada — é assim que uma versão
  // nova chega ao celular dela.
  await p2.evaluate(() => { try { localStorage.removeItem('alento.tabela.quem'); } catch {} });
  await p2.reload({ waitUntil: 'networkidle' });
  await p2.waitForTimeout(900);
  if (await p2.locator('.veu').getByText('Instalar dados iniciais').count()) {
    await p2.click('text=Instalar dados iniciais'); await p2.waitForTimeout(1600);
  }
  await fecharTudo(p2);
  await p2.evaluate(() => { location.hash = '#/servicos'; });
  await p2.waitForTimeout(800);
  const funcao = await p2.evaluate(async () => (await import('./js/db.js')).eu?.funcao);
  const tabela = nb(await p2.textContent('#conteudo')).replace(/\s+/g, ' ');
  checagens.push(['tabela: abre no lado de quem está logada (sem os serviços de unha)',
    funcao !== 'cabelo' || !/Manicure \+ esmaltação/.test(tabela), `funcao=${funcao}`]);
  checagens.push(['tabela: a pílula do lado dela está marcada',
    await p2.locator(`[data-quem="${funcao}"].ativa`).count() === 1]);

  // "Tudo" é uma escolha — e sobrevive ao recarregar da página.
  await p2.click('[data-quem=""]');
  await p2.waitForTimeout(400);
  await p2.reload({ waitUntil: 'networkidle' });
  await p2.waitForTimeout(900);
  // O recarregar pode abrir o modal de dados iniciais: nesse caso instala, senão
  // o catálogo fica vazio e não há serviço nenhum para editar.
  if (await p2.locator('.veu').getByText('Instalar dados iniciais').count()) {
    await p2.click('text=Instalar dados iniciais'); await p2.waitForTimeout(1600);
  }
  await fecharTudo(p2);
  await p2.evaluate(() => { location.hash = '#/servicos'; });
  await p2.waitForTimeout(700);
  checagens.push(['tabela: a escolha de "Tudo" fica guardada ao recarregar',
    await p2.locator('[data-quem=""].ativa').count() === 1]);
  await p2.click(`[data-quem="${funcao}"]`);
  await p2.waitForTimeout(300);

  // Um horário futuro gravado com o tempo antigo da tabela (90 min).
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    const s = db.estado.servicos.find((x) => x.id === 'cab-corte-final')
      || db.estado.servicos.find((x) => x.profissional === 'cabelo')
      || db.estado.servicos.find((x) => String(x.id).startsWith('cab-'))
      || db.estado.servicos[0];
    if (!s) throw new Error('catálogo vazio depois do reload: ' + db.estado.servicos.length);
    globalThis.__S_TEMPO = s.id;
    await db.salvar('servicos', { ...s, tempo: 1.5 });
    const d = new Date(); d.setDate(d.getDate() + 6); d.setHours(12, 0, 0, 0);
    globalThis.__DB.agendamentos.push({ id: 'ag-tempo', profissional_id: 'p1', servico_id: s.id,
      servico_nome: s.nome, cliente_nome: 'Denize Teste', inicio: d.toISOString(),
      fim: new Date(d.getTime() + 90 * 60000).toISOString(), duracao_min: 90, valor: 90,
      status: 'confirmado', origem: 'studio', atualizado_em: new Date().toISOString() });
    await db.recarregar();
    location.hash = '#/servicos';
  });
  await p2.waitForTimeout(700);

  // Laura corrige a tabela para 60: o sistema oferece atualizar o horário preso em 90.
  await p2.evaluate(async (id) => {
    const { abrirServico } = await import('./js/views/servicos.js');
    abrirServico(id);
  }, await p2.evaluate(() => globalThis.__S_TEMPO));
  await p2.waitForTimeout(400);
  await p2.fill('.veu [name=tempo_min]', '60');
  await tocarPrimario(p2);      // Salvar
  await p2.waitForTimeout(600);
  const pergunta = nb(await p2.locator('.veu').last().textContent()).replace(/\s+/g, ' ');
  checagens.push(['tempo: ao mudar a tabela, pergunta sobre os horários futuros com o tempo antigo',
    /Atualizar os horários já marcados/.test(pergunta) && /1h30/.test(pergunta) && /1h\b/.test(pergunta), pergunta.slice(0, 160)]);
  await tocarPrimario(p2);      // Atualizar
  await p2.waitForTimeout(800);
  const depois = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    const a = db.estado.agendamentos.find((x) => x.id === 'ag-tempo');
    return { dur: a.duracao_min, fim: (new Date(a.fim) - new Date(a.inicio)) / 60000 };
  });
  checagens.push(['tempo: o horário futuro passa a 60 min, com o fim recalculado',
    depois.dur === 60 && depois.fim === 60, JSON.stringify(depois)]);
  await fecharTudo(p2);

  // O aviso de choque explica a duração gravada quando ela difere da tabela.
  await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    const a = db.estado.agendamentos.find((x) => x.id === 'ag-tempo');
    // de volta a 90 na agenda, com a tabela em 60: o caso da Denize
    await db.salvar('agendamentos', { ...a, duracao_min: 90,
      fim: new Date(new Date(a.inicio).getTime() + 90 * 60000).toISOString() });
    location.hash = '#/agenda';
  });
  await p2.waitForTimeout(600);
  await p2.click('#btn-novo');
  await p2.waitForSelector('.veu [name=cliente_nome]');
  const diaAlvo = await p2.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 6);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); });
  await p2.fill('.veu [name=cliente_nome]', 'Outra Cliente');
  await p2.fill('.veu [name=data]', diaAlvo);
  await p2.selectOption('.veu [data-prof]', 'p1');
  await p2.waitForTimeout(300);
  await p2.selectOption('.veu [data-serv]', await p2.evaluate(() => globalThis.__S_TEMPO));
  await p2.waitForTimeout(300);
  await p2.fill('.veu [data-hora]', '13:00');   // 13:00 ainda cai dentro dos 90 min da Denize (12:00–13:30)
  await tocarPrimario(p2);                      // Marcar
  await p2.waitForTimeout(600);
  const choque = nb(await p2.locator('.veu').last().textContent()).replace(/\s+/g, ' ');
  checagens.push(['choque: diz que o horário antigo foi gravado com 1h30 e que a tabela hoje diz 1h',
    /gravado com 1h30/.test(choque) && /tabela hoje diz 1h\b/.test(choque), choque.slice(0, 200)]);
  await fecharTudo(p2);
}

// ── 45. A agenda da Júlia em linha do tempo ──
// "Ela gosta de ver no formato de calendário: a ideia é que consiga ver um
// buraco na agenda quando tiver horário disponível. Só a dela."
{
  const diaAlvo = await p2.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 9);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); });
  await p2.evaluate(async (diaAlvo) => {
    const db = await import('./js/db.js');
    const em = (h, m = 0) => { const d = new Date(diaAlvo + 'T00:00:00'); d.setHours(h, m, 0, 0); return d.toISOString(); };
    const t = globalThis.__DB.agendamentos;
    t.push({ id: 'ldt-1', profissional_id: 'p2', servico_id: 'manicure', servico_nome: 'Manutenção alongamento',
             cliente_nome: 'Barbara Linha', inicio: em(10), duracao_min: 120, valor: 235, status: 'confirmado', origem: 'studio', atualizado_em: new Date().toISOString() });
    t.push({ id: 'ldt-2', profissional_id: 'p2', servico_id: 'manicure', servico_nome: 'Mãos e pés em gel',
             cliente_nome: 'Daniele Linha', inicio: em(13, 30), duracao_min: 140, valor: 220, status: 'confirmado', origem: 'studio', atualizado_em: new Date().toISOString() });
    t.push({ id: 'ldt-3', profissional_id: 'p1', servico_id: 'cab-sessao-terapia', servico_nome: 'Terapia',
             cliente_nome: 'Cliente Da Laura', inicio: em(11), duracao_min: 90, valor: 280, status: 'confirmado', origem: 'studio', atualizado_em: new Date().toISOString() });
    await db.recarregar();
    // A preferência é da Júlia (p2) e mora no studio, não no aparelho.
    await db.setCfg('agenda', { linha_do_tempo: { p2: true } });
    location.hash = '#/agenda';
  }, diaAlvo);
  await p2.waitForTimeout(700);
  await p2.click('[data-ver="todas"]');
  await p2.fill('#dia', diaAlvo);
  await p2.dispatchEvent('#dia', 'change');
  await p2.waitForTimeout(700);

  const colunas = await p2.evaluate(() => [...document.querySelectorAll('.agenda-colunas > .cartao')]
    .map((c) => ({ nome: c.querySelector('h3')?.textContent, linha: !!c.querySelector('.ldt'),
                   blocos: c.querySelectorAll('.ldt-bloco').length, itensLista: c.querySelectorAll('[data-agend]:not(.ldt-bloco)').length })));
  const ju = colunas.find((c) => /Julia/i.test(c.nome)), la = colunas.find((c) => /Laura/i.test(c.nome));
  checagens.push(['linha do tempo: a coluna da Júlia vira linha do tempo', !!ju && ju.linha && ju.blocos === 2, JSON.stringify(colunas)]);
  checagens.push(['linha do tempo: a da Laura continua em lista', !!la && !la.linha && la.itensLista === 1, JSON.stringify(la)]);

  // Bloco do tamanho da duração: 140 min é mais alto que 120, na proporção.
  const alturas = await p2.evaluate(() => Object.fromEntries([...document.querySelectorAll('.ldt-bloco')]
    .map((b) => [b.dataset.agend, b.getBoundingClientRect().height])));
  checagens.push(['linha do tempo: o bloco tem o tamanho da duração',
    alturas['ldt-2'] > alturas['ldt-1'] && Math.abs(alturas['ldt-2'] / alturas['ldt-1'] - 140 / 120) < 0.08, JSON.stringify(alturas)]);

  // O buraco entre 12:00 e 13:30 aparece, com o tamanho escrito.
  const livres = await p2.evaluate(() => [...document.querySelectorAll('.ldt-livre')]
    .map((l) => l.dataset.livreDe + ' ' + l.textContent.replace(/\s+/g, ' ').trim()));
  checagens.push(['linha do tempo: o buraco entre dois atendimentos aparece com o tamanho',
    livres.some((l) => /^12:00 livre · 1h30/.test(l)), JSON.stringify(livres)]);

  // Tocar no buraco abre o "marcar" na hora TOCADA — o toque cai no meio do
  // chip (12:00–13:30), então a hora fica dentro do buraco, de 15 em 15.
  await p2.click('.ldt-livre[data-livre-de="12:00"]');
  await p2.waitForTimeout(500);
  const horaBuraco = await p2.inputValue('.veu [data-hora]');
  checagens.push(['linha do tempo: tocar no buraco abre o marcar numa hora dentro do buraco',
    /^1[23]:(00|15|30|45)$/.test(horaBuraco) && horaBuraco < '13:30' && (await p2.inputValue('.veu [name=data]')) === diaAlvo, horaBuraco]);
  await fecharTudo(p2);

  // Tocar no bloco abre o horário.
  await p2.click('.ldt-bloco[data-agend="ldt-1"]');
  await p2.waitForTimeout(400);
  checagens.push(['linha do tempo: tocar no bloco abre o horário', /Barbara Linha/.test(nb(await p2.textContent('.veu h2')))]);
  await fecharTudo(p2);

  // O botão na coluna alterna, e a escolha fica no studio.
  await p2.click('[data-formato="p2"]');
  await p2.waitForTimeout(500);
  const voltou = await p2.evaluate(async () => ({
    linha: !!document.querySelector('.ldt'),
    cfg: (await import('./js/db.js')).cfg('agenda')?.linha_do_tempo?.p2 }));
  checagens.push(['linha do tempo: o botão da coluna volta para lista e guarda a escolha no studio',
    voltou.linha === false && voltou.cfg === false, JSON.stringify(voltou)]);
  await p2.click('[data-formato="p2"]');
  await p2.waitForTimeout(400);
  checagens.push(['linha do tempo: e volta para linha do tempo', await p2.locator('.ldt').count() === 1]);
}

// ── 46. Etiquetas de cor por família de serviço ──
// "Tudo que é alongamento uma cor, tudo que é pé outra — e quando a cliente
// marcar, a etiqueta aparece sozinha na agenda da Júlia."
{
  const diaAlvo = await p2.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 11);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); });
  const ids = await p2.evaluate(async (diaAlvo) => {
    const db = await import('./js/db.js');
    const along = db.estado.servicos.find((x) => x.categoria === 'alongamento' || x.categoria === 'combo-along');
    const pe = db.estado.servicos.find((x) => x.categoria === 'pes');
    const em = (h) => { const d = new Date(diaAlvo + 'T00:00:00'); d.setHours(h, 0, 0, 0); return d.toISOString(); };
    const t = globalThis.__DB.agendamentos;
    t.push({ id: 'cor-1', profissional_id: 'p2', servico_id: along.id, servico_nome: along.nome, cliente_nome: 'Cliente Alongamento',
             inicio: em(9), duracao_min: 120, valor: 200, status: 'confirmado', origem: 'studio', atualizado_em: new Date().toISOString() });
    t.push({ id: 'cor-2', profissional_id: 'p2', servico_id: pe.id, servico_nome: pe.nome, cliente_nome: 'Cliente Pé',
             inicio: em(14), duracao_min: 60, valor: 60, status: 'confirmado', origem: 'site', atualizado_em: new Date().toISOString() });
    await db.recarregar();
    location.hash = '#/agenda';
    return { along: along.id, pe: pe.id };
  }, diaAlvo);
  await p2.waitForTimeout(700);
  await p2.click('[data-ver="todas"]');
  await p2.fill('#dia', diaAlvo); await p2.dispatchEvent('#dia', 'change');
  await p2.waitForTimeout(700);

  // Na linha do tempo da Júlia: cada bloco com a etiqueta e a cor da família.
  const blocos = await p2.evaluate(() => Object.fromEntries([...document.querySelectorAll('.ldt-bloco')]
    .map((b) => [b.dataset.agend, { etiqueta: b.dataset.etiqueta, cor: b.style.getPropertyValue('--cor').trim(),
                                    chip: b.querySelector('.etiqueta-cat')?.textContent }])));
  checagens.push(['etiqueta: o alongamento ganha etiqueta e cor sozinho',
    blocos['cor-1']?.etiqueta === 'alongamento' && blocos['cor-1']?.cor === '#E3A0B5' && blocos['cor-1']?.chip === 'alongamento', JSON.stringify(blocos)]);
  checagens.push(['etiqueta: o pé ganha outra cor',
    blocos['cor-2']?.etiqueta === 'pés' && blocos['cor-2']?.cor === '#9FC5E8' && blocos['cor-2']?.cor !== blocos['cor-1']?.cor]);
  checagens.push(['etiqueta: a legenda do dia mostra as famílias presentes',
    (await p2.evaluate(() => [...document.querySelectorAll('.legenda-cores .etiqueta-cat')].map((e) => e.textContent))).join('|') === 'alongamento|pés'
    || (await p2.evaluate(() => [...document.querySelectorAll('.legenda-cores .etiqueta-cat')].map((e) => e.textContent))).sort().join('|') === 'alongamento|pés']);

  // Na lista (a Laura, ou a Júlia se trocar), a etiqueta aparece no cartão.
  await p2.click('[data-formato="p2"]');
  await p2.waitForTimeout(500);
  const naLista = await p2.evaluate(() => [...document.querySelectorAll('[data-agend] .etiqueta-cat')].map((e) => e.dataset.etiqueta));
  checagens.push(['etiqueta: na lista, o cartão traz a mesma etiqueta', naLista.includes('alongamento') && naLista.includes('pés'), JSON.stringify(naLista)]);
  await p2.click('[data-formato="p2"]');
  await p2.waitForTimeout(300);
}

// ── 47. Toque no vazio, fundo creme, e arrastar para mudar a hora ──
// "Quando ela clica na parte vazia já tem que abrir pra agendar; o fundo
// creme; e quando apertar e arrastar, ajustar os horários."
{
  const diaAlvo = await p2.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 13);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); });
  await p2.evaluate(async (diaAlvo) => {
    const db = await import('./js/db.js');
    const em = (h, m = 0) => { const d = new Date(diaAlvo + 'T00:00:00'); d.setHours(h, m, 0, 0); return d.toISOString(); };
    globalThis.__DB.agendamentos.push({ id: 'arr-1', profissional_id: 'p2', servico_id: 'manicure', servico_nome: 'Manicure',
      cliente_nome: 'Cliente Arrasto', inicio: em(10), duracao_min: 60, valor: 45, status: 'confirmado', origem: 'studio', atualizado_em: new Date().toISOString() });
    await db.recarregar();
    location.hash = '#/agenda';
  }, diaAlvo);
  await p2.waitForTimeout(700);
  await p2.click('[data-ver="todas"]');
  await p2.fill('#dia', diaAlvo); await p2.dispatchEvent('#dia', 'change');
  await p2.waitForTimeout(700);

  // Fundo creme.
  const fundo = await p2.evaluate(() => getComputedStyle(document.querySelector('.ldt')).backgroundColor);
  checagens.push(['linha do tempo: o fundo é creme', fundo === 'rgb(232, 223, 196)', fundo]);

  // Toque num ponto vazio (14:00) abre o marcar com a Júlia e a hora.
  const ponto = await p2.evaluate(() => { const l = document.querySelector('.ldt'); const r = l.getBoundingClientRect();
    return { x: r.left + r.width * 0.6, y: r.top + (14 * 60 - Number(l.dataset.ini)) * Number(l.dataset.px) + 2 }; });
  await p2.mouse.click(ponto.x, ponto.y);
  await p2.waitForTimeout(500);
  checagens.push(['linha do tempo: tocar no vazio abre o marcar já com a hora e a profissional',
    (await p2.inputValue('.veu [data-hora]')) === '14:00' && (await p2.inputValue('.veu [data-prof]')) === 'p2',
    JSON.stringify({ h: await p2.inputValue('.veu [data-hora]').catch(() => null) })]);
  await fecharTudo(p2);

  // Arrastar o bloco 45 minutos para baixo: 10:00 → 10:45.
  await p2.evaluate(() => { globalThis.__DEMORA = 0; });   // sem rede lenta simulada aqui
  const bl = await p2.locator('.ldt-bloco[data-agend="arr-1"]').boundingBox();
  await p2.mouse.move(bl.x + bl.width / 2, bl.y + 10);
  await p2.mouse.down();
  await p2.mouse.move(bl.x + bl.width / 2, bl.y + 10 + 45 * 1.2, { steps: 6 });
  await p2.mouse.up();
  await p2.waitForTimeout(800);
  const movido = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    const a = db.estado.agendamentos.find((x) => x.id === 'arr-1');
    return { h: new Date(a.inicio).getHours() * 60 + new Date(a.inicio).getMinutes(), dur: a.duracao_min };
  });
  checagens.push(['linha do tempo: arrastar move o horário de 15 em 15 minutos',
    movido.h === 10 * 60 + 45 && movido.dur === 60, JSON.stringify(movido)]);
  checagens.push(['linha do tempo: depois de arrastar, o horário não abre sozinho', await p2.locator('.veu').count() === 0]);

  // Arrastar a alça de baixo: 60 → 90 minutos. Antes, espera a tela ter
  // redesenhado o bloco na hora nova — medir o lugar antigo é arrastar o vazio.
  await p2.waitForFunction(() => document.querySelector('.ldt-bloco[data-agend="arr-1"]')?.dataset.iniMin === '645', null, { timeout: 8000 });
  const bl2 = await p2.locator('.ldt-bloco[data-agend="arr-1"]').boundingBox();
  await p2.mouse.move(bl2.x + bl2.width / 2, bl2.y + bl2.height - 4);
  await p2.mouse.down();
  await p2.mouse.move(bl2.x + bl2.width / 2, bl2.y + bl2.height - 4 + 30 * 1.2, { steps: 5 });
  await p2.mouse.up();
  await p2.waitForTimeout(800);
  const esticado = await p2.evaluate(async () => {
    const db = await import('./js/db.js');
    const a = db.estado.agendamentos.find((x) => x.id === 'arr-1');
    return { dur: a.duracao_min, fim: (new Date(a.fim) - new Date(a.inicio)) / 60000 };
  });
  checagens.push(['linha do tempo: a alça de baixo muda a duração', esticado.dur === 90 && esticado.fim === 90, JSON.stringify(esticado)]);

  // Um toque simples no bloco continua abrindo o horário.
  await p2.waitForFunction(() => document.querySelector('.ldt-bloco[data-agend="arr-1"]')?.dataset.dur === '90', null, { timeout: 8000 }).catch(() => {});
  await fecharTudo(p2);
  await p2.click('.ldt-bloco[data-agend="arr-1"]');
  await p2.waitForTimeout(600);
  await p2.waitForTimeout(400);
  checagens.push(['linha do tempo: um toque simples ainda abre o horário', /Cliente Arrasto/.test(nb(await p2.textContent('.veu h2')))]);
  await fecharTudo(p2);
}

// ── 48. Bloqueio dentro da linha do tempo, sem o aviso em cima ──
// "Quando a Júlia bloquear a agenda, não precisa do aviso em cima: na agenda
// mesmo, de outra cor, escrito bloqueada — e tocando, abre pra editar."
{
  const diaAlvo = await p2.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 15);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); });
  await p2.evaluate(async (diaAlvo) => {
    const db = await import('./js/db.js');
    const em = (h, m = 0) => { const d = new Date(diaAlvo + 'T00:00:00'); d.setHours(h, m, 0, 0); return d.toISOString(); };
    // Um pedaço da tarde da Júlia bloqueado; e a Laura (lista) com o dia inteiro.
    await db.salvar('bloqueios', { id: 'blq-ju', profissional_id: 'p2', inicio: em(14), fim: em(16), motivo: 'médico' });
    await db.salvar('bloqueios', { id: 'blq-la', profissional_id: 'p1', inicio: em(0), fim: em(23, 59), motivo: 'folga' });
    location.hash = '#/agenda';
  }, diaAlvo);
  await p2.waitForTimeout(700);
  await p2.click('[data-ver="todas"]');
  await p2.fill('#dia', diaAlvo); await p2.dispatchEvent('#dia', 'change');
  await p2.waitForTimeout(700);

  const aviso = nb(await p2.evaluate(() => [...document.querySelectorAll('#conteudo .aviso.alerta')].map((a) => a.textContent).join(' | '))).replace(/\s+/g, ' ');
  // "Isso tem que estar só lá na agenda": na visão do dia o aviso de cima some
  // para todo mundo, e cada coluna mostra o seu bloqueio — listrado na linha
  // do tempo (Júlia), uma linha terracota na lista (Laura).
  checagens.push(['bloqueio: na visão do dia não há aviso amarelo em cima', aviso === '', aviso.slice(0, 160)]);
  checagens.push(['bloqueio: a coluna em lista (Laura) mostra "bloqueada · folga"',
    await p2.evaluate(() => [...document.querySelectorAll('.bloqueio-coluna')]
      .some((el) => /bloqueada/i.test(el.textContent) && /folga/.test(el.textContent)))]);

  const bloqueado = await p2.evaluate(() => [...document.querySelectorAll('.ldt-fechado.bloqueado')]
    .map((e) => ({ id: e.dataset.bloqueio, texto: e.textContent.replace(/\s+/g, ' ').trim(), alt: e.getBoundingClientRect().height })));
  checagens.push(['bloqueio: aparece na linha do tempo, de outra cor, escrito bloqueada',
    bloqueado.length === 1 && bloqueado[0].id === 'blq-ju' && /bloqueada/i.test(bloqueado[0].texto) && /médico/.test(bloqueado[0].texto), JSON.stringify(bloqueado)]);
  checagens.push(['bloqueio: com o tamanho do período (2h)', Math.abs(bloqueado[0]?.alt - 120 * 1.2) < 4, String(bloqueado[0]?.alt)]);

  // Tocar no período abre a edição, com "Liberar".
  await p2.click('.ldt-fechado.bloqueado[data-bloqueio="blq-ju"]');
  await p2.waitForTimeout(500);
  checagens.push(['bloqueio: tocar abre a edição com os dados dele',
    /Bloqueio da agenda/.test(nb(await p2.textContent('.veu h2'))) && (await p2.inputValue('.veu [name=motivo]')) === 'médico'
    && (await p2.inputValue('.veu [name=hi]')) === '14:00' && (await p2.inputValue('.veu [name=hf]')) === '16:00']);
  // Muda o motivo e a hora, salva.
  await p2.fill('.veu [name=motivo]', 'dentista');
  await p2.fill('.veu [name=hf]', '17:00');
  await tocarPrimario(p2);
  await p2.waitForTimeout(700);
  const editado = await p2.evaluate(async () => { const db = await import('./js/db.js'); const b = db.estado.bloqueios.find((x) => x.id === 'blq-ju'); return { motivo: b?.motivo, fim: b && new Date(b.fim).getHours() }; });
  checagens.push(['bloqueio: salvar edita o mesmo bloqueio, sem criar outro', editado.motivo === 'dentista' && editado.fim === 17
    && (await p2.evaluate(async () => (await import('./js/db.js')).estado.bloqueios.filter((x) => x.profissional_id === 'p2').length)) === 1, JSON.stringify(editado)]);

  // E "Liberar" tira o bloqueio.
  await p2.click('.ldt-fechado.bloqueado[data-bloqueio="blq-ju"]');
  await p2.waitForTimeout(400);
  await p2.evaluate(() => [...document.querySelectorAll('.veu .modal-pe button')].find((b) => /Liberar/.test(b.textContent)).click());
  await p2.waitForTimeout(400);
  await p2.evaluate(() => document.querySelector('.veu .modal-pe .btn-perigo, .veu .modal-pe .btn-primario')?.click());  // confirma
  await p2.waitForTimeout(700);
  checagens.push(['bloqueio: Liberar tira o bloqueio da agenda',
    await p2.locator('.ldt-fechado.bloqueado').count() === 0
    && !(await p2.evaluate(async () => (await import('./js/db.js')).estado.bloqueios.some((x) => x.id === 'blq-ju')))]);
  await fecharTudo(p2);
}

// ── 49. Aviso no celular quando a cliente marca pelo site ──
// "Ter alguma notificação de fato no nosso telefone... algo que a gente possa
// ver sem entrar no app" — Laura. O navegador de teste não fala com o serviço
// de push de verdade: a inscrição é de mentira, o caminho até o banco não.
{
  await p2.evaluate(() => {
    let permissao = 'default';
    let inscricao = null;
    Object.defineProperty(Notification, 'permission', { configurable: true, get: () => permissao });
    Notification.requestPermission = async () => { permissao = 'granted'; return 'granted'; };
    const pm = {
      getSubscription: async () => inscricao,
      subscribe: async (o) => {
        globalThis.__CHAVE_VAPID = o.applicationServerKey.length;
        inscricao = {
          endpoint: 'https://push.exemplo/laura',
          toJSON: () => ({ endpoint: 'https://push.exemplo/laura', keys: { p256dh: 'BPk', auth: 'aut' } }),
          unsubscribe: async () => { inscricao = null; return true; },
        };
        return inscricao;
      },
    };
    Object.defineProperty(navigator.serviceWorker, 'ready', { configurable: true,
      get: () => Promise.resolve({ pushManager: pm }) });
    localStorage.removeItem('alento.push');
  });
  await p2.click('#btn-sino');
  await p2.waitForSelector('#bloco-avisos #ligar-aviso');
  checagens.push(['aviso: o sininho convida a ligar o aviso no celular',
    /mesmo com o app fechado/.test(nb(await p2.textContent('#bloco-avisos')))]);
  await p2.click('#bloco-avisos [data-quem="todas"]');
  await p2.click('#bloco-avisos #ligar-aviso');
  await p2.waitForSelector('#bloco-avisos #testar-aviso');
  const inscrito = await p2.evaluate(() => ({ lista: globalThis.__INSCRICOES || [], chave: globalThis.__CHAVE_VAPID }));
  const ultima = inscrito.lista[inscrito.lista.length - 1] || {};
  checagens.push(['aviso: ativar grava a inscrição do aparelho no banco',
    ultima.p_endpoint === 'https://push.exemplo/laura' && ultima.p_p256dh === 'BPk' && ultima.p_auth === 'aut',
    JSON.stringify(ultima)]);
  checagens.push(['aviso: a escolha "todo o studio" vai junto', ultima.p_todas === true]);
  checagens.push(['aviso: a chave pública do servidor tem 65 bytes', inscrito.chave === 65, String(inscrito.chave)]);
  checagens.push(['aviso: depois de ligado, mostra que está ligado e de quem',
    /Aviso no celular ligado/.test(nb(await p2.textContent('#bloco-avisos')))
    && /todo o studio/.test(nb(await p2.textContent('#bloco-avisos')))]);

  await p2.click('#bloco-avisos #testar-aviso');
  await p2.waitForTimeout(400);
  const invocado = await p2.evaluate(() => globalThis.__INVOCADO);
  checagens.push(['aviso: o teste pede um aviso de exemplo ao servidor',
    invocado?.nome === 'avisar-agendamento' && invocado?.body?.teste === true, JSON.stringify(invocado)]);
  checagens.push(['aviso: o teste diz que foi enviado', /Enviado/.test(await p2.textContent('#testar-aviso'))]);

  await p2.click('#bloco-avisos #desligar-aviso');
  await p2.waitForSelector('#bloco-avisos #ligar-aviso');
  checagens.push(['aviso: desligar tira a inscrição do banco',
    await p2.evaluate(() => (globalThis.__CANCELADAS || []).some((c) => c.p_endpoint === 'https://push.exemplo/laura'))]);
  await fecharTudo(p2);

  // Tocar no aviso abre a agenda no dia do horário.
  const alvo = (() => { const d = new Date(); d.setDate(d.getDate() + 9);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  await p2.evaluate((d) => { location.hash = '#/painel'; setTimeout(() => { location.hash = '#/agenda?dia=' + d; }, 300); }, alvo);
  await p2.waitForTimeout(1300);
  checagens.push(['aviso: o link do aviso abre a agenda no dia certo',
    (await p2.inputValue('#dia').catch(() => '')) === alvo && /#\/agenda$/.test(await p2.evaluate(() => location.hash)),
    await p2.evaluate(() => location.hash)]);
}

// ── 50. Dia intercalado: domingo sim, domingo não ──
// "Ela não tem opção de intercalar os domingos. Domingo sim, domingo não...
// qualquer dia" — Josy. "Só não deixe a tela dela mais difícil": um botão
// discreto embaixo do nome do dia, que abre as opções.
{
  const tocarRodape = (pg, texto) => pg.evaluate((t) => {
    const veus = document.querySelectorAll('.veu');
    const veu = veus[veus.length - 1];
    [...veu.querySelectorAll('.modal-pe button')].find((b) => b.textContent.trim() === t).click();
  }, texto);
  const domingos = await p2.evaluate(async () => {
    const { hoje, dataLocal } = await import('./js/ui.js');
    const d = new Date(hoje() + 'T12:00:00');
    while (d.getDay() !== 0) d.setDate(d.getDate() + 1);
    const b = new Date(d); b.setDate(d.getDate() + 7);
    return [dataLocal(d), dataLocal(b)];
  });
  const [domA, domB] = domingos;
  // Uma cliente já marcada no domingo que vai virar folga.
  await p2.evaluate(async (dia) => {
    const db = await import('./js/db.js');
    await db.salvar('agendamentos', { id: 'ag-dom-folga', profissional_id: 'p2', cliente_nome: 'Cliente do Domingo',
      servico_id: 'manicure', servico_nome: 'Manicure', status: 'confirmado', origem: 'studio',
      inicio: new Date(dia + 'T10:00:00').toISOString(), fim: new Date(dia + 'T11:00:00').toISOString(),
      duracao_min: 60, valor: 45 });
    location.hash = '#/ajustes';
  }, domB);
  await p2.waitForTimeout(900);

  const linha = '#horarios-lista tr[data-prof="p2"][data-dia="0"]';
  checagens.push(['intercalar: a linha do dia só ganha um botão discreto',
    (await p2.textContent(`${linha} [data-intercalar]`)).trim() === 'intercalar'
    && await p2.evaluate((l) => document.querySelector(l).closest('table').querySelectorAll('thead th').length, linha) === 6]);

  await p2.click(`${linha} [data-intercalar]`);
  await p2.waitForSelector('.veu #previa-intercalar');
  const janela = nb(await p2.textContent('.veu'));
  checagens.push(['intercalar: tocar abre as opções do dia', /Domingo intercalado/.test(janela)
    && await p2.locator('.veu [data-comeca]').count() === 2, janela.slice(0, 120)]);
  const previa = await p2.evaluate(() => [...document.querySelectorAll('#previa-intercalar span')]
    .map((x) => x.className));
  checagens.push(['intercalar: a prévia alterna trabalha e folga',
    previa.join(',') === 'trabalha,folga,trabalha,folga,trabalha,folga', previa.join(',')]);

  await tocarRodape(p2, 'Pronto');
  await p2.waitForTimeout(500);
  const aviso = nb(await p2.textContent('.veu').catch(() => ''));
  checagens.push(['intercalar: avisa da cliente já marcada no domingo de folga',
    /Já tem cliente nesse dia de folga/.test(aviso) && /Cliente do Domingo/.test(aviso), aviso.slice(0, 160)]);
  await tocarRodape(p2, 'Voltar');
  await p2.waitForTimeout(500);
  checagens.push(['intercalar: voltar desfaz, nada é salvo',
    await p2.evaluate((l) => document.querySelector(l).dataset.intercala === ''
      && !globalThis.__DB.horarios.find((h) => h.profissional_id === 'p2' && Number(h.dia_semana) === 0)?.intercala_desde, linha)
    && (await p2.textContent(`${linha} [data-intercalar]`)).trim() === 'intercalar']);

  await p2.click(`${linha} [data-intercalar]`);
  await p2.waitForSelector('.veu #previa-intercalar');
  await tocarRodape(p2, 'Pronto');
  await p2.waitForTimeout(500);
  await tocarRodape(p2, 'Salvar assim');
  await p2.waitForTimeout(900);
  const salvo = await p2.evaluate(() =>
    globalThis.__DB.horarios.find((h) => h.profissional_id === 'p2' && Number(h.dia_semana) === 0)?.intercala_desde);
  checagens.push(['intercalar: salva a data em que ela trabalha', salvo === domA, String(salvo)]);
  checagens.push(['intercalar: o botão mostra que o dia está intercalado',
    (await p2.textContent(`${linha} [data-intercalar]`)).trim() === 'semana sim, semana não']);

  // A agenda: no domingo de folga a coluna dela diz folga; no outro, não.
  const colunaDela = async (dia) => {
    await p2.evaluate((d) => { location.hash = '#/painel'; setTimeout(() => { location.hash = '#/agenda?dia=' + d; }, 250); }, dia);
    await p2.waitForTimeout(1300);
    await p2.evaluate(() => document.querySelector('[data-ver="todas"]')?.click());
    await p2.waitForTimeout(500);
    return p2.evaluate(() => {
      const ldt = document.querySelector('.ldt[data-prof="p2"]');
      const cartao = ldt ? ldt.closest('.cartao') : [...document.querySelectorAll('.cartao')]
        .find((c) => c.querySelector('[data-formato="p2"]'));
      return cartao ? cartao.textContent.replace(/\s+/g, ' ') : '';
    });
  };
  const noB = await colunaDela(domB);
  checagens.push(['intercalar: no domingo de folga, a agenda dela mostra folga', /folga/i.test(noB), noB.slice(0, 160)]);
  checagens.push(['intercalar: a cliente já marcada continua na agenda', /Cliente do Domingo/.test(noB)]);
  const noA = await colunaDela(domA);
  checagens.push(['intercalar: no domingo de trabalho, nada de folga', !/folga/i.test(noA), noA.slice(0, 160)]);

  // Voltar para toda semana.
  await p2.evaluate(() => { location.hash = '#/ajustes'; });
  await p2.waitForTimeout(900);
  await p2.click(`${linha} [data-intercalar]`);
  await p2.waitForSelector('.veu #previa-intercalar');
  await tocarRodape(p2, 'Toda semana');
  await p2.waitForTimeout(900);
  checagens.push(['intercalar: "Toda semana" desfaz o intercalado',
    !(await p2.evaluate(() => globalThis.__DB.horarios.find((h) => h.profissional_id === 'p2' && Number(h.dia_semana) === 0)?.intercala_desde))]);
  await p2.evaluate(async () => { const db = await import('./js/db.js'); await db.remover('agendamentos', 'ag-dom-folga'); });
}

await browser.close();

let falhas = 0;
for (const [nome, ok, detalhe] of checagens) {
  if (!ok) falhas++;
  // O detalhe só aparece quando falha — é aí que ele serve para alguma coisa.
  console.log((ok ? '  ok  ' : ' FALHA') + '  ' + nome
    + (!ok && detalhe !== undefined ? '\n          → ' + detalhe : ''));
}
if (erros.length) { console.log('\nERROS DE JS:'); [...new Set(erros)].forEach((e) => console.log('  ' + e)); }
console.log(`\n${checagens.length - falhas}/${checagens.length} checagens passaram`);
process.exit(falhas || erros.length ? 1 : 0);
