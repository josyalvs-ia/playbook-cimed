-- ═══════════════════════════════════════════════════════════════════════════
-- AVISO NO CELULAR QUANDO A CLIENTE MARCA OU DESMARCA PELO SITE
--
-- "Ter alguma notificação de fato no nosso telefone... algo que a gente possa
-- ver sem entrar no app" — Laura.
--
-- Cada aparelho que ativa o aviso guarda aqui a sua inscrição de push. Quando
-- a cliente marca pelo site (ou desmarca pelo código dela), o gatilho chama a
-- função avisar-agendamento, que manda a notificação para a profissional do
-- horário e para quem escolheu receber de todo o studio.
--
-- A chave privada do VAPID mora no cofre do banco (Vault), com o nome
-- 'vapid_privada'. Não está neste arquivo, de propósito.
-- ═══════════════════════════════════════════════════════════════════════════

create extension if not exists pg_net with schema extensions;

create table if not exists public.avisos_push (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  profissional_id uuid references public.profissionais(id) on delete cascade,
  endpoint        text not null unique,
  p256dh          text not null,
  auth            text not null,
  todas           boolean not null default false,   -- recebe de todo o studio
  aparelho        text,
  criado_em       timestamptz not null default now(),
  ultimo_envio    timestamptz
);
alter table public.avisos_push enable row level security;
drop policy if exists avisos_push_meus on public.avisos_push;
create policy avisos_push_meus on public.avisos_push
  for select to authenticated using (user_id = auth.uid());
-- Escrita só pelas funções abaixo.

-- Um aviso por horário e por tipo: o gatilho pode disparar de novo, a função
-- pode ser chamada de fora — a cliente não recebe a equipe em dobro.
create table if not exists public.avisos_enviados (
  agendamento_id uuid not null,
  tipo           text not null,
  enviado_em     timestamptz not null default now(),
  primary key (agendamento_id, tipo)
);
alter table public.avisos_enviados enable row level security;   -- só a função lê e grava

create or replace function public.inscrever_aviso(
  p_endpoint text, p_p256dh text, p_auth text, p_todas boolean, p_aparelho text default null
) returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.e_da_equipe() then
    raise exception 'Só a equipe do studio recebe avisos';
  end if;
  -- O mesmo aparelho pode ter sido de outra pessoa: a inscrição passa a ser de quem ativou agora.
  delete from public.avisos_push where endpoint = p_endpoint;
  insert into public.avisos_push (user_id, profissional_id, endpoint, p256dh, auth, todas, aparelho)
  values (auth.uid(),
          (select id from public.profissionais where user_id = auth.uid()),
          p_endpoint, p_p256dh, p_auth, coalesce(p_todas, false), left(p_aparelho, 160));
end $$;

create or replace function public.cancelar_aviso(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from public.avisos_push where endpoint = p_endpoint and user_id = auth.uid();
$$;

revoke all on function public.inscrever_aviso(text, text, text, boolean, text) from public, anon;
revoke all on function public.cancelar_aviso(text) from public, anon;
grant execute on function public.inscrever_aviso(text, text, text, boolean, text) to authenticated;
grant execute on function public.cancelar_aviso(text) to authenticated;

-- A chave privada, só para a função do servidor.
create or replace function public.vapid_privada()
returns text language sql stable security definer set search_path = public as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'vapid_privada' limit 1;
$$;
revoke all on function public.vapid_privada() from public, anon, authenticated;
grant execute on function public.vapid_privada() to service_role;

-- O gatilho. O pedido sai pela fila do pg_net, depois de a gravação terminar:
-- se o aviso falhar, a cliente marca do mesmo jeito.
create or replace function public.chamar_aviso()
returns trigger language plpgsql security definer set search_path = public, extensions as $$
declare
  v_tipo text;
begin
  -- A cliente no site nunca está logada; a equipe no app, sempre. É isso que
  -- separa "marcou pelo site" de um horário que a equipe lançou — mais firme
  -- do que confiar só na coluna origem, que nasce 'site' por padrão.
  if auth.uid() is not null then
    return new;
  end if;
  if tg_op = 'INSERT' and new.origem = 'site' and new.status = 'confirmado' then
    v_tipo := 'marcou';
  elsif tg_op = 'UPDATE' and old.status = 'confirmado' and new.status = 'cancelado' then
    v_tipo := 'desmarcou';
  else
    return new;
  end if;
  begin
    perform net.http_post(
      url := 'https://nwlstgqvfwjsybmvcnyj.supabase.co/functions/v1/avisar-agendamento',
      body := jsonb_build_object('id', new.id, 'tipo', v_tipo),
      headers := jsonb_build_object('Content-Type', 'application/json'),
      timeout_milliseconds := 8000);
  exception when others then
    null;   -- aviso nunca impede a cliente de marcar
  end;
  return new;
end $$;

-- Função de gatilho: ninguém chama pela internet.
revoke all on function public.chamar_aviso() from public, anon, authenticated;

drop trigger if exists agendamentos_aviso on public.agendamentos;
create trigger agendamentos_aviso
  after insert or update of status on public.agendamentos
  for each row execute function public.chamar_aviso();
