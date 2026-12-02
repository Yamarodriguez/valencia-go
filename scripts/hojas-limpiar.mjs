/**
 * hojas-limpiar.mjs — quita de las hojas reunidas (/css/r-<hash>.css, las
 * escribe scripts/hojas.mjs) las reglas que ninguna pagina puede usar.
 * Va DESPUES de hojas.mjs (orden de compilacion de Netlify y gancho pre-push).
 *
 *   node scripts/hojas-limpiar.mjs [--seco]
 *
 * Cada pagina pide unos 750 KB de hojas antes de pintarse, casi todo de
 * complementos de WordPress que ya no hacen nada (Instagram, lista de deseos,
 * Stripe, PayPal, Contact Form 7…) y de los ~1.600 iconos de Font Awesome
 * (la web usa 9). Una regla se queda si TODAS las clases e ids de su selector
 * aparecen en alguna parte de lo que la web sirve: el HTML de las paginas
 * (tambien dentro de data-settings, de donde Elementor saca las animaciones)
 * y los guiones de public/ (las clases que pone JavaScript: menu, carrusel,
 * cabecera pegajosa, aviso de cookies…). Ante la duda se queda: selectores con
 * :is(), :has() o caracteres escapados, @keyframes y @font-face no se tocan,
 * y velocidad.json "hojas_limpiar.conservar" guarda familias enteras por
 * expresion regular. El orden de las reglas no cambia.
 *
 * Informe en informes/hojas-limpiar.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';

const RAIZ = path.resolve('.');
const PUBLICO = path.join(RAIZ, 'public');
const SECO = process.argv.includes('--seco');
const velocidad = JSON.parse(fs.readFileSync(path.join(RAIZ, 'src', 'data', 'velocidad.json'), 'utf8'));
const cfg = velocidad.hojas_limpiar || {};
if (!velocidad.activo || !cfg.activo) { console.log('hojas-limpiar: desactivado en velocidad.json'); process.exit(0); }
const conservar = (cfg.conservar || []).map((r) => new RegExp(r));

// ------------------------------------------------ palabras que la web usa
const usadas = new Set();
const anotar = (texto) => { for (const m of texto.matchAll(/[A-Za-z_][\w-]*/g)) usadas.add(m[0]); };
const recorrer = (dir, ext, fn) => {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) recorrer(p, ext, fn);
    else if (ext.test(e.name)) fn(p);
  }
};
let ficherosLeidos = 0;
const leer = (p) => { anotar(fs.readFileSync(p, 'utf8')); ficherosLeidos++; };
recorrer(path.join(RAIZ, 'src'), /\.(html|astro|js|mjs|json)$/, leer);
recorrer(PUBLICO, /\.(js|mjs|html)$/, leer);

// ---------------------------------------------------------- un selector
const sirve = (sel) => {
  if (/\\|:(is|has|matches|-webkit-any|-moz-any)\(/i.test(sel)) return true;
  let s = sel
    .replace(/:(not|where)\((?:[^()]|\([^()]*\))*\)/gi, '') // lo de dentro de :not()/:where() no hace falta que exista
    .replace(/\[[^\]]*\]/g, '')
    .replace(/::?[\w-]+(\((?:[^()]|\([^()]*\))*\))?/g, '');
  const nombres = [...s.matchAll(/[.#](-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
  return nombres.every((n) => usadas.has(n) || conservar.some((r) => r.test(n)));
};

// -------------------------------------------------------------- las hojas
const DIR = path.join(PUBLICO, 'css');
const hojas = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => /^r-[0-9a-f]+\.css$/.test(f)) : [];
let antes = 0, despues = 0, reglasFuera = 0, reglasTotal = 0;
const fuera = new Map(); // clase -> veces (para el informe)
for (const f of hojas) {
  const fichero = path.join(DIR, f);
  const css = fs.readFileSync(fichero, 'utf8');
  let raiz;
  try { raiz = postcss.parse(css); } catch (e) { console.log(`  ${f}: no se puede leer (${e.reason || e.message}), se deja`); continue; }
  raiz.walkRules((regla) => {
    if (regla.parent && regla.parent.type === 'atrule' && /keyframes$/i.test(regla.parent.name)) return;
    reglasTotal++;
    const sels = regla.selectors;
    const quedan = sels.filter(sirve);
    for (const s of sels.filter((x) => !quedan.includes(x))) {
      for (const m of s.matchAll(/[.#](-?[_a-zA-Z][\w-]*)/g)) if (!usadas.has(m[1]) && !conservar.some((r) => r.test(m[1]))) fuera.set(m[1], (fuera.get(m[1]) || 0) + 1);
    }
    if (!quedan.length) { regla.remove(); reglasFuera++; }
    else if (quedan.length < sels.length) regla.selectors = quedan;
  });
  // @media/@supports que se han quedado vacios
  let cambio = true;
  while (cambio) {
    cambio = false;
    raiz.walkAtRules((a) => {
      if (/^(media|supports|container|layer)$/i.test(a.name) && a.nodes && !a.nodes.some((n) => n.type !== 'comment')) { a.remove(); cambio = true; }
    });
  }
  const nuevo = raiz.toString();
  antes += css.length; despues += nuevo.length;
  if (!SECO) fs.writeFileSync(fichero, nuevo);
}

const kb = (b) => (b / 1024).toFixed(0) + ' KB';
fs.mkdirSync(path.join(RAIZ, 'informes'), { recursive: true });
fs.writeFileSync(path.join(RAIZ, 'informes', 'hojas-limpiar.md'), [
  `# Hojas limpias — ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, '',
  `${hojas.length} hojas reunidas: ${kb(antes)} -> ${kb(despues)}. Reglas quitadas: ${reglasFuera} de ${reglasTotal}. Ficheros leidos para saber que se usa: ${ficherosLeidos}.`, '',
  '## Clases e ids que no usa ninguna pagina (las 150 que mas reglas tenian)',
  ...[...fuera].sort((a, b) => b[1] - a[1]).slice(0, 150).map(([c, n]) => `- ${c} (${n})`),
].join('\n') + '\n');
console.log(`hojas-limpiar: ${hojas.length} hojas, ${kb(antes)} -> ${kb(despues)}; ${reglasFuera} de ${reglasTotal} reglas fuera${SECO ? ' (en seco)' : ''}`);
