// Testes da lógica do Pulse Monitor: node tests/pulse.test.mjs
import { createRequire } from 'node:module';
import assert from 'node:assert';

const require = createRequire(import.meta.url);
const { validarUrl, classificar, estatisticas, formatarMs, gerarCsv, podarHistorico } =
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

console.log(`\n${total} verificações aprovadas.`);
