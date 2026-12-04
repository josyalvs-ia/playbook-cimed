-- ═══════════════════════════════════════════════════════════════════════════
-- ATUALIZAÇÃO DO BANCO
--
-- Foto e apresentação da equipe, e a conferência dos horários da cliente.
--
-- Rode este arquivo no SQL Editor do Supabase se o seu banco já foi criado
-- antes desta parte existir. Quem for criar o banco do zero não precisa: já
-- está tudo no schema.sql.
--
-- Como rodar: Supabase → SQL Editor → New query → cole tudo → Run.
-- Rodar duas vezes não faz mal.
-- ═══════════════════════════════════════════════════════════════════════════

-- A foto vai como data URL já reduzida pelo próprio app (256px, JPEG). Fica
-- na linha e não exige configurar armazenamento de arquivos no Supabase.
alter table public.profissionais add column if not exists foto text;
alter table public.profissionais add column if not exists bio  text;

-- Quem atende também aparece para a cliente: nome, foto e apresentação. Não
-- pode ser uma policy em `profissionais` — a policy libera a LINHA inteira, e
-- a linha carrega a comissão. A view entrega só as colunas de vitrine.
-- (a view é criada mais abaixo, junto da frase de cada profissional)


-- ── O horário que a cliente guardou ainda existe? ──────────────────────────
-- A página das clientes guardava o horário só no celular. Se ele fosse
-- cancelado do lado do studio, o cartão continuava lá e o botão de desmarcar
-- respondia "não consegui" para sempre, sem explicar nada.
--
-- Esta função devolve a situação de cada código que a cliente tem no aparelho.
-- Não abre nada: só responde sobre o horário de quem já tem o código dele.
create or replace function public.situacao_agendamentos(p_tokens uuid[])
returns table (codigo uuid, quando timestamptz, servico text, prof_nome text, situacao text)
language sql security definer set search_path = public stable as $$
  select a.token, a.inicio, a.servico_nome, split_part(p.nome, ' ', 1), a.status
    from agendamentos a
    join profissionais p on p.id = a.profissional_id
   where a.token = any(p_tokens)
$$;

revoke all on function public.situacao_agendamentos(uuid[]) from public;
grant execute on function public.situacao_agendamentos(uuid[]) to anon, authenticated;

-- ── Sincronização incremental ──────────────────────────────────────────────
-- O app recarregava TUDO do servidor a cada 45 segundos. Depois de um ano de
-- studio isso é mais de 1 MB baixado a cada volta, para descobrir que quase
-- nada mudou — era o que fazia a agenda travar no celular.
--
-- Com um carimbo de "mexido pela última vez em", o app passa a pedir só o que
-- mudou desde a última conferida. O gatilho existe porque `default now()` só
-- vale na criação: mudar o status de um agendamento não mexeria na coluna.
create or replace function public.marcar_atualizacao()
returns trigger language plpgsql as $$
begin
  new.atualizado_em := now();
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['profissionais','clientes','servicos','materiais','ficha_tecnica',
                           'estoque_mov','comandas','comanda_itens','caixa','config',
                           'horarios','bloqueios','agendamentos'] loop
    execute format(
      'alter table public.%I add column if not exists atualizado_em timestamptz not null default now()', t);
    execute format('create index if not exists idx_%s_atualizado on public.%I (atualizado_em)', t, t);
    execute format('drop trigger if exists %I_atualizado on public.%I', t, t);
    execute format(
      'create trigger %I_atualizado before update on public.%I
       for each row execute function public.marcar_atualizacao()', t, t);
  end loop;
end $$;

-- ── A frase que fecha o agendamento ────────────────────────────────────────
-- Existe uma frase do studio, que é a padrão, e cada profissional pode ter a
-- sua. Quem marca com a Julia lê a da Julia; sem frase própria, lê a do
-- studio. A frase do studio mora em `config`, junto do resto.
alter table public.profissionais add column if not exists recado text;

-- ── O WhatsApp de cada uma ─────────────────────────────────────────────────
-- Serviço de cabelo que se combina por mensagem vai para o zap de quem faz
-- cabelo; unha, para o de quem faz unha. Vazio, vale o número do studio.
alter table public.profissionais add column if not exists whatsapp text;

-- A view precisa ser recriada para passar a entregar as colunas novas.
drop view if exists public.equipe_publica;
create view public.equipe_publica
with (security_invoker = off) as
  select id, nome, apelido, funcao, foto, bio, recado, whatsapp
  from public.profissionais
  where ativo and atende;

grant select on public.equipe_publica to anon, authenticated;

-- ── Serviços que não se marcam sozinha ─────────────────────────────────────
-- Cor exige ver o cabelo antes: o mesmo "mechas" leva quatro horas num cabelo
-- e sete noutro, e um horário errado atrasa o dia inteiro. Estes serviços
-- continuam à vista na página — com preço e descrição —, mas em vez do
-- horário abrem um recado e o WhatsApp do studio.
--
-- A marcação inicial só acontece quando a coluna nasce. Rodar este arquivo de
-- novo não desfaz o que elas escolherem depois na tabela de preços.
do $$
declare nasceu boolean;
begin
  nasceu := not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'servicos'
       and column_name = 'agenda_online');

  alter table public.servicos add column if not exists agenda_online boolean not null default true;
  alter table public.servicos add column if not exists recado_agenda text;

  if nasceu then
    update public.servicos set agenda_online = false
     where id in ('cab-mechas', 'cab-morena', 'cab-correcao', 'cab-fantasia');
  end if;
