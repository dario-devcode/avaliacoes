import { T } from './textos.js';

const sb = supabase.createClient(CONFIG.url, CONFIG.clavePublica);
const $app = document.getElementById('app'), $globo = document.getElementById('globo');

const MIN_PUNTO = 20;     // con menos reseñas o comentarios no se dibuja el punto
const MIN_COMPARAR = 30;  // reseñas por plataforma y año para comparar dos periodos
const PAGINA = 20;
const MIN_MENCIONES = 10; // con menos, un sector no entra en fuertes ni débiles
const FUERTE = 3;         // elogios por cada queja

let idioma = leer('idioma') || (navigator.language.startsWith('pt') ? 'pt' : 'es');
let t = T[idioma];
let datos = null, usuario = null;
const est = { periodo: '12', plataforma: '', sector: '', tipo: '' };

function leer(k) { try { return localStorage.getItem(k); } catch { return null; } }
function guardar(k, v) { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } }

/* ---------- utilidades ---------- */
const SVG = new Set(['svg', 'line', 'path', 'circle', 'text', 'rect', 'g']);
function h(tag, atr = {}, ...hijos) {   // siempre texto, nunca HTML: el contenido viene de desconocidos
  const e = SVG.has(tag) ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(atr)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') for (const [p, x] of Object.entries(v)) e.style.setProperty(p, x);
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...hijos.flat().filter(x => x != null && x !== false));
  return e;
}
const loc = () => (idioma === 'pt' ? 'pt-BR' : 'es-ES');
const ent = n => n.toLocaleString(loc(), { useGrouping: 'always' });
const dec = (n, d = 1) => n.toLocaleString(loc(), { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
const suma = (xs, k) => xs.reduce((s, x) => s + Number(x[k]), 0);
const masMeses = (mes, n) => { const d = new Date(mes + 'T00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
const fecha = (iso, op) => new Date(iso + 'T00:00Z').toLocaleDateString(loc(), { timeZone: 'UTC', ...op });
const nomSector = c => datos.sectores.get(c)?.[idioma === 'pt' ? 'nombre_pt' : 'nombre_es'] ?? c;

/* ---------- datos ---------- */
async function todo(vista, ...orden) {   // la API entrega como mucho 1.000 filas por petición
  const filas = [];
  for (;;) {
    let q = sb.from(vista).select('*');
    for (const o of orden) q = q.order(o);
    const { data, error } = await q.range(filas.length, filas.length + 999);
    if (error) throw error;
    filas.push(...data);
    if (data.length < 1000) return filas;
  }
}
async function cargarDatos() {
  const [mes, sec, sectores, plataformas, cargas, consejos] = await Promise.all([
    todo('v_mes', 'mes', 'plataforma'), todo('v_mes_sector', 'mes', 'plataforma', 'sector'),
    todo('sectores', 'codigo'), todo('plataformas', 'nombre'),
    sb.from('cargas').select('hecha_en').order('id', { ascending: false }).limit(1).then(r => { if (r.error) throw r.error; return r.data; }),
    todo('consejos', 'sector').catch(e => { console.error(e); return []; }),   // sin consejos, el resto de la página sigue sirviendo
  ]);
  datos = { consejos, mes, sec, sectores: new Map(sectores.map(s => [s.codigo, s])), plataformas, ultima: mes.at(-1)?.mes, carga: cargas[0]?.hecha_en };
}

function rango(p = est.periodo) {        // [desde, hasta), siempre meses enteros
  const fin = masMeses(datos.ultima, 1);
  if (p === 'todo') return [datos.mes[0].mes, fin];
  if (p.length === 4) return [`${p}-01-01`, `${+p + 1}-01-01`];
  return [masMeses(fin, -p), fin];
}
function anterior([a, b]) {
  const n = (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
  return [masMeses(a, -n), a];
}
const filtrar = (filas, [a, b]) => filas.filter(f => f.mes >= a && f.mes < b && (!est.plataforma || f.plataforma === est.plataforma));
function totales(r) {
  const f = filtrar(datos.mes, r), n = suma(f, 'resenas');
  return { n, media: n ? suma(f, 'suma_nota10') / n : null, com: suma(f, 'con_comentario'), que: suma(f, 'con_queja') };
}
// Solo se comparan periodos en los que están las mismas plataformas; si no, el cambio sería de fuente y no del hotel.
function comparable(r) {
  const cuenta = x => { const m = {}; for (const f of filtrar(datos.mes, x)) m[f.plataforma] = (m[f.plataforma] || 0) + f.resenas; return m; };
  const ps = Object.keys(cuenta(r)), [a] = anterior(r), anios = [];
  for (let m = a; m < r[1]; m = masMeses(m, 12)) anios.push(cuenta([m, masMeses(m, 12)]));   // cada año por separado: un año vacío no se tapa con otro
  return ps.length > 0 && anios.every(c => ps.every(p => (c[p] || 0) >= MIN_COMPARAR));
}

/* ---------- entrada ---------- */
function pantallaEntrada(aviso) {
  document.title = t.titulo; document.documentElement.lang = loc();
  const $aviso = h('p', { class: 'aviso', role: 'alert', hidden: !aviso }, aviso || '');
  const boton = h('button', { class: 'principal' }, t.entrar);
  const form = h('form', {
    onsubmit: async ev => {
      ev.preventDefault();
      boton.disabled = true; boton.textContent = t.entrando; $aviso.hidden = true;
      const f = new FormData(form);
      const { data, error } = await sb.auth.signInWithPassword({ email: f.get('correo').trim(), password: f.get('clave') });
      if (!error) return iniciar(data.session);
      boton.disabled = false; boton.textContent = t.entrar;
      $aviso.textContent = error.code === 'invalid_credentials' ? t.malaClave : error.status === 429 ? t.muchos : t.sinRed;
      $aviso.hidden = false;
    },
  },
    h('h1', {}, t.titulo),
    h('label', {}, t.correo, h('input', { name: 'correo', type: 'email', autocomplete: 'username', required: true })),
    h('label', {}, t.clave, h('input', { name: 'clave', type: 'password', autocomplete: 'current-password', required: true })),
    $aviso, boton, h('p', { class: 'nota' }, t.sinCuenta), botonIdioma(() => pantallaEntrada()));
  $app.replaceChildren(h('main', { class: 'entrada', style: { display: 'grid' } }, form));
}
function botonIdioma(alCambiar) {
  const otro = idioma === 'es' ? 'pt' : 'es';
  return h('button', { type: 'button', class: 'enlace', lang: otro, onclick: () => { idioma = otro; t = T[idioma]; guardar('idioma', idioma); alCambiar(); } }, T[otro].nombre);
}
async function salir() { await sb.auth.signOut({ scope: 'local' }); datos = usuario = null; pantallaEntrada(); }

async function iniciar(sesion) {
  if (!sesion) return pantallaEntrada();
  $app.replaceChildren(h('main', {}, h('p', { role: 'status' }, t.cargando)));
  try {
    const { data, error } = await sb.from('miembros').select('nombre').limit(1);
    if (error) throw error;
    if (!data.length) { await sb.auth.signOut({ scope: 'local' }); return pantallaEntrada(t.noAutorizado); }
    usuario = data[0].nombre;
    await cargarDatos();
    pintar();
  } catch (e) {
    console.error(e);
    $app.replaceChildren(h('main', {}, h('p', { class: 'aviso', role: 'alert' }, t.fallo),
      h('p', {}, h('button', { class: 'mas', onclick: () => iniciar(sesion) }, t.reintentar), ' ', h('button', { class: 'enlace', onclick: salir }, t.salir))));
  }
}

/* ---------- página ---------- */
let zonas = {};
function pintar() {
  document.title = t.titulo; document.documentElement.lang = loc();
  const barra = h('header', { class: 'barra' }, h('div', {}, h('strong', {}, t.titulo), h('span', { class: 'nota' }, usuario), botonIdioma(pintar), h('button', { class: 'enlace', onclick: salir }, t.salir)));
  if (!datos.ultima) return $app.replaceChildren(barra, h('main', {}, h('p', {}, t.vacio)));
  const anios = []; for (let a = +datos.ultima.slice(0, 4); a >= +datos.mes[0].mes.slice(0, 4); a--) anios.push([String(a), String(a)]);
  zonas = { resumen: h('div', { class: 'resumen' }), balance: h('section'), sectores: h('section'), consejos: h('section'), tiempo: h('section'), resenas: h('section', { id: 'resenas' }) };
  $app.replaceChildren(barra, h('main', {},
    h('div', { class: 'filtros' },
      desplegable(t.periodo, 'periodo', [['12', t.meses12], ['24', t.meses24], ...anios, ['todo', t.todo]]),
      desplegable(t.plataforma, 'plataforma', [['', t.todas], ...datos.plataformas.map(p => [p.nombre, p.nombre])])),
    zonas.resumen, zonas.balance, zonas.sectores, zonas.tiempo, zonas.consejos, zonas.resenas,
    h('footer', { class: 'nota' }, h('p', {}, t.metodo), h('p', {}, t.actualizado(new Date(datos.carga).toLocaleDateString(loc(), { dateStyle: 'long' }))))));
  refrescar();
}
function desplegable(rotulo, clave, ops) {
  return h('label', {}, rotulo, h('select', { onchange: e => { est[clave] = e.target.value; refrescar(); } },
    ops.map(([v, x]) => h('option', { value: v, selected: v === est[clave] }, x))));
}
function refrescar() { pintarResumen(); pintarBalance(); pintarSectores(); pintarTiempo(); pintarConsejos(); pintarResenas(); }

function pintarResumen() {
  const r = rango(), a = totales(r), z = zonas.resumen;
  if (!a.n) return z.replaceChildren(h('p', { class: 'frase' }, t.sinResenas));
  const b = comparable(r) ? totales(anterior(r)) : null;
  const cambio = (d, txt) => b && h('small', {}, d === 0 ? t.igual : t.cambio(txt));
  const dif = (x, d) => (x > 0 ? '+' : '−') + dec(Math.abs(x), d);
  const media = +a.media.toFixed(2), mediaB = b && +b.media.toFixed(2), q = pct(a.que, a.com), qB = b && pct(b.que, b.com);
  z.replaceChildren(
    h('h1', { class: 'frase' }, a.com ? t.frase(q) : t.sinComentarios),
    h('dl', { class: 'cifras' },
      cifra(t.resenas, ent(a.n), b && cambio(a.n - b.n, dif(a.n - b.n, 0))),
      cifra(t.media, dec(media, 2), b && cambio(+(media - mediaB).toFixed(2), dif(media - mediaB, 2))),
      cifra(t.conComentario, ent(a.com)),
      cifra(t.conQueja, `${ent(a.que)} (${q}%)`, b && cambio(q - qB, t.puntos(dif(q - qB, 0), Math.abs(q - qB))))),
    h('p', { class: 'nota' }, `${t.del(fecha(r[0], { month: 'long', year: 'numeric' }), fecha(masMeses(r[1] > masMeses(datos.ultima, 1) ? masMeses(datos.ultima, 1) : r[1], -1), { month: 'long', year: 'numeric' }))} ${b ? t.siCompara : est.periodo === 'todo' ? '' : t.noCompara}${!est.plataforma && r[0] < '2024' ? ' ' + t.mezcla : ''}`));
}
const cifra = (rot, val, extra) => h('div', {}, h('dt', {}, rot), h('dd', {}, val, extra));

function porSector() {
  const f = filtrar(datos.sec, rango());
  return [...datos.sectores.keys()].map(c => { const x = f.filter(y => y.sector === c); return { c, e: suma(x, 'elogios'), q: suma(x, 'quejas') }; })
    .filter(x => x.e + x.q).sort((x, y) => y.q - x.q || y.e - x.e);
}

function pintarBalance() {
  const xs = porSector().filter(x => x.e + x.q >= MIN_MENCIONES);
  const fuertes = xs.filter(x => x.e >= FUERTE * x.q).sort((x, y) => y.e - x.e).slice(0, 5), debiles = xs.filter(x => x.e < FUERTE * x.q).slice(0, 5);
  const razonF = x => (x.q === 0 ? t.soloElogios(ent(x.e)) : t.elogiosPorQueja(dec(x.e / x.q, x.e / x.q < 10 ? 1 : 0))), razonD = x => t.quejasYelogiosN(ent(x.q), ent(x.e));
  const lista = (titulo, clase, ys, razon, extra) => h('div', { class: `lado ${clase}` }, h('h3', {}, titulo),
    ys.length ? h('ol', {}, ys.map(x => h('li', {}, h('b', {}, nomSector(x.c)), h('span', {}, razon(x)), extra?.(x)))) : h('p', { class: 'nota' }, t.ninguno));
  const tema = x => { const c = datos.consejos.find(k => k.sector === x.c && rango()[0] >= k.desde)?.contenido.temas[0];   // los temas solo valen para el periodo leído
    return c && h('span', { class: 'nota' }, t.sobreTodo(c[idioma])); };
  zonas.balance.replaceChildren(h('h2', {}, t.balance), h('div', { class: 'lados' }, lista(t.fuertes, 'fuerte', fuertes, razonF), lista(t.debiles, 'debil', debiles, razonD, tema)), h('p', { class: 'nota' }, t.reglaBalance(FUERTE, MIN_MENCIONES)));
}

function pintarConsejos() {
  const z = zonas.consejos; z.hidden = !datos.consejos.length; if (z.hidden) return;
  const orden = porSector().map(x => x.c), pos = c => (orden.indexOf(c) + 1 || 99);
  const cs = datos.consejos.filter(c => !est.sector || c.sector === est.sector).sort((a, b) => pos(a.sector) - pos(b.sector));
  const mes = { month: 'long', year: 'numeric' };
  z.replaceChildren(h('h2', {}, t.consejos), h('p', { class: 'nota' }, t.consejosNota(fecha(cs[0]?.desde ?? datos.consejos[0].desde, mes), fecha(cs[0]?.hasta ?? datos.consejos[0].hasta, mes))),
    h('div', { class: 'consejos' }, cs.map((c, i) => {
      const k = c.contenido;
      return h('details', { open: i === 0 }, h('summary', {}, h('b', {}, nomSector(c.sector)), h('span', { class: 'nota' }, k.temas[0][idioma])),
        h('div', { class: 'consejo' },
          h('div', {}, h('h4', {}, t.queDicen(ent(k.total))), h('ul', {}, k.temas.map(m => h('li', {}, h('b', {}, ent(m.n)), ' ', m[idioma])))),
          h('div', {}, h('h4', {}, t.queHacer), h('ol', {}, k.pasos.map(p => h('li', {}, p[idioma], p.tipo === 'inversion' && h('em', {}, t.inversion))))),
          h('p', {}, h('b', {}, t.comoMedir + ' '), k.medir[idioma]),
          k.nota && h('p', { class: 'nota' }, k.nota[idioma])));
    })));
}

function pintarSectores() {
  const a = totales(rango()), filas = porSector();
  const mE = Math.max(1, ...filas.map(x => x.e)), mQ = Math.max(1, ...filas.map(x => x.q));
  // misma escala a los dos lados: un píxel vale lo mismo en elogios y en quejas
  const lado = m => `minmax(4.5rem, ${m}fr)`;
  zonas.sectores.replaceChildren(
    h('h2', {}, t.sectores),
    h('p', { class: 'nota' }, t.sectoresNota),
    h('div', { class: 'leyenda' }, h('span', {}, h('i', { class: 'el', style: { 'border-radius': '3px' } }), t.elogios), h('span', {}, h('i', { class: 'qu', style: { 'border-radius': '3px' } }), t.quejas)),
    h('ul', { class: 'sectores' }, filas.map(x => h('li', {}, h('button', {
      type: 'button', 'aria-pressed': String(est.sector === x.c), 'data-sector': x.c,
      'aria-label': `${nomSector(x.c)}: ${t.cuenta(x.e, x.q)}`,
      onclick: () => { est.sector = est.sector === x.c ? '' : x.c; refrescar(); zonas.sectores.querySelector(`[data-sector=${x.c}]`)?.focus({ preventScroll: true }); },
    },
      h('span', {}, nomSector(x.c)),
      h('span', { class: 'balanza', 'data-e': x.e, 'data-q': x.q, style: { '--izq': lado(mE), '--der': lado(mQ) } },
        h('span', {}, h('i', { class: 'el' }), ent(x.e)), h('span', {}, h('i', { class: 'qu' }), ent(x.q))),
      h('span', { class: 'parte' }, t.parte(pct(x.q, a.que))))))));
  ajustarBarras();
}
function ajustarBarras() {
  const bs = [...document.querySelectorAll('.balanza')]; if (!bs.length) return;
  const mE = Math.max(...bs.map(b => +b.dataset.e), 1), mQ = Math.max(...bs.map(b => +b.dataset.q), 1);
  const [izq, der] = bs[0].children, hueco = 46;
  const px = Math.min((izq.clientWidth - hueco) / mE, (der.clientWidth - hueco) / mQ);
  for (const b of bs) { const [i, j] = b.querySelectorAll('i'); i.style.width = `${b.dataset.e * px}px`; j.style.width = `${b.dataset.q * px}px`; }
}

/* ---------- evolución ---------- */
function tramos([a, b]) {
  const fin = masMeses(datos.ultima, 1), out = [];
  const meses = (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
  const paso = meses <= 12 ? 1 : 3;
  for (let m = a; m < b && m < fin; m = masMeses(m, paso)) {
    const y = m.slice(2, 4), tri = Math.floor((+m.slice(5, 7) - 1) / 3) + 1;
    out.push({ r: [m, masMeses(m, paso)], corto: paso === 1 ? fecha(m, { month: 'short' }).replace('.', '') : `${t.tri}${tri} ${y}`, largo: paso === 1 ? fecha(m, { month: 'long', year: 'numeric' }) : t.trimestre(tri, m.slice(0, 4)) });
  }
  return out;
}
let dibujos = [];
function pintarTiempo() {
  let r = rango();
  if (est.periodo === '24' || est.periodo === 'todo') r = [`${r[0].slice(0, 5)}${String(Math.floor((+r[0].slice(5, 7) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`, r[1]]; // trimestres naturales
  const ts = tramos(r);
  const nota = ts.map(x => { const v = totales(x.r); return { ...x, n: v.n, v: v.n >= MIN_PUNTO ? v.media : null, base: t.deResenas(ent(v.n)) }; });
  const queja = ts.map(x => {
    const v = totales(x.r), q = est.sector ? suma(filtrar(datos.sec, x.r).filter(s => s.sector === est.sector), 'quejas') : v.que;
    return { ...x, n: v.com, v: v.com >= MIN_PUNTO ? (100 * q) / v.com : null, base: t.deComentarios(ent(q), ent(v.com)) };
  });
  dibujos = [];
  zonas.tiempo.replaceChildren(h('h2', {}, t.evolucion),
    h('div', { class: 'graficos' },
      grafico(est.sector ? t.gQuejaSector(nomSector(est.sector)) : t.gQueja, queja, { color: 'var(--queja)', f: v => `${Math.round(v)}%`, min: () => 0, max: m => Math.max(10, Math.ceil(m / 10) * 10) }),
      grafico(t.gNota, nota, { color: 'var(--marca)', f: v => dec(v), min: m => Math.max(0, Math.floor(m - .2)), max: () => 10 })),
    h('p', { class: 'nota' }, t.pocos(MIN_PUNTO)));
  dibujos.forEach(d => d());
}
function grafico(titulo, ps, o) {
  const lienzo = h('div', { class: 'lienzo' });
  const vs = ps.map(p => p.v).filter(v => v != null);
  const dibujar = () => {
    const W = lienzo.clientWidth, H = 220, iz = 38, de = 34, ar = 18, ab = 26;
    if (!W) return;
    if (!vs.length) return lienzo.replaceChildren(h('p', { class: 'nota' }, t.sinSuficientes));
    const lo = o.min(Math.min(...vs)), hi = o.max(Math.max(...vs));
    const x = i => (ps.length === 1 ? (iz + W - de) / 2 : iz + (i * (W - iz - de)) / (ps.length - 1)), y = v => H - ab - ((v - lo) / (hi - lo)) * (H - ab - ar);
    const partes = [], ticks = 4;
    for (let k = 0; k <= ticks; k++) {
      const v = lo + ((hi - lo) * k) / ticks;
      partes.push(h('line', { class: 'rejilla', x1: iz, x2: W - de, y1: y(v), y2: y(v) }), h('text', { x: iz - 8, y: y(v) + 4, 'text-anchor': 'end' }, o.f(v)));
    }
    const cada = Math.ceil(ps.length / Math.max(2, Math.floor((W - iz - de) / 52)));
    ps.forEach((p, i) => { if ((ps.length - 1 - i) % cada === 0) partes.push(h('text', { x: x(i), y: H - 6, 'text-anchor': 'middle' }, p.corto)); });
    let d = '', pluma = false;
    ps.forEach((p, i) => { if (p.v == null) { pluma = false; return; } d += `${pluma ? 'L' : 'M'}${x(i)} ${y(p.v)}`; pluma = true; });
    partes.push(h('path', { d, fill: 'none', stroke: o.color, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
    ps.forEach((p, i) => p.v != null && partes.push(h('circle', { cx: x(i), cy: y(p.v), r: 4, fill: o.color, stroke: 'var(--fondo)', 'stroke-width': 2 })));
    const u = ps.findLastIndex(p => p.v != null);
    partes.push(h('text', { class: 'valor', x: x(u), y: y(ps[u].v) - 11, 'text-anchor': 'middle' }, o.f(ps[u].v)));
    const guia = h('line', { class: 'guia', y1: ar, y2: H - ab, visibility: 'hidden' });
    let act = -1;
    const ver = i => {
      act = i; const p = ps[i], c = lienzo.getBoundingClientRect();
      guia.setAttribute('x1', x(i)); guia.setAttribute('x2', x(i)); guia.setAttribute('visibility', 'visible');
      $globo.textContent = `${p.largo}\n${p.v == null ? t.sinSuficientes : o.f(p.v)}\n${p.base}`; $globo.hidden = false;
      const g = $globo.getBoundingClientRect();
      $globo.style.left = `${Math.min(innerWidth - g.width - 8, Math.max(8, c.left + x(i) - g.width / 2))}px`;
      $globo.style.top = `${Math.max(8, c.top - g.height + 8)}px`;
    };
    const quitar = () => { act = -1; $globo.hidden = true; guia.setAttribute('visibility', 'hidden'); };
    lienzo.replaceChildren(h('svg', {
      viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0, 'aria-label': `${titulo}. ${t.flechas}`,
      onpointermove: e => { const c = lienzo.getBoundingClientRect(); ver(Math.max(0, Math.min(ps.length - 1, Math.round(((e.clientX - c.left - iz) / (W - iz - de)) * (ps.length - 1))))); },
      onpointerleave: quitar, onblur: quitar,
      onkeydown: e => { const s = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (s) { e.preventDefault(); ver(act < 0 ? ps.length - 1 : Math.max(0, Math.min(ps.length - 1, act + s))); } },
    }, h('rect', { width: W, height: H, fill: 'transparent' }), partes, guia));
  };
  dibujos.push(dibujar);
  return h('figure', {}, h('figcaption', {}, titulo), lienzo,
    h('details', {}, h('summary', {}, t.verTabla), h('div', { class: 'rueda' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, t.periodo), h('th', { scope: 'col' }, t.valor), h('th', { scope: 'col' }, t.base))),
      h('tbody', {}, ps.map(p => h('tr', {}, h('th', { scope: 'row' }, p.largo), h('td', {}, p.v == null ? '–' : o.f(p.v)), h('td', {}, p.base))))))));
}
let anchoPrevio = innerWidth;
addEventListener('resize', () => { if (innerWidth === anchoPrevio) return; anchoPrevio = innerWidth; $globo.hidden = true; ajustarBarras(); dibujos.forEach(d => d()); });
addEventListener('scroll', () => { $globo.hidden = true; }, { passive: true });

/* ---------- reseñas ---------- */
let pedido = 0;
function pintarResenas() {
  const z = zonas.resenas, lista = h('ul', { class: 'lista' }), cuenta = h('p', { class: 'nota', role: 'status' }), mas = h('button', { class: 'mas', hidden: true }, t.verMas);
  const elegir = (rot, clave, ops) => h('label', {}, rot, h('select', { onchange: e => { est[clave] = e.target.value; clave === 'sector' ? refrescar() : pintarResenas(); } }, ops.map(([v, x]) => h('option', { value: v, selected: v === est[clave] }, x))));
  z.replaceChildren(h('h2', {}, t.lasResenas),
    h('div', { class: 'filtros' },
      elegir(t.sector, 'sector', [['', t.todos], ...[...datos.sectores.keys()].map(c => [c, nomSector(c)]).sort((a, b) => a[1].localeCompare(b[1]))]),
      elegir(t.contiene, 'tipo', [['', t.quejasYelogios], ['queja', t.quejas], ['elogio', t.elogios]])),
    cuenta, lista, mas);
  const mio = ++pedido, [a, b] = rango(); let desde = 0;
  const traer = async () => {
    mas.disabled = true; lista.classList.add('cargando');
    const inner = est.sector || est.tipo;
    let q = sb.from('resenas').select('plataforma,id,fecha,fecha_precision,nota,titulo,texto,autor,enlace,menciones(sector,tipo)' + (inner ? ',f:menciones!inner(sector)' : ''), { count: 'exact' })
      .eq('tiene_texto', true).gte('fecha', a).lt('fecha', b);
    if (est.plataforma) q = q.eq('plataforma', est.plataforma);
    if (est.sector) q = q.eq('f.sector', est.sector);
    if (est.tipo) q = q.eq('f.tipo', est.tipo);
    const { data, error, count } = await q.order('fecha', { ascending: false }).order('plataforma').order('id').range(desde, desde + PAGINA - 1);
    if (mio !== pedido) return;        // ya se eligió otro filtro
    lista.classList.remove('cargando'); mas.disabled = false;
    if (error) { console.error(error); cuenta.textContent = t.fallo; mas.hidden = false; mas.textContent = t.reintentar; return; }
    desde += data.length; lista.append(...data.map(ficha));
    for (const p of lista.querySelectorAll('.texto.corto')) if (p.scrollHeight <= p.clientHeight + 2) { p.classList.remove('corto'); p.nextElementSibling?.remove(); }
    cuenta.textContent = count ? t.mostrando(ent(desde), ent(count)) : t.sinResenas;
    mas.textContent = t.verMas; mas.hidden = desde >= count;
  };
  mas.onclick = traer; traer();
}
function ficha(r) {
  const plat = datos.plataformas.find(p => p.nombre === r.plataforma), texto = h('p', { class: 'texto corto' }, r.texto);
  const de = tipo => r.menciones.filter(m => m.tipo === tipo).map(m => nomSector(m.sector)).join(', ');
  return h('li', {},
    h('div', { class: 'cabeza' }, h('b', {}, t.sobre(dec(+r.nota, r.nota % 1 ? 1 : 0), plat.escala)), h('span', {}, r.plataforma),
      h('span', {}, fecha(r.fecha, r.fecha_precision === 'mes' ? { month: 'long', year: 'numeric' } : { day: 'numeric', month: 'long', year: 'numeric' })),
      r.autor && h('span', {}, r.autor),
      r.enlace.startsWith('https://') && h('a', { href: r.enlace, target: '_blank', rel: 'noopener noreferrer' }, plat.enlace_exacto ? t.verEn(r.plataforma) : t.verHotelEn(r.plataforma))),
    r.titulo && h('p', {}, h('b', {}, r.titulo)), r.texto && texto,
    r.texto && h('button', { class: 'enlace', style: { 'justify-self': 'start', padding: '0' }, onclick: e => { e.target.textContent = texto.classList.toggle('corto') ? t.leerTodo : t.leerMenos; } }, t.leerTodo),
    h('div', { class: 'marcas' }, de('queja') && h('span', {}, h('b', {}, t.quejas + ': '), de('queja')), de('elogio') && h('span', {}, h('b', {}, t.elogios + ': '), de('elogio'))));
}

/* ---------- arranque ---------- */
sb.auth.onAuthStateChange(ev => { if (ev === 'SIGNED_OUT' && datos) { datos = null; setTimeout(() => pantallaEntrada(t.caducada)); } });
sb.auth.getSession().then(({ data }) => iniciar(data.session));
