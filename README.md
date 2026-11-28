# Alento — Studio de Beleza

Sistema de gestão do studio: atendimentos, clientes, estoque, caixa,
precificação e comissão. Feito na identidade visual da marca, funciona no
celular como aplicativo e continua funcionando quando a internet cai.

A cliente **marca o próprio horário** pela página pública, e o horário já fica
fechado na agenda. Não depende do Trinks.

---

## O que tem dentro

| Tela | Para quê |
|---|---|
| **Painel** | Quanto entrou hoje e no mês, o que falta comprar, quem sumiu, aniversariantes |
| **Agenda** | O dia de cada profissional em colunas; folga e férias; o horário vira comanda quando a cliente chega |
| **Atendimentos** | Comanda: cliente, serviços, pagamento. Ao fechar, cai no caixa e baixa o estoque |
| **Clientes** | Ficha, telefone, aniversário, alergias, histórico, ritmo de retorno e pacotes |
| **Estoque** | Os 176 insumos da planilha, saldo, mínimo, lista de compras e ficha técnica |
| **Caixa** | Entradas e saídas, para onde foi o dinheiro, quanto ficou com a maquininha, quantas pagaram à vista e quantas parcelaram |
| **Tabela de preços** | O catálogo oficial, editável — muda aqui, muda na comanda e na vitrine |
| **Precificação** | A planilha 2026 viva: mexeu numa premissa, a tabela toda recalcula |
| **Comissões** | Quanto cada uma produziu e quanto tem a receber |
| **Relatórios** | O mês inteiro: faturamento, taxa de retorno, ranking, resultado |
| **Vitrine** (`vitrine.html`) | Página pública com a tabela de valores e o agendamento da cliente |

---

## Instalação — 15 minutos, uma vez só

### 1. Criar o banco no Supabase

1. Entre em <https://supabase.com> e crie uma conta (o plano gratuito atende
   um studio com folga).
2. **New project**. Dê o nome `alento`, escolha uma senha para o banco
   (guarde) e a região **South America (São Paulo)**.
3. Espere uns 2 minutos até o projeto ficar pronto.

### 2. Criar as tabelas

1. No menu lateral, **SQL Editor** → **New query**.
2. Abra o arquivo [`db/schema.sql`](db/schema.sql) deste repositório, copie
   **tudo** e cole no editor.
3. Clique em **Run**. Deve aparecer *Success*.

> **Se o seu banco já existia antes de agosto de 2026**, rode também
> [`db/atualizar.sql`](db/atualizar.sql) do mesmo jeito. É o que acrescenta a
> foto e a apresentação de cada profissional, a conferência que tira do celular
> da cliente o horário já cancelado, e o carimbo de alteração que faz o app
> baixar só o que mudou em vez do banco inteiro a cada volta. É também o que
> marca quais serviços não se marcam sozinhos pelo site — cor exige ver o
> cabelo antes —, e o pacote de sessões que a cliente paga de uma vez e vai
> usando, a ficha da cliente (anamnese, tricoscopia com foto, fórmula de
> coloração, esmalte) e a busca que deixa a cliente achar os horários dela
> pelo telefone, de qualquer aparelho. Quem está criando o banco agora não
> precisa — já vem no `schema.sql`. Rodar duas vezes não faz mal: a escolha de
> quais serviços abrem no site é delas, e uma segunda rodada não desfaz.

> **As fotos da ficha** ficam num balde privado do Supabase Storage chamado
> `fichas`, criado pelo próprio SQL. Privado de propósito: foto de tricoscopia
> é dado de saúde da cliente, e o endereço dela não pode ser um link que
> qualquer um abre. Só quem está logada como profissional ativa enxerga.

### 3. Pegar a URL e a chave pública

O Supabase mudou o menu em 2025, então os dois dados ficam em páginas
diferentes. Comece clicando na engrenagem **Settings**, no fim da barra
lateral esquerda.

**A chave** — em **Settings → API Keys**:

- Nos projetos novos, aparece **Publishable key**, começando com
  `sb_publishable_...`. É essa.
- Nos projetos mais antigos, aparece **anon** **public**, uma chave longa
  começando com `eyJ...`. Também serve. Se ela não estiver na primeira aba,
  procure a aba **Legacy API keys**.
- **Não use** a `service_role` nem a `sb_secret_...`. Essas são secretas e
  não podem sair do servidor. O app recusa se você colar uma delas.

**A URL** — o jeito mais rápido é **olhar a barra de endereço do navegador**.
Estando dentro do projeto, o endereço tem esta forma:

```
supabase.com/dashboard/project/SEU-CODIGO/settings/general
                               └────┬────┘
```