end $$;

-- A trava de verdade é aqui: as duas funções são públicas, e recusar só na
-- tela deixaria o horário aberto para quem chamasse a função direto.
-- Dia intercalado (domingo sim, domingo não): uma data em que ela trabalha.
alter table horarios add column if not exists intercala_desde date;

create or replace function public.horarios_livres(p_servico_id text, p_data date)
returns table (quando timestamptz, prof_id uuid, prof_nome text)
language plpgsql stable security definer set search_path = public as $$
declare
  v_dur      int;
  v_tipo     text;
  v_passo    int := 15;    -- de quanto em quanto tempo um atendimento pode começar
  v_antecede int := 120;   -- minutos mínimos entre agora e o atendimento
  v_tz       text := public.fuso();
begin
  select greatest(15, round(coalesce(s.tempo, 1) * 60)::int), coalesce(s.profissional, 'unhas')
    into v_dur, v_tipo
    from servicos s
   where s.id = p_servico_id and s.ativo and coalesce(s.agenda_online, true);
  if v_dur is null then return; end if;
  if p_data < (now() at time zone v_tz)::date then return; end if;

  return query
  with gente as (
    select p.id, p.nome
    from profissionais p
    where p.ativo and p.atende
      and (v_tipo = 'ambos' or p.funcao = 'ambos' or p.funcao = v_tipo)
  ),
  candidatos as (
    select g.id, g.nome, h.pausa_inicio, h.pausa_fim,
           t::time as hora,
           (t at time zone v_tz) as ini
    from gente g
    join horarios h on h.profissional_id = g.id and h.ativo
                   and h.dia_semana = extract(dow from p_data)::int
                   -- Dia intercalado: só nas semanas em que ela trabalha.
                   and (h.intercala_desde is null or mod(abs(p_data - h.intercala_desde), 14) < 7)
    cross join lateral generate_series(
      (p_data + h.abre)::timestamp,
      (p_data + h.fecha)::timestamp - make_interval(mins => v_dur),
      make_interval(mins => v_passo)
    ) as t
  )
  select c.ini, c.id, split_part(c.nome, ' ', 1)
  from candidatos c
  where c.ini > now() + make_interval(mins => v_antecede)
    and not (c.pausa_inicio is not null and c.pausa_fim is not null
             and (c.hora, c.hora + make_interval(mins => v_dur))
                 overlaps (c.pausa_inicio, c.pausa_fim))
    and not exists (
      select 1 from agendamentos a
      where a.profissional_id = c.id
        and a.status in ('confirmado', 'concluido')
        and tstzrange(a.inicio, a.fim) && tstzrange(c.ini, c.ini + make_interval(mins => v_dur))
    )
    and not exists (
      select 1 from bloqueios b
      where (b.profissional_id is null or b.profissional_id = c.id)
        and tstzrange(b.inicio, b.fim) && tstzrange(c.ini, c.ini + make_interval(mins => v_dur))
    )
  order by c.ini, c.nome;
