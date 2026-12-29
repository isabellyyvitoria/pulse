// Testes da lógica do Pulse Monitor: node tests/pulse.test.mjs
import { createRequire } from 'node:module';
import assert from 'node:assert';

const require = createRequire(import.meta.url);
const { validarUrl, classificar, estatisticas, formatarMs, gerarCsv, podarHistorico, derivarIncidentes, falhasConsecutivas, compararPeriodos, diagnosticoDisponibilidade, formatarDuracao, gravidadeDe, semDuplicados, URL_STATUS_TIABC, grupoStatus } =
  require('../script.js');

let total = 0;
function verifica(nome, fn) {
  fn();
  total++;
  console.log('ok -', nome);
}

verifica('URL completa é aceita', () => {
  assert.equal(validarUrl('https://tiabcvagas.com.br'), 'https://tiabcvagas.com.br/');
});
verifica('URL sem protocolo ganha https', () => {
  assert.equal(validarUrl('example.com'), 'https://example.com/');
});
verifica('texto inválido é recusado', () => {
  assert.equal(validarUrl('não é url'), null);
  assert.equal(validarUrl(''), null);
  assert.equal(validarUrl('ftp://example.com'), null);
});
verifica('HTTP 200 rápido é online', () => {
  const r = classificar({ tipo: 'http', statusHttp: 200, ms: 320 }, 2000);
  assert.equal(r.estado, 'online');
  assert.equal(r.ok, true);
});
verifica('HTTP 200 acima do limite é lento, mas online', () => {
  const r = classificar({ tipo: 'http', statusHttp: 200, ms: 3500 }, 2000);
  assert.equal(r.estado, 'lento');
  assert.equal(r.ok, true);
});
verifica('HTTP 404 é atenção', () => {
  const r = classificar({ tipo: 'http', statusHttp: 404, ms: 200 }, 2000);
  assert.equal(r.estado, 'atencao');
  assert.equal(r.ok, false);
});
verifica('HTTP 500 é fora', () => {
  const r = classificar({ tipo: 'http', statusHttp: 500, ms: 200 }, 2000);
  assert.equal(r.estado, 'fora');
  assert.equal(r.ok, false);
});
verifica('resposta opaca (CORS) conta como respondeu', () => {
  const r = classificar({ tipo: 'opaco', statusHttp: null, ms: 450 }, 2000);
  assert.equal(r.estado, 'opaco');
  assert.equal(r.ok, true);
});
verifica('sem resposta é fora', () => {
  const r = classificar({ tipo: 'erro', statusHttp: null, ms: null }, 2000);
  assert.equal(r.estado, 'fora');
  assert.equal(r.ok, false);
});
verifica('estatísticas calculam disponibilidade e média', () => {
  const stats = estatisticas([
    { ok: true, ms: 100 }, { ok: true, ms: 300 }, { ok: false, ms: null }, { ok: true, ms: 200 }
  ]);
  assert.equal(stats.total, 4);
  assert.equal(stats.disponibilidade, 75);
  assert.equal(stats.mediaMs, 200);
  assert.equal(stats.minMs, 100);
  assert.equal(stats.maxMs, 300);
});
verifica('estatísticas vazias não quebram', () => {
  const stats = estatisticas([]);
  assert.equal(stats.disponibilidade, null);
  assert.equal(stats.mediaMs, null);
});
verifica('formatação de tempo', () => {
  assert.equal(formatarMs(450), '450 ms');
  assert.equal(formatarMs(1500), '1,50 s');
  assert.equal(formatarMs(null), '—');
});
verifica('CSV sai com cabeçalho e linhas', () => {
  const csv = gerarCsv(
    [{ id: 'a', nome: 'Site; Teste', url: 'https://example.com/' }],
    { a: [{ quando: 0, estado: 'online', statusHttp: 200, ms: 123.4 }] }
  );
  const linhas = csv.split('\n');
  assert.equal(linhas[0], 'monitor;url;data_hora;estado;http;tempo_ms');
  assert.ok(linhas[1].startsWith('"Site; Teste";https://example.com/;'));
  assert.ok(linhas[1].endsWith(';online;200;123'));
});
verifica('histórico é podado no limite', () => {
  const lista = Array.from({ length: 10 }, (_, i) => i);
  assert.deepEqual(podarHistorico(lista, 4), [6, 7, 8, 9]);
  assert.deepEqual(podarHistorico([1, 2], 4), [1, 2]);
});

