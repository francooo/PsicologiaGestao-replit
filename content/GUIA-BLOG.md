# Guia do blog ConsultaPsi: publicação automática semanal

Este guia é a instrução completa da tarefa agendada que escreve e publica um artigo por semana em
https://site.useconsultapsi.com.br/blog. Ele fica fora de `content/blog/` de propósito: o gerador do
blog lê todo `.md` daquela pasta como artigo.

## O que fazer a cada execução

1. Leia todos os artigos de `content/blog/*.md` (título, categoria, data e corpo). Eles mostram o tom,
   a estrutura e o que já foi publicado.
2. Escolha **um** tema novo, seguindo "Como escolher o tema" abaixo.
3. Escreva `content/blog/<slug>.md` seguindo "Formato" e "Regras de conteúdo".
4. Rode `npm ci` (se `node_modules` não existir) e depois `npm run blog:check -- <slug> --online`.
   - Se reprovar, corrija o artigo e rode de novo. Até 3 tentativas.
   - "Não consegui confirmar o link": troque por outra página oficial que abra, ou tire o link e cite a
     lei só pelo número e ano. Nunca publique um link que o verificador não abriu.
   - Se ainda reprovar, **apague o arquivo, não publique nada** e termine relatando os motivos.
5. Rode `npm run blog:build`. Ele gera `site-vendas/blog/`, o feed e o `site-vendas/sitemap.xml`.
6. Commit só destes caminhos: `content/blog/<slug>.md` e `site-vendas/` (blog, feed e sitemap).
   Mensagem: `Blog: <título do artigo>`. Push direto na `main`. A Vercel publica o site de vendas sozinha.
7. Termine com um resumo curto: título, categoria, link
   `https://site.useconsultapsi.com.br/blog/<slug>` e as fontes citadas.

Não mexa em nenhum outro arquivo do repositório. Não rode `db:push`, `esbuild` nem nada do sistema.

## Como escolher o tema

- **Alterne as categorias.** Se o último artigo publicado (pela `date`) foi `pacientes`, escreva para
  `psicologas`, e vice-versa. Hoje há mais artigos para pacientes; mantenha a alternância.
- **Não repita tema.** O novo artigo precisa responder a uma pergunta que nenhum artigo existente
  responde. Ângulo novo sobre assunto vizinho é aceito (ex.: já existe "quando fazer terapia"; "primeira
  sessão: o que esperar" é outro tema).
- **Pense no que as pessoas buscam no Google**, com perguntas reais e diretas.
  - Para pacientes: dúvidas antes e durante a terapia, tipos de atendimento, direitos, como funciona
    terapia online, terapia para crianças e adolescentes, como falar com a família sobre terapia,
    terapia pelo plano de saúde, recibo para imposto de renda.
  - Para psicólogas: gestão do consultório, prontuário e registro documental (Resolução CFP 01/2009 e
    06/2019), sigilo e LGPD, atendimento online (Resolução CFP 11/2018), recibos e Receita Saúde,
    precificação, agenda, faltas, comunicação com pacientes, divulgação ética (Código de Ética).
- Evite temas que exigem opinião clínica (técnicas para um transtorno específico, como tratar X).

## Formato

```
---
title: <até 70 caracteres, pergunta ou promessa clara de conteúdo, sem exagero>
description: <entre 70 e 155 caracteres, resume o que a pessoa vai aprender>
date: <data de hoje, AAAA-MM-DD, fuso de São Paulo>
category: pacientes | psicologas
slug: <igual ao nome do arquivo, minúsculas e hífens, sem acento>
draft: false
---
```

- Corpo entre **800 e 1.300 palavras** (o verificador aceita de 700 a 1.600).
- Começa com 1 ou 2 parágrafos curtos, sem título, dizendo o problema e o que o artigo responde.
- De 4 a 7 subtítulos `##`. Pode usar `###` dentro. Nunca `#`.
- Listas com marcador quando ajudar a ler. Negrito só nos termos-chave.
- Termine com `## Perguntas frequentes` com 2 ou 3 perguntas em `###`.
- Pode linkar 1 ou 2 artigos existentes do blog com caminho relativo: `[texto](/blog/<slug>)`.
- Não escreva chamada para comprar o sistema: o gerador já adiciona o convite certo no fim.

## Regras de conteúdo (obrigatórias)

- **Assinatura "Equipe ConsultaPsi".** Não há revisão de psicóloga, então só informação geral e
  verificável. Nada que pareça orientação clínica individual.
- **Sem diagnóstico, sem CID, sem nome de remédio, sem dosagem.** Diagnóstico de doenças e prescrição
  são atos médicos (Lei 12.842/2013).
- **Sem promessa de resultado**: nada de "cura", "garantido", "resolve de vez" (Código de Ética do
  Psicólogo, art. 20). Pode alertar o leitor contra quem promete isso.
- **Tema que toque em sofrimento intenso, crise, depressão ou suicídio**: inclua o CVV, ligação
  gratuita para o **188**, 24 horas, ou chat em [cvv.org.br](https://cvv.org.br/), e em emergência
  o SAMU 192 ou o pronto-socorro.
- **Fontes**: cite leis e resoluções pelo número e ano, com link só para sites oficiais
  (gov.br, planalto.gov.br, site.cfp.org.br, CRPs, cvv.org.br, who.int, paho.org, fiocruz.br).
  Não invente número de lei, resolução, artigo, estatística ou pesquisa. Se não tiver certeza de um
  número, não use o número: descreva sem ele.
- **Linguagem**: português do Brasil, frases curtas, tom acolhedor e direto. Fale com o leitor
  ("você"). Use "psicóloga" no feminino como padrão, como nos artigos existentes.
- **Sem dados de clientes**, nomes de clínicas reais, depoimentos ou casos inventados apresentados
  como reais. Exemplos devem ser claramente ilustrativos ("imagine uma paciente que...").

## Tirar um artigo do ar

Mude `draft: false` para `draft: true` no arquivo, rode `npm run blog:build`, faça commit e push.