end $$;

create or replace function public.criar_agendamento(
  p_servico_id text, p_profissional_id uuid, p_inicio timestamptz,
  p_nome text, p_telefone text, p_observacoes text default null
) returns table (novo_id uuid, codigo uuid, quando timestamptz, prof_nome text, servico text)
language plpgsql security definer set search_path = public as $$
declare
  v_dur   int;
  v_nome  text;
  v_preco numeric;
  v_prof  text;
  v_id    uuid;
  v_token uuid;
  v_tel   text := regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g');
begin
  if length(trim(coalesce(p_nome, ''))) < 2 then
    raise exception 'Informe seu nome';
  end if;
  if length(v_tel) not between 10 and 13 then
    raise exception 'Informe um WhatsApp válido com DDD';
  end if;

  if (select count(*) from agendamentos a
      where a.cliente_telefone = v_tel and a.status = 'confirmado' and a.inicio > now()) >= 3 then
    raise exception 'Você já tem 3 horários marcados. Fale com o studio para marcar mais.';
  end if;

  select greatest(15, round(coalesce(s.tempo, 1) * 60)::int), s.nome, s.preco
    into v_dur, v_nome, v_preco
    from servicos s
   where s.id = p_servico_id and s.ativo and coalesce(s.agenda_online, true);
  if v_dur is null then
    raise exception 'Este serviço é marcado pelo WhatsApp. Fale com o studio.';
  end if;

  if not exists (
    select 1 from public.horarios_livres(p_servico_id, (p_inicio at time zone public.fuso())::date) h
    where h.quando = p_inicio and h.prof_id = p_profissional_id
  ) then
    raise exception 'Esse horário acabou de ser preenchido. Escolha outro, por favor.';
  end if;

  select split_part(p.nome, ' ', 1) into v_prof from profissionais p where p.id = p_profissional_id;

  insert into agendamentos (profissional_id, servico_id, servico_nome, cliente_nome,
                            cliente_telefone, inicio, duracao_min, valor, origem, observacoes)
  values (p_profissional_id, p_servico_id, v_nome, trim(p_nome), v_tel, p_inicio, v_dur,
          coalesce(v_preco, 0), 'site', nullif(trim(coalesce(p_observacoes, '')), ''))
  returning agendamentos.id, agendamentos.token into v_id, v_token;

  return query select v_id, v_token, p_inicio, v_prof, v_nome;
exception
  when exclusion_violation then
    raise exception 'Esse horário acabou de ser preenchido. Escolha outro, por favor.';
end $$;

-- ── Encaixe: um horário dentro de outro, de propósito ──────────────────────
-- Enquanto a cor da cliente processa, dá para cortar o cabelo de outra — é
-- assim que o dia rende. A trava contra choque recusava isso junto com o erro
-- de digitação, e as duas coisas não são a mesma: agora quem marca decide,
-- e o horário fica registrado como encaixe.
alter table public.agendamentos add column if not exists encaixe boolean not null default false;

alter table public.agendamentos drop constraint if exists agendamentos_sem_choque;
alter table public.agendamentos add constraint agendamentos_sem_choque
  exclude using gist (
    profissional_id with =,
    tstzrange(inicio, fim) with &&
  ) where (status in ('confirmado', 'concluido') and not encaixe);

-- ── Cliente fixa: o horário que se repete ──────────────────────────────────
-- Toda semana, a cada quinze ou a cada trinta dias. Os horários da série são
-- independentes — desmarcar um não derruba os outros —, mas carregam o mesmo
-- código para o studio poder desmarcar dali para a frente de uma vez.
alter table public.agendamentos add column if not exists serie_id uuid;
create index if not exists idx_agendamentos_serie on public.agendamentos (serie_id);

