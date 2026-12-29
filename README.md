# Pulse Monitor

![Pulse Monitor](assets/previa.svg)

Ferramenta de monitoramento de sites e serviços públicos que roda inteiramente no navegador: a pessoa adiciona os endereços que quer acompanhar e o Pulse Monitor verifica se estão respondendo, mede o tempo de resposta, guarda o histórico localmente e alerta quando algo sai do normal.

## Demonstração

**[▶ Acessar o Pulse Monitor](https://isabellyyvitoria.github.io/pulse/)**

Repositório: [github.com/isabellyyvitoria/pulse](https://github.com/isabellyyvitoria/pulse)

## Sobre o projeto

Monitorar um site não precisa começar com uma infraestrutura completa. Para quem mantém um site, um portfólio ou um serviço pequeno, saber rapidamente se o endereço está no ar, se está lento ou se parou de responder já resolve a maior parte das dúvidas do dia a dia.

O Pulse Monitor nasceu dessa necessidade prática: um painel simples, sem cadastro e sem servidor, que faz verificações reais a partir do navegador de quem usa e transforma o resultado em informação legível — status, tempo de resposta, disponibilidade e histórico.

## Funcionalidades

- **Adicionar monitores**: nome, URL pública, intervalo de verificação (manual, 30 segundos, 1, 5 ou 15 minutos) e limite de lentidão configurável.
- **Verificação real**: requisição HTTP feita pelo navegador, com medição do tempo de resposta e timeout de 10 segundos.
- **Classificação do resultado**: online, online mas lento, atenção (HTTP 4xx), erro do servidor (HTTP 5xx), respondeu com status não legível e sem resposta.
- **Dashboard de disponibilidade**: monitores, operacionais, degradados/indisponíveis, resposta média, disponibilidade geral, total de verificações, incidentes ativos/total e pico de latência.
- **Página/seção de status**: serviços operacionais, degradados, indisponíveis ou aguardando, com categoria e última medição.
- **Central de incidentes**: sequências de lentidão ou indisponibilidade derivadas do histórico local, com início, duração, gravidade, quantidade de verificações e recuperação.
- **Diagnóstico de disponibilidade**: análise por regras do estado atual, falhas consecutivas e próxima ação sugerida, sem afirmar causa interna que o navegador não pode confirmar.
- **Histórico local**: últimas 300 verificações de cada monitor salvas no navegador (`localStorage`), com disponibilidade calculada, média, resposta mais rápida e mais lenta.
- **Gráficos**: sparkline em cada monitor e gráfico de latência do selecionado, com limite de lentidão, falhas, pico identificado e comparação das últimas 10 verificações com as 10 anteriores.
- **Alertas por gravidade**: indisponibilidade crítica, erro HTTP alto, lentidão média, recuperação informativa e alerta específico em 3 falhas consecutivas, com notificação opcional do navegador.
- **Organização**: busca por nome/endereço, filtro por status e categoria (Site, API, Serviço, Infraestrutura ou Outro) e ordenação por nome, status, disponibilidade ou latência.
- **Controle**: verificar agora, pausar um monitor, pausar todas as verificações e excluir monitores.
- **Exportar e importar**: histórico completo em JSON, verificações em CSV e importação de um JSON exportado anteriormente.
- **Tema claro e escuro**, layout responsivo e alvos de toque adequados ao celular.

## Como a verificação funciona

1. O navegador faz uma requisição `GET` para o endereço, tentando ler o código HTTP da resposta (modo CORS).
2. Se o site não permitir a leitura, a verificação é repetida sem ler a resposta (modo `no-cors`). Se o endereço responder, ele está no ar — só não é possível saber o código HTTP, e o painel mostra isso de forma explícita: "Respondeu (status não legível)".
3. Se nenhuma das tentativas responder, o Pulse confere o DNS do domínio: se ele resolve, o site provavelmente bloqueia a verificação e o resultado é inconclusivo ("Bloqueado pelo site"); se não resolve, o monitor é marcado como "Sem resposta".
4. O tempo de resposta é medido no navegador e comparado ao limite de lentidão definido para aquele monitor.

## Limitações (importante)

- **CORS**: a maioria dos sites não autoriza a leitura do status por páginas de outra origem. Nesses casos o Pulse Monitor confirma que o endereço respondeu e mede o tempo, mas não mostra o código HTTP. Um site que responde com erro 500 sem liberar CORS pode aparecer apenas como "respondeu". Sites que bloqueiam também a requisição sem leitura (ex.: `Cross-Origin-Resource-Policy: same-origin`) aparecem como **"Bloqueado pelo site (não confirma queda)"**: o Pulse confere se o domínio resolve no DNS e trata o resultado como inconclusivo, sem contar como queda nem na disponibilidade.
- **O monitoramento depende da aba aberta**: sem servidor, as verificações automáticas só acontecem enquanto a página estiver aberta no navegador. Fechar a aba pausa o monitoramento; o histórico já registrado permanece salvo.
- **Visão de um ponto só**: o resultado reflete a conexão de quem está usando. Se a internet da pessoa cair, todos os monitores podem parecer fora do ar.
- **Sem verificação de conteúdo**: a ferramenta confirma resposta e tempo, não se o conteúdo da página está correto.
- **Histórico local**: os dados ficam no navegador daquele aparelho. Limpar os dados do navegador apaga o histórico — por isso existe a exportação em JSON/CSV.

## Tecnologias utilizadas

| Tecnologia | Aplicação |
| --- | --- |
| HTML5 | Estrutura da interface |
| CSS3 | Identidade visual, temas e responsividade |
| JavaScript | Verificações HTTP, classificação, histórico, gráficos em canvas, alertas e exportação |
| Git e GitHub | Controle de versão e organização do código |

Sem frameworks e sem etapa de build: são três arquivos (`index.html`, `style.css` e `script.js`) que podem ser publicados em qualquer hospedagem estática.

## Estrutura do projeto

| Arquivo | Responsabilidade |
| --- | --- |
| `index.html` | Estrutura e conteúdo da interface |
| `style.css` | Estilização, temas claro/escuro e adaptação ao celular |
| `script.js` | Verificações, classificação de status, estatísticas, gráficos, alertas, exportação/importação |
| `tests/pulse.test.mjs` | Testes automatizados da lógica |
| `assets/previa.svg` | Faixa de apresentação do projeto |
| `README.md` | Documentação do projeto |

## Testes

Os testes automatizados foram executados com sucesso: **26 verificações aprovadas**, cobrindo validação de URL, classificação de todos os estados, disponibilidade e média, CSV, poda do histórico, incidentes com duração/recuperação, falhas consecutivas, gravidade, comparação de períodos, diagnóstico e duração legível.

```bash
node tests/pulse.test.mjs
```

Além dos testes automatizados, as verificações foram conferidas contra endereços reais: site no ar respondendo HTTP 200, página inexistente respondendo HTTP 404 (classificada como atenção) e domínio inexistente (classificado como sem resposta).

## Minha participação

O projeto foi desenvolvido como parte de uma coleção independente de aplicações voltadas à prática de conhecimentos em tecnologia, conectando Redes de Computadores e infraestrutura a uma necessidade real: acompanhar se os serviços que eu mantenho estão respondendo bem.

Ele complementa os outros projetos do portfólio — configurar a infraestrutura, diagnosticar a conectividade, atender chamados e, agora, monitorar serviços de verdade.

## Desenvolvedora

**Isabelly Santos**

Técnica em Redes de Computadores e fundadora do TIABC Vagas, com interesse em infraestrutura, Segurança da Informação, Cloud Computing e Ciência de Dados.


## Sem alarmes falsos

Queda só vira alerta/incidente após **3 falhas confirmadas consecutivas**. Falha isolada fica como "aguardando confirmação" e resultado bloqueado/inconclusivo (CORS/CORP) nunca vira incidente. O monitor padrão do TIABC Vagas usa o endpoint público `https://tiabcvagas.com.br/api/status`, que responde apenas `{ "ok": true, "status": "ok" }`, sem dados internos.

---

Projeto independente desenvolvido por Isabelly Santos.
