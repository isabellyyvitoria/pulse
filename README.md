# Pulse Monitor

![Pulse Monitor](assets/previa.svg)

**Monitoramento de sites e serviços**

Projeto independente · Dezembro de 2026

## Demonstração

**[▶ Acessar o Pulse Monitor](https://isabellyyvitoria.github.io/pulse/)**

Repositório: [github.com/isabellyyvitoria/pulse](https://github.com/isabellyyvitoria/pulse)

## Sobre o projeto

O Pulse Monitor é uma aplicação web desenvolvida para acompanhar a disponibilidade e o tempo de resposta de sites e serviços por meio de verificações realizadas diretamente no navegador.

A ferramenta permite cadastrar endereços públicos, acompanhar seus estados, consultar históricos de resposta e visualizar alertas relacionados ao comportamento dos serviços monitorados.

O Pulse não é um painel de monitoramento de CPU, memória e disco de servidores. Ele acompanha sites e serviços web a partir do navegador de quem usa.

## Objetivo

Desenvolver uma solução de monitoramento acessível e centralizada, aplicando conceitos de disponibilidade, desempenho, acompanhamento de serviços e observabilidade.

## Funcionalidades

- Cadastro de sites e serviços por URL.
- Verificação individual e geral dos endereços cadastrados.
- Configuração do intervalo entre verificações.
- Definição de limites para alertas de lentidão.
- Acompanhamento dos estados dos monitores.
- Dashboard com disponibilidade geral, tempo médio de resposta, total de verificações, incidentes e pico de latência.
- Seção de status com serviços operacionais, degradados, indisponíveis ou aguardando verificação.
- Central de incidentes com início, duração, gravidade e recuperação.
- Diagnóstico de disponibilidade com análise do evento e próxima ação sugerida.
- Histórico de verificações com visualização gráfica.
- Sistema de alertas no painel, com diferentes níveis de gravidade.
- Notificações pelo navegador.
- Exportação de dados em JSON e CSV.
- Importação de configurações em JSON.
- Busca, filtros por status e categoria e ordenação dos monitores.
- Opção de pausar e retomar o monitoramento.
- Alternância entre temas visuais claro e escuro.
- Layout responsivo para computador e celular.

## Como a verificação funciona

1. O navegador faz uma requisição para o endereço cadastrado e mede o tempo de resposta.
2. Quando o site permite, o Pulse lê o código HTTP da resposta e classifica o resultado.
3. Quando a leitura é bloqueada, o Pulse tenta confirmar se o endereço responde sem ler o conteúdo da resposta.
4. Se a verificação for bloqueada pelo site, o resultado é tratado como inconclusivo, sem afirmar queda.
5. O resultado é comparado ao limite de lentidão definido para aquele monitor e registrado no histórico local.

## Sem alarmes falsos

Queda só vira alerta ou incidente após **3 falhas confirmadas consecutivas**. Falha isolada fica como aguardando confirmação, e resultado bloqueado ou inconclusivo nunca vira incidente.

## Aplicação prática

O projeto demonstra a aplicação de conceitos de monitoramento de disponibilidade e desempenho de serviços web.

Também aborda limitações técnicas de verificações realizadas no navegador, como as políticas de CORS, que podem restringir o acesso às informações de resposta HTTP de determinados endereços.

## Limitações

- As verificações são feitas pelo navegador, não por um servidor central de monitoramento.
- O monitoramento automático depende da página aberta no navegador.
- O resultado reflete a conexão de quem está usando a ferramenta.
- A ferramenta confirma resposta e tempo, não se o conteúdo da página está correto.
- O histórico fica salvo localmente no navegador daquele aparelho.
- Alguns sites podem bloquear a leitura do status HTTP; nesses casos, o Pulse mostra o resultado de forma explícita e sem inventar queda.

## Tecnologias

| Tecnologia | Aplicação |
| --- | --- |
| HTML | Estrutura da interface |
| CSS | Identidade visual, temas e responsividade |
| JavaScript | Lógica de monitoramento, classificação, alertas, gráficos e exportação |
| Fetch API | Verificações HTTP realizadas pelo navegador |
| localStorage | Histórico e configurações salvos localmente |
| Notifications API | Notificações opcionais do navegador |
| Canvas | Gráficos de tempo de resposta e sparklines |

Sem frameworks e sem etapa de build: o projeto é organizado em `index.html`, `style.css` e `script.js`.

## Estrutura do projeto

| Arquivo | Responsabilidade |
| --- | --- |
| `index.html` | Estrutura e conteúdo da interface |
| `style.css` | Estilização, temas claro/escuro e adaptação ao celular |
| `script.js` | Verificações, classificação de status, estatísticas, gráficos, alertas, exportação e importação |
| `tests/pulse.test.mjs` | Testes automatizados da lógica |
| `assets/previa.svg` | Faixa de apresentação do projeto |
| `README.md` | Documentação do projeto |

## Testes

Os testes automatizados foram executados com sucesso: **26 verificações aprovadas**, cobrindo validação de URL, classificação de estados, disponibilidade, média, CSV, histórico, incidentes, falhas consecutivas, gravidade, comparação de períodos e diagnóstico.

```bash
node tests/pulse.test.mjs
```

## Minha participação

Desenvolvi o Pulse Monitor como um projeto independente para praticar monitoramento de disponibilidade, desempenho de serviços web e organização de dados, conectando Redes de Computadores a uma necessidade real: acompanhar se os serviços que mantenho estão respondendo bem.

## Desenvolvedora

**Isabelly Santos**

Técnica em Redes de Computadores e fundadora do TIABC Vagas.

[LinkedIn](https://www.linkedin.com/in/isabellysvantos) · [GitHub](https://github.com/isabellyyvitoria)

---

Projeto independente desenvolvido por Isabelly Santos.