-- ── Vários serviços na mesma ida ───────────────────────────────────────────
-- Manicure e depois o corte, às vezes com as duas profissionais. Cada serviço
-- continua sendo um horário — é o que permite ocupar as duas agendas —, e o
-- código da visita é o que junta os três de volta na hora de fechar a comanda.
alter table public.agendamentos add column if not exists grupo_id uuid;
create index if not exists idx_agendamentos_grupo on public.agendamentos (grupo_id);

-- ── Pacote: a cliente paga dez sessões de uma vez ──────────────────────────
-- E vai usando ao longo dos meses. Sem isto, o atendimento de quem já tinha
-- pagado era lançado com desconto na mão, e ninguém sabia quantas faltavam.
--
-- Quantas já foram não é coluna: é a contagem dos itens de comanda que apontam
-- para o pacote — assim um atendimento excluído devolve a sessão sozinho.
create table if not exists public.pacotes (
  id            uuid primary key default gen_random_uuid(),
  cliente_id    uuid references public.clientes(id) on delete cascade,
  cliente_nome  text not null,
  servico_id    text references public.servicos(id) on delete set null,
  servico_nome  text not null,
  sessoes       int not null check (sessoes > 0),
  valor         numeric not null default 0,
  validade      date,
  observacoes   text,
  ativo         boolean not null default true,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists idx_pacotes_cliente on public.pacotes (cliente_id);
create index if not exists idx_pacotes_atualizado on public.pacotes (atualizado_em);

alter table public.comanda_itens add column if not exists pacote_id uuid
  references public.pacotes(id) on delete set null;
create index if not exists idx_itens_pacote on public.comanda_itens (pacote_id);

drop trigger if exists pacotes_atualizado on public.pacotes;
create trigger pacotes_atualizado before update on public.pacotes
  for each row execute function public.marcar_atualizacao();

alter table public.pacotes enable row level security;
drop policy if exists "equipe" on public.pacotes;
create policy "equipe" on public.pacotes for all to authenticated
  using (public.e_da_equipe()) with check (public.e_da_equipe());

-- ── Os próximos horários livres, sem entrar dia a dia ──────────────────────
-- "A cliente quer esmaltação em gel e eu tenho que entrar dia a dia na agenda
-- procurando um horário" — pedido da Julia. A conta de um dia já existe em
-- horarios_livres; esta função percorre os próximos dias e devolve as
-- primeiras vagas de cada um.
--
-- Poucas por dia, de vários dias: doze horários de amanhã respondem uma
-- pergunta que ninguém fez. O que se quer saber é QUANDO cabe.
create or replace function public.proximos_horarios(
  p_servico_id text,
  p_dias    int default 21,
  p_limite  int default 12,
  p_por_dia int default 4
) returns table (quando timestamptz, prof_id uuid, prof_nome text)
language plpgsql stable security definer set search_path = public as $$
declare
  v_hoje  date := (now() at time zone public.fuso())::date;
  v_i     int  := 0;
  v_n     int  := 0;
  v_dia   int;
  v_dur   int;
  v_ultimo timestamptz;
  r       record;
begin
  -- Espaçar as sugestões pela duração do serviço: 9h00 e 9h15 são a mesma
  -- oportunidade dita duas vezes. Quem procura quer opções diferentes.
  select greatest(15, round(coalesce(s.tempo, 1) * 60)::int) into v_dur
    from servicos s where s.id = p_servico_id;
  v_dur := coalesce(v_dur, 60);

  while v_i < least(greatest(p_dias, 1), 60) and v_n < p_limite loop
    v_dia := 0;
    v_ultimo := null;
    for r in
      select h.quando, h.prof_id, h.prof_nome
      from public.horarios_livres(p_servico_id, v_hoje + v_i) h
      order by h.quando
    loop
      if v_ultimo is not null and r.quando < v_ultimo + make_interval(mins => v_dur) then
        continue;
      end if;
      quando := r.quando; prof_id := r.prof_id; prof_nome := r.prof_nome;
      return next;
      v_ultimo := r.quando;
      v_n := v_n + 1;
      v_dia := v_dia + 1;
      exit when v_dia >= greatest(p_por_dia, 1) or v_n >= p_limite;
    end loop;
    v_i := v_i + 1;
  end loop;
end $$;

grant execute on function public.proximos_horarios(text, int, int, int) to anon, authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- A FICHA DA CLIENTE
-- ═══════════════════════════════════════════════════════════════════════════
-- "Poder abrir uma ficha pras clientes — que nem eu faço terapia capilar, daí
-- eu poder colocar anamnese, colocar foto da tricoscopia, o dia que fez a
-- tricoscopia; tanto de eu colocar coloração, a Júlia colocar o esmalte que a
-- cliente usou" — pedido da Laura.
--
-- Não confundir com `ficha_tecnica`, que é outra coisa: aquela é a receita de
-- insumos de um SERVIÇO (quanto de acetona uma manicure gasta). Esta é o
-- prontuário de uma CLIENTE — o que foi visto nela, o que foi usado, e o que
-- precisa ser lembrado na próxima vez.
--
-- Uma linha por anotação, não uma por cliente: a fórmula de coloração de
-- março não é a de setembro, e a graça da tricoscopia é justamente comparar
-- a foto de hoje com a de três meses atrás. Sobrescrever apagaria a evolução,
-- que é o que o tratamento inteiro quer mostrar.
create table if not exists fichas_cliente (
  id               uuid primary key default gen_random_uuid(),
  cliente_id       uuid not null references clientes(id) on delete cascade,
  comanda_id       uuid references comandas(id) on delete set null,
  profissional_id  uuid references profissionais(id) on delete set null,
  data             date not null default (now() at time zone public.fuso())::date,
  anamnese         text,   -- o que a cliente relata e o que foi observado
  tricoscopia      text,   -- o laudo da tricoscopia
  tricoscopia_em   date,   -- o dia em que a tricoscopia foi feita
  formula          text,   -- fórmula de coloração: base, tom, oxidante, tempo
  esmalte          text,   -- marca e cor que a cliente usou
  observacoes      text,
  -- As fotos ficam no Storage; aqui mora só o caminho de cada uma, com a
  -- legenda e o dia. jsonb e não tabela à parte porque foto sem ficha não
  -- existe, e assim a ficha chega inteira numa consulta só.
  fotos            jsonb not null default '[]'::jsonb,
  criado_em        timestamptz not null default now(),
  atualizado_em    timestamptz not null default now()
);
create index if not exists idx_fichas_cliente on fichas_cliente (cliente_id, data desc);
create index if not exists idx_fichas_comanda on fichas_cliente (comanda_id);
create index if not exists idx_fichas_atualizado on fichas_cliente (atualizado_em);

drop trigger if exists fichas_cliente_atualizado on fichas_cliente;
create trigger fichas_cliente_atualizado before update on fichas_cliente
  for each row execute function public.marcar_atualizacao();

alter table fichas_cliente enable row level security;
drop policy if exists "equipe" on fichas_cliente;
create policy "equipe" on fichas_cliente for all to authenticated
  using (public.e_da_equipe()) with check (public.e_da_equipe());

-- ── Onde as fotos ficam ────────────────────────────────────────────────────
-- Balde privado: foto de tricoscopia é dado de saúde da cliente, e não pode
-- ser um endereço que qualquer um abre. Quem está logada E é da equipe lê;
-- mais ninguém, nem com o link.
insert into storage.buckets (id, name, public)
values ('fichas', 'fichas', false)
on conflict (id) do nothing;

drop policy if exists "equipe le fichas" on storage.objects;
create policy "equipe le fichas" on storage.objects for select to authenticated
  using (bucket_id = 'fichas' and public.e_da_equipe());

drop policy if exists "equipe grava fichas" on storage.objects;
create policy "equipe grava fichas" on storage.objects for insert to authenticated
  with check (bucket_id = 'fichas' and public.e_da_equipe());

drop policy if exists "equipe apaga fichas" on storage.objects;
create policy "equipe apaga fichas" on storage.objects for delete to authenticated
  using (bucket_id = 'fichas' and public.e_da_equipe());

-- ═══════════════════════════════════════════════════════════════════════════
-- OS HORÁRIOS DA CLIENTE, PELO TELEFONE DELA
-- ═══════════════════════════════════════════════════════════════════════════
-- "Ela agenda e aí não consegue entrar lá no sistema e ver os dias que ela tá
-- agendada; e alguma cliente já teve problema pra fazer o cancelamento" —
-- Laura, repassando a Júlia.
--
-- A página das clientes guardava os horários no próprio aparelho. Quem
-- agendou pelo navegador de dentro do Instagram e depois abriu o site no
-- Safari não encontrava nada — o horário existia, o aparelho é que era outro.
-- E sem o código guardado não havia como desmarcar.
--
-- Agora ela se identifica com o que já digitou para marcar: telefone e
-- primeiro nome. Os dois precisam bater. Devolve só o que interessa a ela —
-- e nunca o nome completo, o telefone ou o histórico de ninguém.
-- `unaccent` não vem ligada em todo projeto, e ligar extensão a partir do app
-- não é possível. Esta troca à mão cobre o que aparece em nome brasileiro.
create or replace function public.sem_acento(p text)
returns text language sql immutable set search_path = pg_catalog, pg_temp as $$
  select translate(coalesce(p, ''),
    'áàâãäéèêëíìîïóòôõöúùûüçÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ',
    'aaaaaeeeeiiiiooooouuuucAAAAAEEEEIIIIOOOOOUUUUC')
$$;

create or replace function public.meus_agendamentos(p_telefone text, p_nome text)
returns table (codigo uuid, quando timestamptz, servico text, prof_nome text, duracao_min int)
language sql security definer set search_path = public, pg_temp stable as $$
  select a.token, a.inicio, a.servico_nome, split_part(p.nome, ' ', 1), a.duracao_min
    from agendamentos a
    join profissionais p on p.id = a.profissional_id
   where a.status = 'confirmado'
     and a.inicio > now()
     -- Só os dígitos: ela pode digitar com parênteses, com traço ou sem nada.
     -- Os últimos 8 bastam e evitam a briga do nono dígito e do DDD.
     and right(regexp_replace(coalesce(a.cliente_telefone, ''), '\D', '', 'g'), 8)
       = right(regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g'), 8)
     and length(regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g')) >= 10
     -- E o primeiro nome, sem acento e sem caixa: o telefone sozinho abriria a
     -- agenda de quem quer que seja para quem souber o número.
     and lower(public.sem_acento(split_part(trim(a.cliente_nome), ' ', 1)))
       = lower(public.sem_acento(split_part(trim(coalesce(p_nome, '')), ' ', 1)))
     and length(trim(coalesce(p_nome, ''))) >= 2
   order by a.inicio
$$;

revoke all on function public.meus_agendamentos(text, text) from public;
grant execute on function public.meus_agendamentos(text, text) to anon, authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- O PACOTE NA MÃO DE QUEM ATENDE
-- ═══════════════════════════════════════════════════════════════════════════
-- "A Laura precisa ter acesso 100% a editar os pacotes: ver o que tem, corrigir
-- quantas ainda faltam — nem sempre é esse número — e decidir se este
-- atendimento sai do pacote ou não." — Josy.
--
-- Quantas foram usadas é contado pelos itens de comanda. Mas há sessões que
-- aconteceram antes do sistema, ou anotadas no caderno, e a conta do app não
-- as vê. Em vez de inventar itens de comanda falsos para fechar o número, o
-- pacote guarda quantas foram usadas FORA do sistema. A conta vira:
-- usadas = itens de comanda + usadas_fora. Corrigir "faltam 5" é ajustar isso.
alter table pacotes add column if not exists usadas_fora int not null default 0
  check (usadas_fora >= 0);

-- A decisão por horário: sai do pacote, é cobrado à parte, ou o sistema decide
-- (nulo). E de qual pacote — o de terapia inclui a escova, então o pacote nem
-- sempre é o do serviço marcado.
alter table agendamentos add column if not exists usar_pacote boolean;
alter table agendamentos add column if not exists pacote_id uuid references pacotes(id) on delete set null;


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
