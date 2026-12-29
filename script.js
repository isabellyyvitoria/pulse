// Pulse Monitor — monitoramento de sites públicos pelo navegador.
// Sem servidor: as verificações saem do navegador de quem usa e o
// histórico fica salvo localmente (localStorage).

'use strict';

var LIMITE_HISTORICO_POR_MONITOR = 300;
var LIMITE_ALERTAS = 100;
var TIMEOUT_MS = 10000;
var CHAVE_STORAGE = 'pulse-monitor-v1';
var FALHAS_PARA_INCIDENTE = 3; // queda só vira incidente/alerta após 3 falhas confirmadas seguidas
var URL_STATUS_TIABC = 'https://tiabcvagas.com.br/api/status';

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
  if (resultado.tipo === 'bloqueado') {
    // O domínio resolve no DNS, mas o site bloqueia a leitura pelo
    // navegador (CORS/CORP). Isso não prova queda: é inconclusivo.
    return { estado: 'bloqueado', rotulo: 'Bloqueado pelo site (não confirma queda)', ok: null };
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
  var conclusivas = verificacoes.filter(function (v) { return v.ok !== null; });
  var ok = conclusivas.filter(function (v) { return v.ok; }).length;
  var tempos = verificacoes.filter(function (v) { return typeof v.ms === 'number'; })
    .map(function (v) { return v.ms; });
  var media = tempos.length ? Math.round(tempos.reduce(function (a, b) { return a + b; }, 0) / tempos.length) : null;
  return {
    total: verificacoes.length,
    disponibilidade: conclusivas.length ? Math.round((ok / conclusivas.length) * 1000) / 10 : null,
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

function ehProblema(v) { return !!v && v.ok !== null && (!v.ok || v.estado === 'lento'); }
function gravidadeDe(v) {
  if (!v || v.ok && v.estado !== 'lento') return 'info';
  if (v.estado === 'fora') return 'critica';
  if (v.estado === 'atencao') return 'alta';
  return 'media';
}
function falhasConsecutivas(verificacoes) {
  var total = 0;
  for (var i = verificacoes.length - 1; i >= 0; i--) {
    if (verificacoes[i].ok || verificacoes[i].ok === null) break;
    total++;
  }
  return total;
}
// Incidente de queda = 3+ falhas confirmadas consecutivas (ok === false).
// Falha isolada não vira incidente. Bloqueado/inconclusivo (ok === null)
// nunca vira incidente, não conta como falha e não confirma recuperação:
// ele só interrompe a sequência de confirmação. Lentidão (respondeu, mas
// devagar) é degradação, não queda, e também exige repetição para virar
// incidente, evitando alarme falso por um pico único.
function derivarIncidentes(monitores, historico, agora) {
  var incidentes = [];
  monitores.forEach(function (monitor) {
    var lista = historico[monitor.id] || [], atual = null, candidato = null;
    function fechar(quando) {
      if (atual) { atual.fim = quando; atual.recuperado = true; incidentes.push(atual); atual = null; }
      candidato = null;
    }
    lista.forEach(function (v) {
      if (v.ok === null) { candidato = null; return; } // inconclusivo: nem falha, nem recuperação
      var tipo = v.ok === false ? 'queda' : (v.estado === 'lento' ? 'lentidao' : null);
      if (!tipo) { fechar(v.quando); return; }
      if (atual && atual.tipo === tipo) {
        atual.verificacoes++; atual.rotulo = v.rotulo;
        if (gravidadeDe(v) === 'critica') atual.gravidade = 'critica';
        return;
      }
      if (atual) fechar(v.quando);
      if (!candidato || candidato.tipo !== tipo) {
        candidato = { tipo: tipo, inicio: v.quando, verificacoes: 0, gravidade: gravidadeDe(v), rotulo: v.rotulo };
      }
      candidato.verificacoes++; candidato.rotulo = v.rotulo;
      if (gravidadeDe(v) === 'critica') candidato.gravidade = 'critica';
      if (candidato.verificacoes >= FALHAS_PARA_INCIDENTE) {
        atual = { monitorId: monitor.id, monitor: monitor.nome, tipo: tipo, inicio: candidato.inicio,
          fim: null, verificacoes: candidato.verificacoes, gravidade: candidato.gravidade,
          rotulo: candidato.rotulo, recuperado: false };
        candidato = null;
      }
    });
    if (atual) incidentes.push(atual);
  });
  incidentes.forEach(function (i) { i.duracaoMs = Math.max(0, (i.fim || agora || Date.now()) - i.inicio); });
  return incidentes.sort(function (a,b) { return b.inicio - a.inicio; });
}
function compararPeriodos(verificacoes, tamanho) {
  tamanho = tamanho || 10;
  var atual = verificacoes.slice(-tamanho);
  var anterior = verificacoes.slice(-tamanho * 2, -tamanho);
  var a = estatisticas(atual), b = estatisticas(anterior);
  return { atual: a, anterior: b,
    variacaoMediaMs: a.mediaMs !== null && b.mediaMs !== null ? a.mediaMs - b.mediaMs : null,
    variacaoDisponibilidade: a.disponibilidade !== null && b.disponibilidade !== null ? Math.round((a.disponibilidade-b.disponibilidade)*10)/10 : null };
}
function diagnosticoDisponibilidade(monitor, verificacoes) {
  var ultima = verificacoes[verificacoes.length - 1] || null;
  var falhas = falhasConsecutivas(verificacoes);
  if (!ultima) return { titulo: 'Aguardando primeira verificação', analise: ['Ainda não há medição local para este monitor.'], proximaAcao: 'Verificar agora para iniciar o diagnóstico.' };
  if (ultima.ok && ultima.estado !== 'lento') return { titulo: 'Operacional', analise: ['O endereço respondeu na última verificação.', 'Disponibilidade calculada apenas com o histórico deste navegador.'], proximaAcao: 'Manter o monitoramento e observar tendências de latência.' };
  if (ultima.estado === 'bloqueado') return { titulo: 'Verificação bloqueada pelo site', analise: ['O domínio responde no DNS, mas o site não permite a leitura pelo navegador (CORS/CORP).', 'Isso não confirma queda nem funcionamento da página.'], proximaAcao: 'Abrir o endereço manualmente para confirmar; para monitorar de verdade, o site precisa permitir a verificação ou usar um verificador externo.' };
  if (ultima.estado === 'lento') return { titulo: 'Degradado por lentidão', analise: ['Respondeu em ' + formatarMs(ultima.ms) + ', acima do limite de ' + formatarMs(monitor.limiteMs) + '.', 'Pode ser rede local, distância, carga do serviço ou resposta pesada.'], proximaAcao: 'Repetir a verificação, comparar com outro monitor e investigar latência antes de declarar queda.' };
  if (falhas < FALHAS_PARA_INCIDENTE) return { titulo: 'Falha isolada — aguardando confirmação', analise: [ultima.rotulo + '.', falhas + ' de ' + FALHAS_PARA_INCIDENTE + ' falhas consecutivas necessárias para confirmar queda.', 'Uma falha sozinha pode ser rede local ou instabilidade passageira: ainda não é incidente.'], proximaAcao: 'Aguardar as próximas verificações; só vira alerta/incidente se falhar ' + FALHAS_PARA_INCIDENTE + ' vezes seguidas.' };
  return { titulo: 'Indisponível ou com erro (queda confirmada)', analise: [ultima.rotulo + '.', falhas + ' falha(s) consecutiva(s) no histórico local.', 'O navegador não confirma a causa interna do serviço.'], proximaAcao: 'Verificar conectividade, endereço monitorado, DNS/HTTPS e disponibilidade do serviço em outra rede.' };
}
function formatarDuracao(ms) {
  if (ms < 60000) return Math.max(1, Math.round(ms/1000)) + ' s';
  if (ms < 3600000) return Math.round(ms/60000) + ' min';
  return (ms/3600000).toFixed(1).replace('.', ',') + ' h';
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
    { id: novoId(), nome: 'TIABC Vagas', categoria: 'Site', url: URL_STATUS_TIABC, intervaloSeg: 300, limiteMs: 2000, ativo: true },
    { id: novoId(), nome: 'GitHub', categoria: 'Serviço', url: 'https://github.com/', intervaloSeg: 300, limiteMs: 2000, ativo: true },
    { id: novoId(), nome: 'Example', categoria: 'Site', url: 'https://example.com/', intervaloSeg: 0, limiteMs: 2000, ativo: true }
  ];
}

function chaveUrl(url) {
  var valida = validarUrl(url);
  if (!valida) return String(url || '').toLowerCase();
  var u = new URL(valida);
  return u.protocol + '//' + u.hostname.toLowerCase() + (u.port ? ':' + u.port : '') + u.pathname.replace(/\/+$/, '') + u.search;
}
function semDuplicados(monitores) {
  var vistos = {};
  return monitores.filter(function (m) {
    var chave = chaveUrl(m.url);
    if (vistos[chave]) return false;
    vistos[chave] = true;
    return true;
  });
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
    estado.monitores = semDuplicados((Array.isArray(dados.monitores) ? dados.monitores : []).map(function(m){
      m.categoria = m.categoria || 'Site';
      // Migração: o TIABC Vagas passa a ser conferido pelo endpoint público
      // de status (a página bloqueia leitura externa e gerava falso alarme).
      if (/^https?:\/\/(www\.)?tiabcvagas\.com\.br\/?$/i.test(m.url || '')) m.url = URL_STATUS_TIABC;
      return m;
    }));
    estado.historico = dados.historico || {};
    estado.alertas = (Array.isArray(dados.alertas) ? dados.alertas : []).filter(function(a){ return !/bloqueada pelo site/i.test(a.texto || ''); });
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
          return dominioResolve(url).then(function (resolve) {
            return { tipo: resolve ? 'bloqueado' : 'erro', statusHttp: null, ms: null };
          });
        });
    });
}