verifica('incidente registra início, duração e recuperação', () => {
  const inc = derivarIncidentes([{id:'a',nome:'API'}], {a:[
    {quando:0,estado:'online',ok:true,ms:100,rotulo:'Online'},
    {quando:60000,estado:'fora',ok:false,ms:null,rotulo:'Sem resposta'},
    {quando:120000,estado:'fora',ok:false,ms:null,rotulo:'Sem resposta'},
    {quando:150000,estado:'fora',ok:false,ms:null,rotulo:'Sem resposta'},
    {quando:180000,estado:'online',ok:true,ms:120,rotulo:'Online'}]}, 180000);
  assert.equal(inc.length,1); assert.equal(inc[0].duracaoMs,120000); assert.equal(inc[0].verificacoes,3); assert.equal(inc[0].recuperado,true); assert.equal(inc[0].gravidade,'critica');
});
verifica('incidente em andamento e lentidão', () => {
  const inc = derivarIncidentes([{id:'a',nome:'Site'}], {a:[{quando:0,estado:'lento',ok:true,ms:3000,rotulo:'Lento'},{quando:30000,estado:'lento',ok:true,ms:3200,rotulo:'Lento'},{quando:60000,estado:'lento',ok:true,ms:3100,rotulo:'Lento'}]}, 90000);
  assert.equal(inc[0].recuperado,false); assert.equal(inc[0].duracaoMs,90000); assert.equal(inc[0].gravidade,'media');
});
verifica('falhas consecutivas e gravidade', () => {
  assert.equal(falhasConsecutivas([{ok:true},{ok:false},{ok:false},{ok:false}]),3);
  assert.equal(gravidadeDe({estado:'atencao',ok:false}),'alta');
});
verifica('comparação de períodos', () => {
  const lista=[...Array(10)].map(()=>({ok:true,ms:1000})).concat([...Array(10)].map(()=>({ok:true,ms:500})));
  const c=compararPeriodos(lista,10); assert.equal(c.variacaoMediaMs,-500); assert.equal(c.variacaoDisponibilidade,0);
});
verifica('diagnóstico sugere próxima ação sem inventar causa', () => {
  const d=diagnosticoDisponibilidade({limiteMs:2000},Array(3).fill({estado:'fora',ok:false,ms:null,rotulo:'Sem resposta'}));
  assert.match(d.proximaAcao,/Verificar conectividade/); assert.match(d.analise.join(' '),/não confirma a causa/);
});
verifica('duração legível', () => { assert.equal(formatarDuracao(90000),'2 min'); });

// Regressões: site que bloqueia verificação (CORS/CORP) não é queda,
// duplicados por URL são removidos.
  const b = classificar({ tipo: 'bloqueado', statusHttp: null, ms: null }, 2000);
  verifica('bloqueado é inconclusivo, não queda', () => { assert.equal(b.estado, 'bloqueado'); assert.equal(b.ok, null); });
  const st = estatisticas([{ ok: true, ms: 100 }, { ok: null, ms: null }]);
  verifica('disponibilidade ignora inconclusivos', () => assert.equal(st.disponibilidade, 100));
  const lista = semDuplicados([
    { nome: 'TIABC Vagas', url: 'https://tiabcvagas.com.br/' },
    { nome: 'TIABC Vagas', url: 'https://tiabcvagas.com.br' },
    { nome: 'GitHub', url: 'https://github.com/' }
  ]);
  verifica('duplicado por URL removido', () => assert.equal(lista.length, 2));



verifica('falha isolada e 2 seguidas não viram incidente', () => {
  const m=[{id:'a',nome:'Site'}];
  assert.equal(derivarIncidentes(m,{a:[{quando:0,estado:'fora',ok:false,rotulo:'Sem resposta'}]}).length,0);
  assert.equal(derivarIncidentes(m,{a:[0,1].map(i=>({quando:i,estado:'fora',ok:false,rotulo:'Sem resposta'}))}).length,0);
  assert.equal(grupoStatus({ok:false,estado:'fora'},[{ok:false}]),'degradado');
});
verifica('bloqueado/inconclusivo nunca vira incidente e quebra confirmação', () => {
  const m=[{id:'a',nome:'Site'}];
  const seq=[{ok:false},{ok:false},{ok:null,estado:'bloqueado'},{ok:false},{ok:false}].map((v,i)=>({quando:i,estado:v.estado||'fora',rotulo:'x',...v}));
  assert.equal(derivarIncidentes(m,{a:seq}).length,0);
  assert.equal(derivarIncidentes(m,{a:[{quando:0,estado:'bloqueado',ok:null,rotulo:'Bloqueado'}]}).length,0);
});
verifica('monitor padrão TIABC usa endpoint de status', () => {
  assert.equal(URL_STATUS_TIABC,'https://tiabcvagas.com.br/api/status');
});
console.log(`\n${total} verificações aprovadas.`);
