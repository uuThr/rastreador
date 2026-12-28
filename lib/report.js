// Monta o texto (e o JSON) do link de leitura a partir das linhas de shared_activities().
// Pensado pra ser lido por uma IA de treino: rótulos claros, unidades em tudo, uma atividade por bloco.
const Analysis = require('../public/analysis.js');

const dec = (v, n = 1) => (Number.isFinite(v) ? v : 0).toFixed(n).replace('.', ',');
const km = m => dec((m || 0) / 1000, 2) + ' km';
const kmh = v => dec(v, 1) + ' km/h';
const hms = s => {
  s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(r).padStart(2, '0');
};
const pace = secPerKm => (!Number.isFinite(secPerKm) || secPerKm <= 0 || secPerKm > 1800) ? '–'
  : Math.floor(secPerKm / 60) + "'" + String(Math.round(secPerKm % 60)).padStart(2, '0') + '"/km';
const n0 = v => v == null ? '–' : String(Math.round(v));

function when(iso, tz) {
  const d = new Date(iso);
  const opt = { timeZone: tz || 'America/Sao_Paulo', weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' };
  try { return d.toLocaleString('pt-BR', opt); } catch (_) { return d.toLocaleString('pt-BR', { ...opt, timeZone: 'America/Sao_Paulo' }); }
}

/* uma atividade → objeto enxuto (é o que vai no .json e o que o texto usa) */
function activity(row) {
  const a = row.metrics || {};
  const dist = a.dist != null ? a.dist : row.distance_m, dur = a.dur || row.duration_s || 0;
  const kc = Analysis.kcal(a, row.weight_kg);
  return {
    inicio: row.started_at,
    modo: row.mode === 1 ? 'corrida' : 'futebol',
    distancia_m: Math.round(dist || 0),
    distancia_gps_celular_m: row.gps_dist != null ? Math.round(row.gps_dist) : null,
    duracao_s: Math.round(dur),
    em_movimento_s: a.moveS != null ? a.moveS : null,
    parado_s: a.restS != null ? a.restS : null,
    caminhando_s: a.walkS != null ? a.walkS : null,
    pace_medio_s_km: dist > 0 ? Math.round(dur / (dist / 1000)) : null,
    kmh_medio: a.vavg != null ? +a.vavg.toFixed(1) : null,
    kmh_max: a.vmax != null ? +a.vmax.toFixed(1) : null,
    passos: a.steps != null ? a.steps : null,
    cadencia_passos_min: a.cad != null ? a.cad : null,
    passada_m: dist && a.strides ? +(dist / a.strides).toFixed(2) : null,
    piques: a.sprints != null ? a.sprints : null,
    piques_lista: (a.sprList || []).map(p => ({ inicio_s: p.t, duracao_s: p.dur, metros: Math.round(p.dist), kmh_medio: +(p.vavg * 3.6).toFixed(1), kmh_max: +(p.vmax * 3.6).toFixed(1), ate_o_topo_s: p.ramp != null ? p.ramp : null })),
    descanso_medio_entre_piques_s: a.recAvg ? Math.round(a.recAvg) : null,
    aceleracoes: a.accels != null ? a.accels : null,
    metros_acima_19_8_kmh: a.hsDist != null ? Math.round(a.hsDist) : null,
    zonas_s: a.zones ? Object.fromEntries(Analysis.ZONES.map((z, i) => [z.n, a.zones[i] || 0])) : null,
    parciais_km_s: a.splits || [],
    calorias_estimadas: kc,
    carga: a.load != null ? Math.round(a.load) : null,
    maior_impacto_g: a.maxa != null ? +a.maxa.toFixed(1) : null,
    ...(row.mode === 1 ? {} : { passes: a.passes != null ? a.passes : null, chutes: a.shots != null ? a.shots : null, mudancas_de_direcao: a.dirs != null ? a.dirs : null, saltos: a.jumps != null ? a.jumps : null }),
    fonte: row.source || null,
  };
}

function text(rows) {
  const tz = rows[0] && rows[0].tz, kg = rows[0] && rows[0].weight_kg;
  const acts = rows.map(activity);
  const tot = m => acts.filter(x => !m || x.modo === m);
  const sum = (l, k) => l.reduce((s, x) => s + (x[k] || 0), 0);
  const L = [];
  L.push('RASTREADOR — atividades (somente leitura)');
  L.push('Sensor no tornozelo (acelerômetro + giroscópio). Distância, velocidade, piques e acelerações vêm do sensor, igual em futebol e corrida; o GPS do celular é só referência.');
  L.push('Pique = esforço de pelo menos 3 s acima de 12 km/h e ≥ 1,4× o ritmo dos 30 s anteriores. Aceleração = ganho de ≥ 3,6 km/h em até 2 s (medido passada a passada). Zonas de velocidade nas faixas da STATSports. Calorias estimadas pela velocidade' + (kg ? ' e pelo peso (' + dec(kg, 1) + ' kg)' : ' (peso não informado)') + ', sem batimento cardíaco.');
  L.push('');
  L.push('RESUMO: ' + acts.length + ' atividade(s)');
  for (const m of ['corrida', 'futebol']) {
    const l = tot(m); if (!l.length) continue;
    L.push('- ' + m + ': ' + l.length + ' · ' + km(sum(l, 'distancia_m')) + ' · ' + hms(sum(l, 'duracao_s')) + ' · ' + sum(l, 'piques') + ' piques');
  }
  acts.forEach((x, i) => {
    const r = rows[i];
    L.push('');
    L.push('== ' + when(r.started_at, tz) + ' — ' + x.modo.toUpperCase() + ' ==');
    L.push('Distância: ' + km(x.distancia_m) + (x.distancia_gps_celular_m != null ? ' (GPS do celular: ' + km(x.distancia_gps_celular_m) + ')' : '') +
      ' · Duração: ' + hms(x.duracao_s) + (x.em_movimento_s != null ? ' · Em movimento: ' + hms(x.em_movimento_s) : ''));
    L.push('Pace médio: ' + pace(x.pace_medio_s_km) + ' · Velocidade média: ' + kmh(x.kmh_medio) + ' · Máxima: ' + kmh(x.kmh_max));
    L.push('Passos: ' + n0(x.passos) + ' · Cadência: ' + n0(x.cadencia_passos_min) + ' passos/min' + (x.passada_m ? ' · Passada: ' + dec(x.passada_m, 2) + ' m' : ''));
    L.push('Tempo parado: ' + hms(x.parado_s) + ' · Caminhando: ' + hms(x.caminhando_s));
    L.push('Piques: ' + n0(x.piques) + (x.descanso_medio_entre_piques_s ? ' · Descanso médio entre piques: ' + x.descanso_medio_entre_piques_s + ' s' : '') +
      ' · Acelerações: ' + n0(x.aceleracoes) + ' · Metros acima de 19,8 km/h: ' + n0(x.metros_acima_19_8_kmh));
    x.piques_lista.forEach((p, k) => L.push('  pique ' + (k + 1) + ': aos ' + hms(p.inicio_s) + ', ' + p.duracao_s + ' s, ' + p.metros + ' m, média ' + kmh(p.kmh_medio) + ', máx ' + kmh(p.kmh_max) +
      (p.ate_o_topo_s != null ? ', ' + dec(p.ate_o_topo_s, 1) + ' s até o topo' : '')));
    if (x.zonas_s) {
      const t = Object.values(x.zonas_s).reduce((s, v) => s + v, 0) || 1;
      L.push('Zonas: ' + Analysis.ZONES.map(z => z.n + ' ' + hms(x.zonas_s[z.n]) + ' (' + Math.round(x.zonas_s[z.n] / t * 100) + '%)').join(' · '));
    }
    if (x.parciais_km_s.length) L.push('Parciais por km: ' + x.parciais_km_s.map((s, k) => (k + 1) + 'º ' + pace(s)).join(' · '));
    if (x.modo === 'futebol') L.push('Passes (estimado): ' + n0(x.passes) + ' · Chutes (estimado): ' + n0(x.chutes) + ' · Mudanças de direção: ' + n0(x.mudancas_de_direcao) + ' · Saltos: ' + n0(x.saltos));
    L.push('Calorias (estimado): ' + (x.calorias_estimadas != null ? x.calorias_estimadas + ' kcal' : '–') + ' · Carga: ' + n0(x.carga) + ' · Maior impacto: ' + dec(x.maior_impacto_g, 1) + ' g');
  });
  return L.join('\n') + '\n';
}

module.exports = { activity, text };