Esse pedaço do meio é o código do seu projeto. A URL é ele seguido de
`.supabase.co`:

```
https://SEU-CODIGO.supabase.co
```

Se preferir achar pelo menu, está em **Settings → Data API**, campo
**Project URL** (no painel em português: **Configurações → API de dados**).

> Nota: o painel do Supabase pode estar traduzido. **Chaves de API** é a
> página das chaves e **API de dados** é onde fica a Project URL.

> A chave pública é pública por natureza — ela não dá acesso a nada sozinha.
> Quem protege os dados é o login e as regras de acesso criadas pelo
> `schema.sql`. Sem estar logada, ninguém lê nada — exceto a tabela de
> preços, que é pública de propósito, para a vitrine funcionar.

### 4. Ligar o app

Duas opções:

**a) Deixar pronto para todo mundo** — edite [`config.js`](config.js), cole a
URL e a chave, e faça o commit. Aí qualquer aparelho já abre conectado.
É o caminho mais prático quando as duas vão usar em vários aparelhos.

**b) Não comitar nada** — deixe o `config.js` como está. Na primeira abertura,
o app pergunta a URL e a chave e guarda no próprio aparelho. Precisa repetir
em cada celular.

### 5. Fechar o auto-cadastro

**Faça isso antes de convidar alguém.** Em **Authentication → Sign In /
Providers → Email**, desligue **Allow new users to sign up**.

Sem isso, qualquer pessoa que descubra o endereço do projeto pode criar uma
conta sozinha. O banco já barra essas contas (veja *Como o acesso é
protegido*, abaixo), mas fechar o cadastro é a primeira porta e não custa
nada.

### 6. Criar os acessos da Laura e da Julia

No Supabase: **Authentication → Users → Add user → Send invitation**.

Convide os dois e-mails. Cada uma recebe o convite, define a senha e entra.
O cadastro da profissional aparece sozinho no sistema no primeiro login —
depois é só ajustar função e percentual de comissão em **Ajustes → Equipe**.

> Se alguém aparecer com a tela **"Acesso não liberado"**, é porque a conta
> existe mas não está marcada como profissional ativa. Quem já está dentro
> resolve em **Ajustes → Equipe**, marcando *Pode usar o sistema*.

### 7. Primeira abertura

Ao entrar pela primeira vez, o app oferece instalar os dados iniciais:

- **30 serviços + 3 adicionais** da tabela oficial de valores
- **176 insumos** da planilha, com preço de referência
- as **premissas de precificação** (aluguel, água/luz, contador, taxas,
  margem)

Aceite. Depois é só ir ajustando.

---

## Publicar na internet

O app é estático — não precisa de servidor nem de build. Está publicado no
GitHub Pages, servido pela branch de trabalho, com domínio próprio.

- **App da equipe:** `alentoostudio.com.br/`
- **Página pública:** `alentoostudio.com.br/vitrine.html`

O domínio é ligado pelo arquivo `CNAME` na raiz do repositório. Os registros no
registro.br (zona DNS, modo avançado) são quatro `A` para
`185.199.108–111.153` no nome vazio, e um `CNAME` de `www` para
`josyalvs-ia.github.io.` — com o ponto final.

O link que você manda para as clientes é o da **vitrine**. O `index.html` pede
login e é só para vocês duas.

### Instalar como aplicativo no celular

- **Android/Chrome:** abrir o link → menu **⋮** → *Instalar aplicativo*
- **iPhone/Safari:** abrir o link → botão de compartilhar → *Adicionar à
  Tela de Início*

Vira um ícone igual a qualquer app, abre em tela cheia e funciona offline.

---

## Como o acesso é protegido

O endereço do projeto e a chave publicável ficam no `config.js`, que vai para
o repositório. Isso é normal: em qualquer aplicativo web que usa Supabase,
esses dois valores precisam estar no navegador de quem abre a página. Eles não
dão acesso a nada sozinhos.

A proteção real está no banco:

1. **Sem login, ninguém lê nada** — a única exceção é a tabela de preços e os
   dados de contato do studio, que são públicos de propósito para a vitrine
   funcionar.
2. **Estar logada não basta.** Só enxerga o studio quem estiver cadastrada em
   `profissionais` com acesso ativo. Uma conta criada por um estranho entra
   **inativa** e não lê absolutamente nada — nem clientes, nem caixa, nem
   agenda. Ela vê apenas a tela "Acesso não liberado".
3. **Entra como ativa** quem foi convidada pelo painel do Supabase, e quem
   instalou o sistema. Mais ninguém.