// Último recurso: se nem CORS nem no-cors responderam, confere se o
// domínio existe no DNS. Resolveu = o site provavelmente bloqueia a
// verificação (ex.: CORP same-origin); não resolveu = sem resposta.
function dominioResolve(url) {
  try {
    var host = new URL(url).hostname;
    if (host === 'localhost') return Promise.resolve(true);
    return fetch('https://cloudflare-dns.com/dns-query?name=' + encodeURIComponent(host) + '&type=A',
      { headers: { accept: 'application/dns-json' }, cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) { return d.Status === 0 && Array.isArray(d.Answer) && d.Answer.length > 0; })
      .catch(function () { return false; });
  } catch (e) { return Promise.resolve(false); }
}

function ultimaVerificacao(monitorId) {
  var lista = estado.historico[monitorId] || [];
  return lista.length ? lista[lista.length - 1] : null;
}

function registrarAlerta(monitor, texto, gravidade) {
  estado.alertas.unshift({ quando: Date.now(), monitor: monitor.nome, texto: texto, gravidade: gravidade || 'info' });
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

    // Sem alarme falso: queda só alerta após 3 falhas confirmadas seguidas.
    // Falha isolada e bloqueado/inconclusivo nunca geram alerta nem incidente.
    var falhas = falhasConsecutivas(estado.historico[monitor.id]);
    var historicoAntes = (estado.historico[monitor.id] || []).slice(0, -1);
    var falhasAntes = falhasConsecutivas(historicoAntes);
    if (registro.ok === false && falhas === FALHAS_PARA_INCIDENTE) {
      registrarAlerta(monitor, 'Queda confirmada: ' + FALHAS_PARA_INCIDENTE + ' falhas consecutivas (' + registro.rotulo + ') em ' + monitor.url, 'critica');
    } else if (registro.ok && registro.estado === 'lento' && (!anterior || anterior.estado !== 'lento')) {
      registrarAlerta(monitor, 'Respondendo lento: ' + formatarMs(registro.ms), 'media');
    } else if (registro.ok && registro.estado !== 'lento' && falhasAntes >= FALHAS_PARA_INCIDENTE) {
      registrarAlerta(monitor, 'Recuperado: voltou a responder (' + formatarMs(registro.ms) + ').', 'info');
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


function rotuloAtual(monitorId, ultima) {
  if (!ultima) return 'Aguardando';
  if (ultima.ok === false && falhasConsecutivas(estado.historico[monitorId] || [ultima]) < FALHAS_PARA_INCIDENTE)
    return 'Falha isolada — aguardando confirmação';
  return ultima.rotulo;
}
function grupoStatus(ultima, verificacoes) {
  if (!ultima) return 'aguardando';
  if (ultima.ok === null) return 'degradado';
  if (!ultima.ok) return falhasConsecutivas(verificacoes || [ultima]) >= FALHAS_PARA_INCIDENTE ? 'fora' : 'degradado';
  if (ultima.estado === 'lento') return 'degradado';
  return 'online';
}
function monitoresFiltrados() {
  var busca = (el('filtro-busca').value || '').toLowerCase();
  var status = el('filtro-status').value, categoria = el('filtro-categoria').value, ordem = el('filtro-ordem').value;
  var lista = estado.monitores.filter(function(m){
    var ultima = ultimaVerificacao(m.id);
    return (!busca || (m.nome+' '+m.url).toLowerCase().includes(busca)) &&
      (!status || grupoStatus(ultima, estado.historico[m.id]) === status) && (!categoria || (m.categoria||'Site') === categoria);
  });
  lista.sort(function(a,b){
    var ua=ultimaVerificacao(a.id), ub=ultimaVerificacao(b.id);
    var sa=estatisticas(estado.historico[a.id]||[]), sb=estatisticas(estado.historico[b.id]||[]);
    if (ordem==='status') return grupoStatus(ua, estado.historico[a.id]).localeCompare(grupoStatus(ub, estado.historico[b.id]));
    if (ordem==='uptime') return (sa.disponibilidade??101)-(sb.disponibilidade??101);
    if (ordem==='latencia') return (ub&&ub.ms||0)-(ua&&ua.ms||0);
    return a.nome.localeCompare(b.nome);
  });
  return lista;
}
function renderizarMonitores() {
  var lista = el('lista-monitores');
  lista.innerHTML = '';
  var filtrados = monitoresFiltrados();
  el('sem-monitores').hidden = filtrados.length > 0;
  el('sem-monitores').textContent = estado.monitores.length ? 'Nenhum monitor corresponde aos filtros.' : 'Nenhum monitor ainda. Adicione um site acima para começar.';

  filtrados.forEach(function (monitor) {
    var ultima = ultimaVerificacao(monitor.id);
    var stats = estatisticas(estado.historico[monitor.id] || []);
    var estadoAtual = verificando[monitor.id] ? 'verificando' : (ultima ? ultima.estado : 'aguardando');
    var rotulo = verificando[monitor.id] ? 'Verificando…'
      : (!monitor.ativo ? 'Pausado' : (ultima ? rotuloAtual(monitor.id, ultima) : 'Ainda não verificado'));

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
      '<p class="monitor-url">' + escaparHtml(monitor.categoria || 'Site') + ' · ' + escaparHtml(monitor.url) + '</p>' +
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
  var online = 0, problema = 0, todas = [];
  estado.monitores.forEach(function (monitor) {
    var ultima = ultimaVerificacao(monitor.id);
    if (ultima) { if (grupoStatus(ultima, estado.historico[monitor.id]) === 'online') online++; else problema++; }
    todas = todas.concat(estado.historico[monitor.id] || []);
  });
  var stats = estatisticas(todas);
  var incidentes = derivarIncidentes(estado.monitores, estado.historico);
  var ativos = incidentes.filter(function(i){ return !i.recuperado; }).length;
  el('kpi-total').textContent = estado.monitores.length;
  el('kpi-online').textContent = online;
  el('kpi-problema').textContent = problema;
  el('kpi-media').textContent = formatarMs(stats.mediaMs);
  el('kpi-uptime').textContent = stats.disponibilidade === null ? '—' : String(stats.disponibilidade).replace('.', ',') + '%';
  el('kpi-verificacoes').textContent = stats.total;
  el('kpi-incidentes').textContent = ativos + ' / ' + incidentes.length;
  el('kpi-pico').textContent = formatarMs(stats.maxMs);
  renderizarStatus(); renderizarIncidentes(incidentes);
}
function renderizarStatus() {
  var lista = el('lista-status'); lista.innerHTML = '';
  var contagem = { online:0, degradado:0, fora:0, aguardando:0 };
  estado.monitores.forEach(function(m){
    var ultima = ultimaVerificacao(m.id), grupo = grupoStatus(ultima, estado.historico[m.id]); contagem[grupo]++;
    var item = document.createElement('div'); item.className='status-item '+grupo;
    item.innerHTML='<span class="ponto '+(ultima?ultima.estado:'aguardando')+'"></span><strong>'+escaparHtml(m.nome)+'</strong><span>'+escaparHtml(m.categoria||'Site')+'</span><span>'+(ultima?escaparHtml(rotuloAtual(m.id, ultima))+' · '+formatarMs(ultima.ms):'Aguardando')+'</span>';
    lista.appendChild(item);
  });
  el('status-resumo').textContent = contagem.online+' operacional(is), '+contagem.degradado+' degradado(s)/bloqueado(s), '+contagem.fora+' indisponível(is), '+contagem.aguardando+' aguardando.';
}
function renderizarIncidentes(incidentes) {
  incidentes = incidentes || derivarIncidentes(estado.monitores, estado.historico);
  var lista = el('lista-incidentes'); lista.innerHTML='';
  el('sem-incidentes').hidden = incidentes.length > 0;
  incidentes.slice(0,30).forEach(function(i){
    var item=document.createElement('li');
    item.innerHTML='<span class="gravidade '+i.gravidade+'">'+i.gravidade+'</span><span><strong>'+escaparHtml(i.monitor)+'</strong> — '+escaparHtml(i.rotulo)+'<br><small>Início '+horaLegivel(i.inicio)+' · duração '+formatarDuracao(i.duracaoMs)+' · '+(i.recuperado?'recuperado em '+horaLegivel(i.fim):'em andamento')+' · '+i.verificacoes+' verificação(ões)</small></span>';
    lista.appendChild(item);
  });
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

  var pico = Math.max.apply(null, tempos); var indicePico = tempos.indexOf(pico); var xPico = margem.esquerda + (indicePico/(verificacoes.length-1))*areaL; ctx.fillStyle='#d97706'; ctx.fillText('pico '+formatarMs(pico), Math.min(xPico, largura-110), margem.topo+10);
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
    el('detalhe-stats').innerHTML = ''; el('comparacao-periodos').innerHTML=''; el('diagnostico').innerHTML='';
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
    '<span>Pico de latência <strong>' + formatarMs(stats.maxMs) + '</strong></span>' +
    '<span>Falhas consecutivas <strong>' + falhasConsecutivas(verificacoes) + '</strong></span>';
  var comp = compararPeriodos(verificacoes, 10);
  el('comparacao-periodos').innerHTML = '<strong>Comparação de períodos</strong> (últimas 10 x 10 anteriores): média ' + formatarMs(comp.atual.mediaMs) + ' x ' + formatarMs(comp.anterior.mediaMs) + (comp.variacaoMediaMs===null?'':' ('+(comp.variacaoMediaMs>0?'+':'')+formatarMs(Math.abs(comp.variacaoMediaMs))+(comp.variacaoMediaMs>0?' mais lento)':comp.variacaoMediaMs<0?' mais rápido)':')')) + ' · disponibilidade ' + (comp.atual.disponibilidade??'—') + '% x ' + (comp.anterior.disponibilidade??'—') + '%';
  var diag = diagnosticoDisponibilidade(monitor, verificacoes);
  el('diagnostico').innerHTML = '<h3>Diagnóstico de disponibilidade</h3><p><strong>'+escaparHtml(diag.titulo)+'</strong></p><ul>'+diag.analise.map(function(a){return '<li>'+escaparHtml(a)+'</li>';}).join('')+'</ul><p><strong>Próxima ação sugerida:</strong> '+escaparHtml(diag.proximaAcao)+'</p>';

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
    item.innerHTML = '<span class="gravidade '+(alerta.gravidade||'info')+'">'+(alerta.gravidade||'info')+'</span><span class="alerta-hora">' + horaLegivel(alerta.quando) + '</span>' +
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
    estado.monitores = semDuplicados(dados.monitores.filter(function (m) {
      return m && m.nome && validarUrl(m.url);
    }).map(function (m) {
      return {
        id: m.id || novoId(), nome: String(m.nome).slice(0, 60), categoria: m.categoria || 'Site', url: validarUrl(m.url),
        intervaloSeg: Number(m.intervaloSeg) || 0, limiteMs: Number(m.limiteMs) || 2000,
        ativo: m.ativo !== false
      };
    }));
    estado.historico = dados.historico || {};
    estado.alertas = (Array.isArray(dados.alertas) ? dados.alertas : []).filter(function(a){ return !/bloqueada pelo site/i.test(a.texto || ''); });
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

  ['filtro-busca','filtro-status','filtro-categoria','filtro-ordem'].forEach(function(id){ el(id).addEventListener('input', renderizarMonitores); el(id).addEventListener('change', renderizarMonitores); });
  el('form-monitor').addEventListener('submit', function (evento) {
    evento.preventDefault();
    var nome = el('campo-nome').value.trim();
    var url = validarUrl(el('campo-url').value);
    var erro = el('erro-form');
    if (!nome) { erro.textContent = 'Dê um nome ao monitor.'; erro.hidden = false; return; }
    if (!url) { erro.textContent = 'Endereço inválido. Use algo como https://exemplo.com.br'; erro.hidden = false; return; }
    if (estado.monitores.some(function (m) { return chaveUrl(m.url) === chaveUrl(url); })) {
      erro.textContent = 'Esse endereço já está sendo monitorado.'; erro.hidden = false; return;
    }
    erro.hidden = true;
    var monitor = {
      id: novoId(), nome: nome, categoria: el('campo-categoria').value, url: url,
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
    escaparCsv: escaparCsv, derivarIncidentes: derivarIncidentes, falhasConsecutivas: falhasConsecutivas, compararPeriodos: compararPeriodos, diagnosticoDisponibilidade: diagnosticoDisponibilidade, formatarDuracao: formatarDuracao, gravidadeDe: gravidadeDe, chaveUrl: chaveUrl, semDuplicados: semDuplicados, FALHAS_PARA_INCIDENTE: FALHAS_PARA_INCIDENTE, URL_STATUS_TIABC: URL_STATUS_TIABC, grupoStatus: grupoStatus
  };
}
