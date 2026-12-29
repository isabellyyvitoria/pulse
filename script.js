// Pulse Monitor — monitoramento de sites públicos pelo navegador.
// Sem servidor: as verificações saem do navegador de quem usa e o
// histórico fica salvo localmente (localStorage).

'use strict';

var LIMITE_HISTORICO_POR_MONITOR = 300;
var LIMITE_ALERTAS = 100;
var TIMEOUT_MS = 10000;
var CHAVE_STORAGE = 'pulse-monitor-v1';

// ---------- lógica pura (testável fora do navegador) ----------

function validarUrl(texto) {
  if (!texto || typeof texto !== 'string') return null;
  var limpo = texto.trim();
  if (!/^https?:\/\//i.test(limpo)) limpo = 'https://' + limpo;
  try {
    var url = new URL(limpo);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null;
    return url.href;
  } catch (e) {
    return null;
  }
}

// Classifica o resultado de uma verificação.
// resultado: { tipo: 'http'|'opaco'|'erro', statusHttp, ms }
// limiteMs: acima disso, mesmo online, vira alerta de lentidão.
function classificar(resultado, limiteMs) {
  if (resultado.tipo === 'erro') {
    return { estado: 'fora', rotulo: 'Sem resposta', ok: false };
  }
  if (resultado.tipo === 'opaco') {
    // Respondeu, mas o CORS não deixa ler o código HTTP.
    if (resultado.ms > limiteMs) return { estado: 'lento', rotulo: 'Lento (status não legível)', ok: true };
    return { estado: 'opaco', rotulo: 'Respondeu (status não legível)', ok: true };
  }
  var s = resultado.statusHttp;
  if (s >= 200 && s < 400) {
    if (resultado.ms > limiteMs) return { estado: 'lento', rotulo: 'Online, mas lento', ok: true };
    return { estado: 'online', rotulo: 'Online', ok: true };
  }
  if (s >= 400 && s < 500) return { estado: 'atencao', rotulo: 'Atenção (HTTP ' + s + ')', ok: false };
  return { estado: 'fora', rotulo: 'Erro do servidor (HTTP ' + s + ')', ok: false };
}

function estatisticas(verificacoes) {
  if (!verificacoes.length) {
    return { total: 0, disponibilidade: null, mediaMs: null, minMs: null, maxMs: null };
  }
  var ok = verificacoes.filter(function (v) { return v.ok; }).length;
  var tempos = verificacoes.filter(function (v) { return typeof v.ms === 'number'; })
    .map(function (v) { return v.ms; });
  var media = tempos.length ? Math.round(tempos.reduce(function (a, b) { return a + b; }, 0) / tempos.length) : null;
  return {
    total: verificacoes.length,
    disponibilidade: Math.round((ok / verificacoes.length) * 1000) / 10,
    mediaMs: media,
    minMs: tempos.length ? Math.min.apply(null, tempos) : null,
    maxMs: tempos.length ? Math.max.apply(null, tempos) : null
  };
}

function formatarMs(ms) {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return Math.round(ms) + ' ms';
  return (ms / 1000).toFixed(2).replace('.', ',') + ' s';
}

function escaparCsv(valor) {
  var texto = String(valor === null || valor === undefined ? '' : valor);
  if (/[",;\n]/.test(texto)) return '"' + texto.replace(/"/g, '""') + '"';
  return texto;
}

function gerarCsv(monitores, historico) {
  var linhas = ['monitor;url;data_hora;estado;http;tempo_ms'];
  monitores.forEach(function (m) {
    (historico[m.id] || []).forEach(function (v) {
      linhas.push([
        escaparCsv(m.nome), escaparCsv(m.url),
        new Date(v.quando).toISOString(), v.estado,
        v.statusHttp === null ? '' : v.statusHttp,
        v.ms === null ? '' : Math.round(v.ms)
      ].join(';'));
    });
  });
  return linhas.join('\n');
}

function podarHistorico(verificacoes, limite) {
  if (verificacoes.length <= limite) return verificacoes;
  return verificacoes.slice(verificacoes.length - limite);
}

// ---------- estado ----------

var estado = {
  monitores: [],
  historico: {},
  alertas: [],
  selecionadoId: null,
  pausado: false,
  temaEscuro: false
};
var timers = {};
var verificando = {};

function novoId() {
  return 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function monitoresPadrao() {
  return [
    { id: novoId(), nome: 'TIABC Vagas', url: 'https://tiabcvagas.com.br/', intervaloSeg: 300, limiteMs: 2000, ativo: true },
    { id: novoId(), nome: 'GitHub', url: 'https://github.com/', intervaloSeg: 300, limiteMs: 2000, ativo: true },
    { id: novoId(), nome: 'Example', url: 'https://example.com/', intervaloSeg: 0, limiteMs: 2000, ativo: true }
  ];
}

function salvar() {
  try {
    localStorage.setItem(CHAVE_STORAGE, JSON.stringify({
      monitores: estado.monitores,
      historico: estado.historico,
      alertas: estado.alertas,
      temaEscuro: estado.temaEscuro
    }));
  } catch (e) { /* armazenamento cheio ou indisponível: segue sem salvar */ }
}

function carregar() {
  try {
    var bruto = localStorage.getItem(CHAVE_STORAGE);
    if (!bruto) { estado.monitores = monitoresPadrao(); return; }
    var dados = JSON.parse(bruto);
    estado.monitores = Array.isArray(dados.monitores) ? dados.monitores : [];
    estado.historico = dados.historico || {};
    estado.alertas = Array.isArray(dados.alertas) ? dados.alertas : [];
    estado.temaEscuro = !!dados.temaEscuro;
  } catch (e) {
    estado.monitores = monitoresPadrao();
  }
  if (estado.monitores.length) estado.selecionadoId = estado.monitores[0].id;
}

// ---------- verificação real ----------

function buscarComTimeout(url, modo) {
  var controle = new AbortController();
  var timer = setTimeout(function () { controle.abort(); }, TIMEOUT_MS);
  var inicio = performance.now();
  return fetch(url, { method: 'GET', mode: modo, cache: 'no-store', signal: controle.signal })
    .then(function (resposta) {
      clearTimeout(timer);
      return { resposta: resposta, ms: performance.now() - inicio };
    })
    .catch(function (erro) {
      clearTimeout(timer);
      throw erro;
    });
}

// Tenta ler o status (CORS). Se o site não permitir, tenta de novo sem
// ler a resposta (no-cors): se responder, está no ar, só não dá para
// saber o código HTTP. Se nem assim responder, está sem resposta.
function verificarUrl(url) {
  return buscarComTimeout(url, 'cors')
    .then(function (r) {
      return { tipo: 'http', statusHttp: r.resposta.status, ms: r.ms };
    })
    .catch(function () {
      return buscarComTimeout(url, 'no-cors')
        .then(function (r) {
          return { tipo: 'opaco', statusHttp: null, ms: r.ms };
        })
        .catch(function () {
          return { tipo: 'erro', statusHttp: null, ms: null };
        });
    });
}

function ultimaVerificacao(monitorId) {
  var lista = estado.historico[monitorId] || [];
  return lista.length ? lista[lista.length - 1] : null;
}

function registrarAlerta(monitor, texto) {
  estado.alertas.unshift({ quando: Date.now(), monitor: monitor.nome, texto: texto });
  estado.alertas = estado.alertas.slice(0, LIMITE_ALERTAS);
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try { new Notification('Pulse Monitor — ' + monitor.nome, { body: texto }); } catch (e) { /* sem notificação */ }
  }
}

function verificarMonitor(monitor) {
  if (verificando[monitor.id]) return Promise.resolve();
  verificando[monitor.id] = true;
  renderizarMonitores();
  var anterior = ultimaVerificacao(monitor.id);
  return verificarUrl(monitor.url).then(function (resultado) {
    var classe = classificar(resultado, monitor.limiteMs);
    var registro = {
      quando: Date.now(),
      estado: classe.estado,
      rotulo: classe.rotulo,
      ok: classe.ok,
      statusHttp: resultado.statusHttp,
      ms: resultado.ms === null ? null : Math.round(resultado.ms)
    };
    if (!estado.historico[monitor.id]) estado.historico[monitor.id] = [];
    estado.historico[monitor.id].push(registro);
    estado.historico[monitor.id] = podarHistorico(estado.historico[monitor.id], LIMITE_HISTORICO_POR_MONITOR);

    // Alerta só quando muda de situação, para não repetir a cada ciclo.
    if (!anterior || anterior.estado !== registro.estado) {
      if (!registro.ok) registrarAlerta(monitor, registro.rotulo + ' em ' + monitor.url);
      else if (registro.estado === 'lento') registrarAlerta(monitor, 'Respondendo lento: ' + formatarMs(registro.ms));
      else if (anterior && !anterior.ok) registrarAlerta(monitor, 'Voltou a responder (' + formatarMs(registro.ms) + ').');
    }
    verificando[monitor.id] = false;
    salvar();
    renderizarTudo();
  });
}

function agendar(monitor) {
  clearInterval(timers[monitor.id]);
  if (!monitor.ativo || !monitor.intervaloSeg || estado.pausado) return;
  timers[monitor.id] = setInterval(function () { verificarMonitor(monitor); }, monitor.intervaloSeg * 1000);
}

function agendarTodos() { estado.monitores.forEach(agendar); }

// ---------- desenho da tela ----------

function el(id) { return document.getElementById(id); }

function escaparHtml(texto) {
  return String(texto).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function horaLegivel(quando) {
  return new Date(quando).toLocaleString('pt-BR', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
}

function desenharSparkline(canvas, verificacoes) {
  var ctx = canvas.getContext('2d');
  var largura = canvas.width, altura = canvas.height;
  ctx.clearRect(0, 0, largura, altura);
  var pontos = verificacoes.slice(-30);
  if (pontos.length < 2) return;
  var tempos = pontos.map(function (v) { return v.ms === null ? 0 : v.ms; });
  var max = Math.max.apply(null, tempos.concat([100]));
  ctx.beginPath();
  pontos.forEach(function (v, i) {
    var x = (i / (pontos.length - 1)) * (largura - 4) + 2;
    var y = altura - 3 - ((v.ms === null ? 0 : v.ms) / max) * (altura - 8);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue('--primaria').trim() || '#4d7c0f';
  ctx.lineWidth = 2;
  ctx.stroke();
  pontos.forEach(function (v, i) {
    if (v.ok) return;
    var x = (i / (pontos.length - 1)) * (largura - 4) + 2;
    ctx.fillStyle = '#dc2626';
    ctx.beginPath(); ctx.arc(x, altura - 4, 3, 0, Math.PI * 2); ctx.fill();
  });
}

function renderizarMonitores() {
  var lista = el('lista-monitores');
  lista.innerHTML = '';
  el('sem-monitores').hidden = estado.monitores.length > 0;

  estado.monitores.forEach(function (monitor) {
    var ultima = ultimaVerificacao(monitor.id);
    var stats = estatisticas(estado.historico[monitor.id] || []);
    var estadoAtual = verificando[monitor.id] ? 'verificando' : (ultima ? ultima.estado : 'aguardando');
    var rotulo = verificando[monitor.id] ? 'Verificando…'
      : (!monitor.ativo ? 'Pausado' : (ultima ? ultima.rotulo : 'Ainda não verificado'));

    var cartao = document.createElement('article');
    cartao.className = 'monitor' + (estado.selecionadoId === monitor.id ? ' selecionado' : '');
    cartao.setAttribute('tabindex', '0');
    cartao.setAttribute('role', 'button');
    cartao.setAttribute('aria-label', 'Selecionar monitor ' + monitor.nome);
    cartao.innerHTML =
      '<div class="monitor-topo">' +
        '<span class="ponto ' + estadoAtual + '" aria-hidden="true"></span>' +
        '<span class="monitor-nome">' + escaparHtml(monitor.nome) + '</span>' +
        '<span class="selo ' + estadoAtual + '">' + escaparHtml(rotulo) + '</span>' +
      '</div>' +
      '<p class="monitor-url">' + escaparHtml(monitor.url) + '</p>' +
      '<div class="monitor-dados">' +
        '<span>Resposta <strong>' + (ultima ? formatarMs(ultima.ms) : '—') + '</strong></span>' +
        '<span>Disponibilidade <strong>' + (stats.disponibilidade === null ? '—' : String(stats.disponibilidade).replace('.', ',') + '%') + '</strong></span>' +
        '<span>Média <strong>' + formatarMs(stats.mediaMs) + '</strong></span>' +
        '<span>Última <strong>' + (ultima ? horaLegivel(ultima.quando) : '—') + '</strong></span>' +
      '</div>' +
      '<canvas class="sparkline" width="300" height="36" aria-hidden="true"></canvas>' +
      '<div class="monitor-acoes">' +
        '<button class="btn btn-pequeno" type="button" data-acao="verificar">Verificar agora</button>' +
        '<button class="btn btn-pequeno" type="button" data-acao="alternar">' + (monitor.ativo ? 'Pausar monitor' : 'Retomar monitor') + '</button>' +
        '<button class="btn btn-pequeno" type="button" data-acao="excluir">Excluir</button>' +
      '</div>';

    function selecionar() {
      estado.selecionadoId = monitor.id;
      renderizarTudo();
    }
    cartao.addEventListener('click', function (evento) {
      var botao = evento.target.closest('[data-acao]');
      if (!botao) { selecionar(); return; }
      var acao = botao.getAttribute('data-acao');
      if (acao === 'verificar') verificarMonitor(monitor);
      if (acao === 'alternar') {
        monitor.ativo = !monitor.ativo;
        agendar(monitor); salvar(); renderizarTudo();
      }
      if (acao === 'excluir') {
        clearInterval(timers[monitor.id]);
        estado.monitores = estado.monitores.filter(function (m) { return m.id !== monitor.id; });
        delete estado.historico[monitor.id];
        if (estado.selecionadoId === monitor.id) {
          estado.selecionadoId = estado.monitores.length ? estado.monitores[0].id : null;
        }
        salvar(); renderizarTudo();
      }
    });
    cartao.addEventListener('keydown', function (evento) {
      if (evento.key === 'Enter' || evento.key === ' ') { evento.preventDefault(); selecionar(); }
    });

    lista.appendChild(cartao);
    desenharSparkline(cartao.querySelector('.sparkline'), estado.historico[monitor.id] || []);
  });
}

function renderizarResumo() {
  var online = 0, problema = 0, medias = [];
  estado.monitores.forEach(function (monitor) {
    var ultima = ultimaVerificacao(monitor.id);
    if (ultima) {
      if (ultima.ok) online++; else problema++;
    }
    var stats = estatisticas(estado.historico[monitor.id] || []);
    if (stats.mediaMs !== null) medias.push(stats.mediaMs);
  });
  el('kpi-total').textContent = estado.monitores.length;
  el('kpi-online').textContent = online;
  el('kpi-problema').textContent = problema;
  el('kpi-media').textContent = medias.length
    ? formatarMs(medias.reduce(function (a, b) { return a + b; }, 0) / medias.length)
    : '—';
}

function desenharGrafico(monitor) {
  var canvas = el('grafico');
  var ctx = canvas.getContext('2d');
  var largura = canvas.width, altura = canvas.height;
  var margem = { esquerda: 52, direita: 12, topo: 14, base: 28 };
  ctx.clearRect(0, 0, largura, altura);
  var verificacoes = (estado.historico[monitor.id] || []).slice(-60);
  var corTexto = getComputedStyle(document.body).getPropertyValue('--suave').trim() || '#5b6b5f';
  var corLinha = getComputedStyle(document.body).getPropertyValue('--primaria').trim() || '#4d7c0f';
  ctx.font = '12px system-ui, sans-serif';
  ctx.fillStyle = corTexto;

  if (verificacoes.length < 2) {
    ctx.fillText('Verifique este monitor algumas vezes para formar o gráfico.', margem.esquerda, altura / 2);
    return;
  }
  var tempos = verificacoes.map(function (v) { return v.ms === null ? 0 : v.ms; });
  var max = Math.max.apply(null, tempos.concat([monitor.limiteMs]));
  var areaL = largura - margem.esquerda - margem.direita;
  var areaA = altura - margem.topo - margem.base;

  // grade horizontal com valores
  ctx.strokeStyle = corTexto; ctx.globalAlpha = .25; ctx.lineWidth = 1;
  for (var i = 0; i <= 4; i++) {
    var y = margem.topo + (areaA / 4) * i;
    ctx.beginPath(); ctx.moveTo(margem.esquerda, y); ctx.lineTo(largura - margem.direita, y); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillText(formatarMs(max * (1 - i / 4)), 4, y + 4);
    ctx.globalAlpha = .25;
  }
  ctx.globalAlpha = 1;

  // linha do limite de lentidão
  var yLimite = margem.topo + areaA - (monitor.limiteMs / max) * areaA;
  ctx.strokeStyle = '#d97706'; ctx.setLineDash([5, 4]);
  ctx.beginPath(); ctx.moveTo(margem.esquerda, yLimite); ctx.lineTo(largura - margem.direita, yLimite); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#d97706';
  ctx.fillText('limite de lentidão', margem.esquerda + 6, yLimite - 5);

  // linha das respostas
  ctx.beginPath();
  verificacoes.forEach(function (v, indice) {
    var x = margem.esquerda + (indice / (verificacoes.length - 1)) * areaL;
    var y = margem.topo + areaA - ((v.ms === null ? 0 : v.ms) / max) * areaA;
    if (indice === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = corLinha; ctx.lineWidth = 2.5; ctx.stroke();

  verificacoes.forEach(function (v, indice) {
    var x = margem.esquerda + (indice / (verificacoes.length - 1)) * areaL;
    var y = margem.topo + areaA - ((v.ms === null ? 0 : v.ms) / max) * areaA;
    ctx.fillStyle = v.ok ? corLinha : '#dc2626';
    ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill();
  });

  ctx.fillStyle = corTexto;
  ctx.fillText(horaLegivel(verificacoes[0].quando), margem.esquerda, altura - 8);
  var ultimoTexto = horaLegivel(verificacoes[verificacoes.length - 1].quando);
  ctx.fillText(ultimoTexto, largura - margem.direita - ctx.measureText(ultimoTexto).width, altura - 8);
}

function renderizarDetalhe() {
  var monitor = estado.monitores.find(function (m) { return m.id === estado.selecionadoId; });
  var lista = el('lista-verificacoes');
  lista.innerHTML = '';
  if (!monitor) {
    el('detalhe-nome').textContent = 'Selecione um monitor para ver o gráfico.';
    el('detalhe-stats').innerHTML = '';
    var ctx = el('grafico').getContext('2d');
    ctx.clearRect(0, 0, el('grafico').width, el('grafico').height);
    return;
  }
  el('detalhe-nome').textContent = monitor.nome + ' — ' + monitor.url;
  desenharGrafico(monitor);
  var verificacoes = estado.historico[monitor.id] || [];
  var stats = estatisticas(verificacoes);
  el('detalhe-stats').innerHTML =
    '<span>Verificações <strong>' + stats.total + '</strong></span>' +
    '<span>Disponibilidade <strong>' + (stats.disponibilidade === null ? '—' : String(stats.disponibilidade).replace('.', ',') + '%') + '</strong></span>' +
    '<span>Média <strong>' + formatarMs(stats.mediaMs) + '</strong></span>' +
    '<span>Mais rápida <strong>' + formatarMs(stats.minMs) + '</strong></span>' +
    '<span>Mais lenta <strong>' + formatarMs(stats.maxMs) + '</strong></span>';

  verificacoes.slice(-10).reverse().forEach(function (v) {
    var item = document.createElement('li');
    item.innerHTML = '<span>' + horaLegivel(v.quando) + '</span>' +
      '<span>' + escaparHtml(v.rotulo) + (v.statusHttp ? ' · HTTP ' + v.statusHttp : '') + '</span>' +
      '<strong>' + formatarMs(v.ms) + '</strong>';
    lista.appendChild(item);
  });
  if (!verificacoes.length) {
    lista.innerHTML = '<li>Nenhuma verificação ainda.</li>';
  }
}

function renderizarAlertas() {
  var lista = el('lista-alertas');
  lista.innerHTML = '';
  el('sem-alertas').hidden = estado.alertas.length > 0;
  estado.alertas.slice(0, 30).forEach(function (alerta) {
    var item = document.createElement('li');
    item.innerHTML = '<span class="alerta-hora">' + horaLegivel(alerta.quando) + '</span>' +
      '<span><strong>' + escaparHtml(alerta.monitor) + '</strong> — ' + escaparHtml(alerta.texto) + '</span>';
    lista.appendChild(item);
  });
}

function renderizarTudo() {
  renderizarResumo();
  renderizarMonitores();
  renderizarDetalhe();
  renderizarAlertas();
}

// ---------- exportar / importar ----------

function baixarArquivo(nome, conteudo, tipo) {
  var blob = new Blob([conteudo], { type: tipo });
  var link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = nome;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
}

function exportarJson() {
  baixarArquivo('pulse-monitor.json', JSON.stringify({
    exportadoEm: new Date().toISOString(),
    monitores: estado.monitores,
    historico: estado.historico,
    alertas: estado.alertas
  }, null, 2), 'application/json');
}

function importarJson(arquivo) {
  return arquivo.text().then(function (texto) {
    var dados = JSON.parse(texto);
    if (!Array.isArray(dados.monitores)) throw new Error('formato inválido');
    estado.monitores = dados.monitores.filter(function (m) {
      return m && m.nome && validarUrl(m.url);
    }).map(function (m) {
      return {
        id: m.id || novoId(), nome: String(m.nome).slice(0, 60), url: validarUrl(m.url),
        intervaloSeg: Number(m.intervaloSeg) || 0, limiteMs: Number(m.limiteMs) || 2000,
        ativo: m.ativo !== false
      };
    });
    estado.historico = dados.historico || {};
    estado.alertas = Array.isArray(dados.alertas) ? dados.alertas : [];
    estado.selecionadoId = estado.monitores.length ? estado.monitores[0].id : null;
    salvar(); agendarTodos(); renderizarTudo();
  });
}

// ---------- início ----------

function aplicarTema() {
  document.body.classList.toggle('escuro', estado.temaEscuro);
  el('btn-tema').textContent = estado.temaEscuro ? 'Tema claro' : 'Tema escuro';
}

function iniciar() {
  carregar();
  aplicarTema();
  renderizarTudo();
  agendarTodos();
  // primeira rodada: verifica todos os ativos ao abrir
  estado.monitores.filter(function (m) { return m.ativo; }).forEach(verificarMonitor);

  el('form-monitor').addEventListener('submit', function (evento) {
    evento.preventDefault();
    var nome = el('campo-nome').value.trim();
    var url = validarUrl(el('campo-url').value);
    var erro = el('erro-form');
    if (!nome) { erro.textContent = 'Dê um nome ao monitor.'; erro.hidden = false; return; }
    if (!url) { erro.textContent = 'Endereço inválido. Use algo como https://exemplo.com.br'; erro.hidden = false; return; }
    erro.hidden = true;
    var monitor = {
      id: novoId(), nome: nome, url: url,
      intervaloSeg: Number(el('campo-intervalo').value),
      limiteMs: Number(el('campo-limite').value),
      ativo: true
    };
    estado.monitores.push(monitor);
    estado.selecionadoId = monitor.id;
    evento.target.reset();
    el('campo-intervalo').value = '60';
    el('campo-limite').value = '2000';
    salvar(); agendar(monitor); renderizarTudo();
    verificarMonitor(monitor);
  });

  el('btn-verificar-todos').addEventListener('click', function () {
    estado.monitores.filter(function (m) { return m.ativo; }).forEach(verificarMonitor);
  });

  el('btn-pausar').addEventListener('click', function () {
    estado.pausado = !estado.pausado;
    this.textContent = estado.pausado ? 'Retomar verificações' : 'Pausar';
    this.setAttribute('aria-pressed', String(estado.pausado));
    agendarTodos();
  });

  el('btn-tema').addEventListener('click', function () {
    estado.temaEscuro = !estado.temaEscuro;
    aplicarTema(); salvar(); renderizarTudo();
  });

  el('btn-notificacoes').addEventListener('click', function () {
    var botao = this;
    if (typeof Notification === 'undefined') {
      botao.textContent = 'Navegador sem notificações';
      return;
    }
    Notification.requestPermission().then(function (permissao) {
      botao.textContent = permissao === 'granted' ? 'Alertas do navegador ativos' : 'Alertas não permitidos';
    });
  });
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    el('btn-notificacoes').textContent = 'Alertas do navegador ativos';
  }

  el('btn-exportar-json').addEventListener('click', exportarJson);
  el('btn-exportar-csv').addEventListener('click', function () {
    baixarArquivo('pulse-monitor.csv', gerarCsv(estado.monitores, estado.historico), 'text/csv;charset=utf-8');
  });
  el('campo-importar').addEventListener('change', function () {
    if (!this.files.length) return;
    importarJson(this.files[0]).catch(function () {
      el('erro-form').textContent = 'Arquivo inválido para importar.';
      el('erro-form').hidden = false;
    });
    this.value = '';
  });
  el('btn-limpar-alertas').addEventListener('click', function () {
    estado.alertas = []; salvar(); renderizarAlertas();
  });
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', iniciar);
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    validarUrl: validarUrl, classificar: classificar, estatisticas: estatisticas,
    formatarMs: formatarMs, gerarCsv: gerarCsv, podarHistorico: podarHistorico,
    escaparCsv: escaparCsv
  };
}
