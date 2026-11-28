// ═══════════════════════════════════════════════════════════════════════════
// AVISO NO CELULAR (Web Push)
//
// "Quando houver um agendamento pelo site pelas clientes, ter alguma
// notificação de fato no nosso telefone... algo que a gente possa ver sem
// entrar no app" — Laura.
//
// O aparelho se inscreve no serviço de push do próprio sistema (Apple, Google,
// Mozilla) e guarda a inscrição em avisos_push. Quando a cliente marca ou
// desmarca pelo site, o banco chama a função avisar-agendamento, que manda o
// aviso. Chega com o app fechado, na tela bloqueada, como uma mensagem.
//
// No iPhone só funciona com o app instalado na Tela de Início (iOS 16.4+): é
// regra da Apple, não do Alento.
// ═══════════════════════════════════════════════════════════════════════════

import * as db from './db.js';

// Chave pública do VAPID. A privada fica no cofre do banco.
const VAPID_PUBLICA = 'BCaaIQYqJJgppOk3JahA-P-m0-pLbtgB7gnkDYlVY20tO6I7zV0e86dPJD4X2xGevMzUCa1FvaJfaO4axaQcyQY';
const MARCA = 'alento.push';

const ler = () => { try { return JSON.parse(localStorage.getItem(MARCA)) || null; } catch { return null; } };
const gravar = (v) => { try { v ? localStorage.setItem(MARCA, JSON.stringify(v)) : localStorage.removeItem(MARCA); } catch {} };

export const ehIphone = () => /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const instalado = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
export const suporta = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** O que este aparelho sabe de si: { todas } quando inscrito, ou null. */
export const marcado = () => ler();

function chaveBytes(b64) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function inscricaoAtual() {
  if (!suporta()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

/**
 * Situação deste aparelho, para a tela escolher o que mostrar:
 * 'precisa-instalar' | 'indisponivel' | 'bloqueado' | 'ativo' | 'inativo'.
 */
export async function situacao() {
  if (!suporta()) return ehIphone() && !instalado() ? 'precisa-instalar' : 'indisponivel';
  if (Notification.permission === 'denied') return 'bloqueado';
  const s = await inscricaoAtual().catch(() => null);
  if (s && Notification.permission === 'granted') return 'ativo';
  if (!s) gravar(null);
  return 'inativo';
}

/** Ativa os avisos neste aparelho. Precisa vir de um toque (regra do iPhone). */
export async function ativar(todas) {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'bloqueado' : 'sem-permissao');
  const reg = await navigator.serviceWorker.ready;
  let s = await reg.pushManager.getSubscription();
  if (!s) {
    s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chaveBytes(VAPID_PUBLICA) });
  }
  const j = s.toJSON();
  const { error } = await db.cliente.rpc('inscrever_aviso', {
    p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth,
    p_todas: !!todas, p_aparelho: navigator.userAgent.slice(0, 160),
  });
  if (error) throw error;
  gravar({ todas: !!todas, desde: new Date().toISOString() });
}

export async function desativar() {
  const s = await inscricaoAtual().catch(() => null);
  if (s) {
    await db.cliente.rpc('cancelar_aviso', { p_endpoint: s.endpoint }).catch(() => {});
    await s.unsubscribe().catch(() => {});
  }
  gravar(null);
}

/** Pede ao servidor um aviso de exemplo para os aparelhos de quem está logada. */
export async function testar() {
  const { data, error } = await db.cliente.functions.invoke('avisar-agendamento', { body: { teste: true } });
  if (error) throw error;
  return data || {};
}
