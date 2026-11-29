# Meu Caixa

Controle financeiro pessoal e do casal: lançamentos únicos, fixos e parcelados, saldo atual e previsto,
previsão de 12 meses, orçamento por categoria, análise com gráficos, meta compartilhada e calculadora
de juros compostos. Funciona offline e se instala no celular.

HTML, CSS e JavaScript puros, sem build.

## Onde ficam os dados

- **Privado**: no aparelho (IndexedDB). Se a sincronização estiver ligada (Ajustes), também na nuvem,
  numa área que só a sua conta enxerga.
- **Juntos**: na nuvem (Supabase, schema `meucaixa` dentro do projeto do FocoPro), visível só para os membros.
- As regras de acesso ficam no banco (RLS). A chave publicável em `nuvem.js` é pública por natureza.

## Publicar uma versão nova

1. Em `sw.js`, aumente `VERSAO`; em `app.js`, aumente `VERSAO_APP` para o mesmo número.
2. Suba os arquivos alterados no GitHub (Add file > Upload files) e clique em **Commit changes**.
3. Confira na Vercel (Deployments) que o último deploy ficou "Ready".
4. No celular: Ajustes > Atualizar agora.

`vercel.json` define regras de segurança do site (só scripts do próprio site, sem scripts embutidos no HTML).
Por isso todo script precisa estar num arquivo `.js` próprio, nunca dentro do `index.html`.

## Estrutura

- `inicio.js`: roda antes de tudo (botão de reparo e registro do modo offline).
- `logic.js`: regras e contas, sem tela. É o que mais tem teste.
- `db.js`: guarda e lê os dados (Privado no aparelho, Juntos na nuvem).
- `nuvem.js`: conversa com o Supabase (login e dados). `juntos.js`: o espaço compartilhado.
- `sync.js`: sincronização do Privado. `fatura.js`: leitura da fatura do cartão.
- `app.js`: telas. `styles.css`: visual. `sw.js` e `manifest.webmanifest`: parte instalável e offline.

## Testes

Ficam na pasta `testes` (não precisa subir no GitHub). Os caminhos dentro deles apontam para o
ambiente onde o Claude roda; para usar em outro lugar, ajuste os caminhos.

    node testes/logic.test.js
