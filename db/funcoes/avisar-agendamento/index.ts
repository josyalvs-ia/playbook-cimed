// Função do Supabase: avisar-agendamento
//
// Chamada pelo gatilho do banco quando uma cliente marca ou desmarca pelo
// site, e pelo app no botão "Enviar um aviso de teste". Manda a notificação
// para os aparelhos inscritos em avisos_push.
//
// Não exige login no pedido do gatilho: ela só confirma no banco o que o
// pedido diz (o horário existe, é do site, mudou agora) e avisa uma vez só
// por horário. Chamá-la de fora com um id qualquer não faz nada.

import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { enviar } from './webpush.js';

const ASSUNTO = 'https://alentoostudio.com.br';
const FUSO = 'America/Sao_Paulo';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const resposta = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const primeiro = (nome?: string | null) => String(nome || '').trim().split(/\s+/)[0] || '';

/** "sáb, 29/11 às 14:00", no horário de Brasília. */
function quando(iso: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('pt-BR', {
    timeZone: FUSO, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${String(p.weekday).replace('.', '')}, ${p.day}/${p.month} às ${p.hour}:${p.minute}`;
}

/** "2026-11-29", no dia de Brasília — para abrir a agenda no dia certo. */
function diaLocal(iso: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(iso));
}

// deno-lint-ignore no-explicit-any
async function mandar(sb: any, inscricoes: any[], conteudo: Record<string, unknown>, chave: string) {
  const resultados = await Promise.all(inscricoes.map(async (i) => {
    try {
      const r = await enviar(i, conteudo, { chavePrivadaJwk: chave, assunto: ASSUNTO });
      if (r.status === 404 || r.status === 410) {
        await sb.from('avisos_push').delete().eq('id', i.id);        // aparelho desinstalou
      } else if (r.status < 300) {
        await sb.from('avisos_push').update({ ultimo_envio: new Date().toISOString() }).eq('id', i.id);
      }
      return { status: r.status, servico: new URL(i.endpoint).host, erro: r.texto || undefined };
    } catch (e) {
      return { status: 0, servico: new URL(i.endpoint).host, erro: String(e) };
    }
  }));
  const enviados = resultados.filter((r) => r.status >= 200 && r.status < 300).length;
  console.log(JSON.stringify({ tag: conteudo.tag, enviados, resultados }));
  return { enviados, aparelhos: inscricoes.length, resultados };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  // deno-lint-ignore no-explicit-any
  let pedido: any;
  try { pedido = await req.json(); } catch { return resposta({ erro: 'pedido inválido' }, 400); }

  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } });
  // A primeira chamada depois de um tempo parada às vezes falha ao ler a
  // chave. Um aviso de cliente nova não pode se perder por isso: tenta de novo.
  let chave = '';
  for (let tentativa = 0; tentativa < 3 && !chave; tentativa++) {
    const { data, error } = await sb.rpc('vapid_privada');
    if (data) chave = data;
    else {
      console.log(JSON.stringify({ tentativa, erro: error?.message }));
      await new Promise((r) => setTimeout(r, 400 * (tentativa + 1)));
    }
  }
  if (!chave) return resposta({ erro: 'chave de envio não configurada' }, 500);

  // ── Teste: o aparelho de quem pediu recebe um aviso de exemplo ──
  if (pedido.teste) {
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: u } = await sb.auth.getUser(token);
    if (!u?.user) return resposta({ erro: 'entre no app para testar' }, 401);
    const { data: inscricoes } = await sb.from('avisos_push').select('*').eq('user_id', u.user.id);
    return resposta(await mandar(sb, inscricoes || [], {
      titulo: 'Alento · aviso de teste',
      corpo: 'É assim que chega o aviso quando uma cliente marcar pelo site.',
      url: './index.html#/agenda', tag: `teste-${Date.now()}`,
    }, chave));
  }

  // ── Aviso de verdade, pedido pelo gatilho ──
  const { id, tipo } = pedido;
  if (!id || !['marcou', 'desmarcou'].includes(tipo)) return resposta({ erro: 'pedido inválido' }, 400);

  const { data: a } = await sb.from('agendamentos').select('*').eq('id', id).maybeSingle();
  if (!a) return resposta({ ok: false, motivo: 'horário não encontrado' });
  if (tipo === 'marcou' && (a.origem !== 'site' || a.status !== 'confirmado')) return resposta({ ok: false });
  if (tipo === 'desmarcou' && a.status !== 'cancelado') return resposta({ ok: false });
  const mudou = new Date(a.atualizado_em || a.criado_em).getTime();
  if (Date.now() - mudou > 30 * 60 * 1000) return resposta({ ok: false, motivo: 'mudança antiga' });

  // Um aviso por horário e tipo, mesmo que o pedido chegue duas vezes.
  const { error: repetido } = await sb.from('avisos_enviados').insert({ agendamento_id: id, tipo });
  if (repetido) return resposta({ ok: false, motivo: 'já avisado' });

  const { data: prof } = await sb.from('profissionais').select('nome').eq('id', a.profissional_id).maybeSingle();
  const com = prof ? ` · com ${primeiro(prof.nome)}` : '';
  const { data: inscricoes } = await sb.from('avisos_push').select('*')
    .or(`todas.eq.true,profissional_id.eq.${a.profissional_id}`);

  return resposta(await mandar(sb, inscricoes || [], {
    titulo: tipo === 'marcou' ? 'Nova cliente pelo site' : 'Cliente desmarcou pelo site',
    corpo: `${a.cliente_nome} · ${a.servico_nome}\n${quando(a.inicio)}${com}`,
    url: `./index.html#/agenda?dia=${diaLocal(a.inicio)}`,
    tag: `${id}:${tipo}`,
  }, chave));
});