4. **Você pode revogar** o acesso de alguém a qualquer momento em
   **Ajustes → Equipe**, sem apagar o histórico de atendimentos dela.

O que nunca pode sair do painel do Supabase é a chave **secreta**
(`sb_secret_...` / `service_role`). Essa ignora todas as regras acima. O app
inclusive se recusa a aceitá-la, caso alguém cole por engano.

---

## Como o dinheiro é calculado

**Piso técnico de um serviço:**

```
custo direto = material + custo fixo por atendimento + (horas × valor da sua hora)
piso         = custo direto ÷ (1 − taxa de cartão − imposto − margem)
```

A divisão é o ponto: imposto, taxa e margem incidem sobre o **preço final**,
não sobre o custo. Multiplicar o custo por 1,2 é o erro clássico que come a
margem inteira.

Com as premissas da planilha (custo fixo R$ 1.530/mês ÷ 120 atendimentos =
R$ 12,75 por atendimento; R$ 25/hora; imposto 6%; taxa média 1,082%;
margem 20%), **13 dos 30 serviços da tabela oficial estão abaixo do piso** —
a manicure a R$ 45 tem piso de R$ 64,80, por exemplo.

Isso não quer dizer "aumente tudo amanhã". Quer dizer que esses serviços
estão sendo sustentados pelos outros. Em **Precificação** dá para mexer em
cada premissa e ver o efeito na hora.

> As premissas vieram da planilha e são **hipóteses**. Confirme a alíquota
> real com o contador e ajuste as taxas com o extrato da maquininha.

---

## Pacotes

Há duas metades, e elas se encontram na comanda.

**O catálogo** — os pacotes que o studio vende — fica em **Tabela de preços →
Pacotes**: nome, qual serviço cada sessão consome, quantas sessões e o valor
total. A tela mostra o preço por sessão e quanto isso economiza em relação ao
avulso, que é a conta que se faz de cabeça no balcão. Eles aparecem na página
das clientes, no destaque de Combos.

A lista mora dentro da configuração do studio, **não numa tabela nova** — de
propósito. É o que permite criar um pacote numa terça à noite sem ninguém rodar
SQL no Supabase. Sem nada salvo, valem os cinco que a Laura montou, que estão
no arquivo `js/data/servicos.js`.

**O pacote de uma cliente** — o que ela comprou — é a outra metade, descrita
abaixo.

## Pacote de sessões

A cliente fecha dez tratamentos de uma vez, paga na hora e vai usando ao longo
dos meses. Sem isso, o atendimento de quem já pagou era lançado com desconto na
mão — e ninguém sabia quantas sessões ainda faltavam.

O pacote é cadastrado na ficha da cliente (**Clientes → a cliente → Pacotes →
Novo pacote**): qual serviço, quantas sessões, quanto ela pagou e até quando
vale. O pagamento entra no caixa na hora, e dá para desmarcar isso quando o
pacote foi fechado antes — lançar de novo inventaria uma receita que não houve.

