// Marcha de corrida realista (canela): giro sagital com balanço positivo e dois picos negativos
// (saída do pé e final do balanço), impacto no contato. axis: [x, y, z] do eixo sagital no sensor.
const bump = (ph, c, w) => Math.exp(-0.5 * ((ph - c) / w) ** 2);
function gait({ T = 0.75, swing = 500, toeOff = -260, term = -200, impact = 4, axis = [0, 1, 0], leak = 0.15 } = {}) {
  const n = Math.hypot(...axis), ax = axis.map(v => v / n);
  return t => {
    const ph = (t % T) / T;
    const w = swing * bump(ph, 0.70, 0.08) + toeOff * bump(ph, 0.38, 0.04) + term * bump(ph, 0.96, 0.03) + term * bump(ph, -0.04, 0.03);
    const imp = impact * (bump(ph, 0.01, 0.015) + bump(ph, 1.01, 0.015));
    const sw = 0.8 * Math.sin(2 * Math.PI * ph);
    // giro no eixo sagital + um pouco de vazamento em outro eixo
    return [sw + imp * 0.3, 0.2 * sw, 1 + imp, ax[0] * w + leak * w * ax[1], ax[1] * w, ax[2] * w];
  };
}
module.exports = { gait };
