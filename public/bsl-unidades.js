/* bsl-unidades.js
 * Conversión entre el talle de la bota (EU, BR, USA, Japón, China) y el BSL (largo de suela, en mm).
 *
 * IMPORTANTE: el talle (mondopoint) mide el interior de la bota, cerca del largo del pie. El BSL mide la suela
 * por fuera y es unos 45 a 60 mm más largo. En los datos de un fabricante: talle 27,5 -> BSL 325 mm; 29,5 -> 342 mm.
 * Por eso todo se calcula así:
 *     BSL (mm) = largo del pie (mm) + HOLGURA_BOTA
 * Es una estimación (±10 mm): el BSL estampado en la bota siempre manda.
 *
 * Fórmulas del talle -> largo del pie (aproximadas, varían según la marca):
 *   EU  = (largo_pie_cm + 1.5) * 1.5            (punto de París)
 *   USA hombre = largo_pie_pulg * 3 - 22         (USA mujer = hombre + 1.5)
 *   BR  = EU - 1
 *   JP  = largo del pie en cm (se escribe 二十七 = 27 cm)
 *   CN  = talle 码 basado en EU (se escribe 四十三码 = 43)
 */

const HOLGURA_BOTA = 50; // mm que suma la suela de una bota de esquí al largo del pie (estimación)

const KANJI = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

// Entero 0-999 -> kanji (43 -> 四十三, 270 -> 二百七十)
function aKanji(n) {
  n = Math.round(n);
  if (n === 0) return KANJI[0];
  const c = Math.floor(n / 100), d = Math.floor((n % 100) / 10), u = n % 10;
  let s = '';
  if (c) s += (c > 1 ? KANJI[c] : '') + '百';
  if (d) s += (d > 1 ? KANJI[d] : '') + '十';
  if (u) s += KANJI[u];
  return s;
}

// 27.5 -> 二十七点五 ; 43 -> 四十三
function numeroEnKanji(x) {
  const entero = Math.floor(x);
  const medio = Math.round((x - entero) * 10);
  return aKanji(entero) + (medio ? '点' + KANJI[medio] : '');
}

const aMedio = (x) => Math.round(x * 2) / 2;

// Talle -> largo del pie en mm
const A_PIE_MM = {
  eu: (v) => (v / 1.5 - 1.5) * 10,
  br: (v) => ((v + 1) / 1.5 - 1.5) * 10,
  usa: (v) => ((v + 22) / 3) * 25.4,        // talle de hombre
  usaw: (v) => ((v - 1.5 + 22) / 3) * 25.4, // talle de mujer
  jp: (v) => v * 10,                          // cm
  cn: (v) => (v / 1.5 - 1.5) * 10,
};

// Valor en la unidad elegida -> BSL en mm. En "mm" el valor ya es el BSL; en los talles se estima.
function convertirAMm(valor, unidad) {
  if (!isFinite(valor) || valor <= 0) return NaN;
  if (unidad === 'mm') return Math.round(valor);
  const f = A_PIE_MM[unidad];
  if (!f) return NaN;
  return Math.round(f(valor) + HOLGURA_BOTA);
}

// BSL en mm -> talle aproximado en cada sistema (se calcula desde el largo del pie estimado)
function desdeMm(bsl) {
  const pie = bsl - HOLGURA_BOTA;
  const cm = pie / 10;
  const eu = aMedio((cm + 1.5) * 1.5);
  const usaH = aMedio((pie / 25.4) * 3 - 22);
  const jp = aMedio(cm);
  return {
    mm: bsl,
    pie,
    eu,
    br: eu - 1,
    usa: usaH,
    usaMujer: usaH + 1.5,
    jp,
    jpKanji: numeroEnKanji(jp) + 'センチ',
    cn: eu,
    cnKanji: numeroEnKanji(eu) + '码',
  };
}

if (typeof module !== 'undefined') module.exports = { convertirAMm, desdeMm, numeroEnKanji, HOLGURA_BOTA };