Daí em diante, cada atendimento daquele serviço **abre com valor zero** e uma
etiqueta de pacote na comanda. Dá para voltar atrás em qualquer linha ("cobrar
à parte") e o preço da tabela volta.

Quantas já foram não é um número guardado em lugar nenhum: é a contagem dos
itens de comanda que apontam para o pacote. Assim, atendimento excluído devolve
a sessão sozinho, e a conta nunca fica devendo explicação.

A **comissão segue o trabalho, não o pagamento**: a sessão vale o preço de
tabela para quem atendeu, mesmo com a cliente pagando zero naquele dia. Quem
faz a última sessão de um pacote vendido em janeiro não trabalha de graça.

## Achar horário sem entrar dia a dia

"A cliente quer esmaltação em gel e eu tenho que entrar dia a dia na agenda
procurando um horário." O sistema já sabe o expediente de cada uma, as folgas e
o que está marcado — procurar isso na mão é trabalho que a máquina faz melhor.

Nas duas pontas:

- **No app**, dentro de "Marcar horário": escolhida a profissional e a duração,
  o botão **Procurar horário livre** lista as próximas vagas agrupadas por dia.
  Tocar numa preenche o dia e a hora. A conta é local, com o que já está no
  aparelho — funciona sem internet e responde na hora, com a cliente ao
  telefone.
- **Na página das clientes**, a tira de dias começa com **"os próximos"**, já
  escolhida: ela toca no serviço e vê quando cabe, em vez de caçar dia a dia.
  Quem quer um dia específico continua tocando no dia.

As sugestões saem espaçadas pela duração do serviço e no máximo três por dia:
9h00 e 9h15 são a mesma oportunidade dita duas vezes, e doze horários de amanhã
respondem uma pergunta que ninguém fez.

## Depois de finalizado, ainda dá para corrigir

A forma de pagamento se erra com facilidade — é o último toque de um
atendimento corrido. Terminado o atendimento, a agenda não tinha mais caminho
de volta para o dinheiro: o cartão do horário só dizia "concluído".

Agora, quando "Cliente chegou" vira comanda, o horário guarda **em qual
atendimento virou**. O cartão do horário concluído mostra como foi pago e por
quanto, e oferece dois caminhos: **Corrigir o horário** (dia, hora, serviço) e
**Abrir o atendimento** — onde se troca a forma de pagamento, o valor ou os
itens, sem reabrir a comanda nem mexer duas vezes no caixa.

Horários concluídos antes deste elo existir são encontrados pela cliente no
mesmo dia. Não é perfeito, mas é melhor do que deixar quem atendeu sem caminho.

## Cortesia

A irmã, a amiga, a cliente que ganhou o retoque. Em **Formas de pagamento**, a
opção **Cortesia**: o total a cobrar vai a zero, a comanda fecha normalmente, os
materiais saem do estoque — porque saíram mesmo — e **nada entra no caixa**.
Dinheiro que não entrou não é entrada de R$ 0,00; é entrada nenhuma.

O serviço continua valendo o preço de tabela na comanda: é o que a cliente
ganhou, e é o que o relatório precisa saber. E cortesia não gera comissão — não
há o que dividir de um dinheiro que não entrou. O atendimento continua no
histórico da cliente e no tempo de cadeira do dia.

Comanda que já estava paga e vira cortesia tem a entrada antiga removida do
caixa.

## Baixa automática de estoque

A planilha trazia os preços dos insumos, mas não quanto de cada um sai por
atendimento. Por isso a **ficha técnica** começa vazia.

Em **Estoque → Ficha técnica**, escolha um serviço e diga quanto de cada
insumo ele consome. A partir daí, fechar a comanda desconta sozinho — e o
custo do serviço passa a ser o custo real da ficha, não uma estimativa.

Comece pelos 5 serviços que vocês mais fazem. O resto vem com o tempo.

**Dá para desligar.** Em **Ajustes → O studio**, a chave *"Dar baixa no estoque
ao fechar a comanda"*. Enquanto a ficha técnica não estiver afinada, ela tira da
prateleira o que não saiu — e a lista de compras manda repor produto que nem
acabou. Estoque errado atrapalha mais do que estoque nenhum: quem confere a olho
pelo menos não é enganada. Desligada, o saldo só muda por
**Estoque → Movimentar**.

---

## Aviso no celular quando a cliente marca pelo site

Cada pessoa ativa no próprio celular, pelo sininho do app: **Ativar aviso no
celular**, escolhendo *só os meus horários* ou *todo o studio*. Quando uma
cliente marca ou desmarca pelo site, o aviso chega na tela bloqueada, mesmo
com o app fechado. Tocar nele abre a agenda no dia do horário.

- **iPhone:** só funciona com o app instalado na Tela de Início (Safari →
  Compartilhar → Adicionar à Tela de Início), iOS 16.4 ou mais novo. Regra da Apple.
- **Como funciona:** o gatilho `agendamentos_aviso` chama a função do Supabase
  `avisar-agendamento` (código em `db/funcoes/avisar-agendamento/`), que manda
  o aviso por Web Push. A chave privada fica no cofre do banco (Vault), com o
  nome `vapid_privada`; a pública está em `js/avisos.js`.
- **Sem custo e sem conta extra:** usa o serviço de notificação do próprio
  celular (Apple ou Google). WhatsApp e e-mail exigiriam serviço pago ou conta
  de terceiros.

## Agendamento

A cliente escolhe o serviço, o dia e a hora. O sistema mostra **só o que está
realmente livre**: cruza o horário de funcionamento de cada profissional, o
tempo que aquele serviço leva, os atendimentos já marcados e as folgas.

Quem faz o serviço é deduzido do próprio serviço — "Escova longo" é da Laura,
"Manicure" é da Julia. A cliente não precisa saber disso.

Três coisas que o banco resolve e o navegador não conseguiria:

1. **Duas clientes no mesmo horário.** Uma restrição de exclusão no Postgres
   recusa a segunda, mesmo que os cliques sejam simultâneos.
2. **A agenda não é pública.** A página da cliente nunca lê a tabela de
   agendamentos — seria expor nome e telefone de todo mundo. Ela conversa com
   três funções que devolvem só o necessário.
3. **Horário que sumiu enquanto ela decidia.** A validação é refeita no
   servidor no momento de marcar, não na hora de listar.

Configure o horário de funcionamento em **Ajustes → Horário de funcionamento**.
Dia sem horário cadastrado é dia fechado. Folga e férias entram em
**Agenda → Folga**.

### Lembrete de horário

Mandar mensagem sozinho exige a API oficial do WhatsApp, que é paga. O que o
sistema faz é o caminho mais curto sem isso: cada horário na agenda tem um
botão que **abre o WhatsApp com a mensagem já escrita**, com nome, serviço,
dia e hora. Um toque em vez de automático.

---

## Quando algo não sobe

O sistema é local-first: a tela grava primeiro no aparelho e sobe depois. Isso
deixa tudo instantâneo mesmo com o wi-fi do salão, mas cria uma pergunta que o
sistema precisa responder sozinho — **o que fazer com o que ainda não subiu?**

As regras, todas com teste:

- **O que não subiu continua na tela.** A carga completa troca a coleção pela do
  servidor; a fila é reaplicada por cima. Foi assim que os pacotes da Laura
  sumiram: cadastrados, guardados, e invisíveis no instante seguinte.
- **Nada é apagado por uma lista velha.** Duas drenagens não rodam ao mesmo
  tempo, e o que entra na fila durante uma subida não é sobrescrito por ela.
- **Apagar cancela a subida pendente.** Sem isso, a fila recriava no servidor,
  minutos depois, o que tinha acabado de ser excluído.
- **Recarga que não trouxe nada não carimba "conferido".** Carimbar levaria a
  conferida seguinte a pular a janela inteira em que a outra pessoa trabalhou.
- **A fila cabe no aparelho.** Se a memória encher, o cache é sacrificado para a
  fila caber — e, se nem assim, aparece um aviso em vez do silêncio.
- **Dá para ver e descartar o que travou.** O rodapé mostra "N não subiram — ver
  motivo"; o painel lista cada um pelo nome e oferece descartar, para uma linha
  que o banco nunca vai aceitar não travar tudo para sempre.

## Quando a internet cai

O app continua funcionando: as telas leem de uma cópia local e o que você
salvar entra numa fila. Assim que o sinal volta, tudo sobe sozinho. O rodapé
da lateral mostra o estado (`Sincronizado`, `3 para sincronizar`, `Offline`).

Nada se perde por causa do wi-fi do salão.

---

## Backup

**Ajustes → Baixar backup** gera um `.json` com tudo. Guarde uma cópia por
mês em algum lugar fora do computador. O Supabase também tem backup próprio,
mas uma cópia sua não custa nada.

---

## Estrutura dos arquivos

```
├── index.html            app da equipe (login)
├── vitrine.html          página pública com a tabela de valores
├── guia-dominio.html     passo a passo para comprar o domínio (abre e imprime)
├── apresentacao-marca.html  o manual da marca, em 14 telas
├── config.js             URL e chave do Supabase
├── manifest.webmanifest  faz virar aplicativo no celular
├── sw.js                 service worker (funciona offline)
├── db/schema.sql         estrutura do banco — cole no Supabase
├── db/atualizar.sql      o que mudou desde a primeira versão (bancos antigos)
├── css/app.css           identidade visual da marca
├── assets/               logo, selo e ícones
└── js/
    ├── app.js            navegação e login
    ├── db.js             dados: cache local, fila offline, sincronização
    ├── pricing.js        motor de precificação
    ├── metricas.js       indicadores do negócio
    ├── seed.js           carga inicial
    ├── data/             tabela oficial, 176 insumos, premissas
    └── views/            uma tela por arquivo

cimed/index.html          página antiga que já existia neste repositório,
                          guardada aqui para não se perder. Não faz parte do
                          Alento e pode ser apagada quando você quiser.
```

---

## Identidade visual

Direto do manual da marca:

| | |
|---|---|
| `#E8DFC4` | creme — texto e destaques |
| `#1D1D1B` | preto — relevo do logo |
| `#4A5236` | verde claro — superfícies |
| `#2E3322` | verde — fundo |

Tipografia: **Playfair Display** para os títulos (o serifado do wordmark) e
**Jost** para a interface (o sem serifa das legendas em caixa alta). A
estrela de 4 pontas é o elemento gráfico recorrente, e o pattern de estrelas
aparece de fundo em todas as telas.

O `assets/marca.svg` é uma reconstrução em SVG do logo. Se você tiver o
arquivo vetorial original do designer, substitua o arquivo mantendo o nome —
o app inteiro passa a usar o original.
