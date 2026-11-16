/**
 * Lo que se deduce de la historia de cada impresora: cuándo se acaba el tóner, cuántas
 * hojas imprime al día y cuándo se cambió un cartucho. Y la "vista" que ve el panel.
 */
import { traducir, peor, pesoDe, ESTADO_CARTUCHO } from './estados.mjs';

const DIA = 86400000;
/** Un salto hacia arriba de más de esto es un cartucho nuevo, no ruido. */
const SALTO_RECAMBIO = 15;

/** El tramo desde el último recambio: lo de antes no sirve para pronosticar. */
function tramoActual(puntos) {
    let inicio = 0;
    for (let i = 1; i < puntos.length; i++) {
        if (puntos[i].v - puntos[i - 1].v > SALTO_RECAMBIO) inicio = i;
    }
    return puntos.slice(inicio);
}

/** Pendiente por mínimos cuadrados, en unidades por día. */
function pendiente(puntos) {
    const n = puntos.length;
    const t0 = puntos[0].t;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const p of puntos) {
        const x = (p.t - t0) / DIA;
        sx += x; sy += p.v; sxx += x * x; sxy += x * p.v;
    }
    const den = n * sxx - sx * sx;
    return den === 0 ? 0 : (n * sxy - sx * sy) / den;
}

/**
 * Cuándo llega a 0 un consumible con %.
 * @returns {{dias, fecha, porDia, hojasRestantes}|null} null si aún no hay datos
 *   suficientes (hace falta al menos un día de historia y que haya bajado).
 */
export function pronosticar(lecturas, campo, ahora = Date.now()) {
    const puntos = lecturas.filter((l) => typeof l[campo] === 'number').map((l) => ({ t: l.t, v: l[campo], h: l.hojas }));
    if (puntos.length < 2) return null;
    const tramo = tramoActual(puntos);
    if (tramo.length < 2 || tramo[tramo.length - 1].t - tramo[0].t < DIA) return null;
    const m = pendiente(tramo);
    if (!(m < 0)) return null;
    const ultimo = tramo[tramo.length - 1];
    const dias = ultimo.v / -m;
    // Hojas por cada 1 %: estima cuántas hojas le quedan al cartucho.
    let hojasRestantes = null;
    const primero = tramo[0];
    if (typeof primero.h === 'number' && typeof ultimo.h === 'number' && primero.v > ultimo.v) {
        const hojasPorPct = (ultimo.h - primero.h) / (primero.v - ultimo.v);
        if (hojasPorPct > 0) hojasRestantes = Math.round(hojasPorPct * ultimo.v);
    }
    return {
        dias: Math.round(dias),
        fecha: ahora + dias * DIA,
        porDia: Math.round(-m * 100) / 100,
        hojasRestantes,
    };
}

/** Hojas al día de media en los últimos `dias`. */
export function hojasPorDia(lecturas, dias = 30, ahora = Date.now()) {
    const con = lecturas.filter((l) => typeof l.hojas === 'number' && l.t >= ahora - dias * DIA);
    if (con.length < 2) return null;
    const a = con[0], b = con[con.length - 1];
    const span = (b.t - a.t) / DIA;
    if (span < 0.5) return null;
    return Math.max(0, Math.round((b.hojas - a.hojas) / span));
}

/** Hojas impresas cada día (para la gráfica de barras), días con hora local. */
export function hojasDiarias(lecturas, dias = 30, ahora = Date.now()) {
    const porDia = new Map();
    for (const l of lecturas) {
        if (typeof l.hojas !== 'number') continue;
        const d = new Date(l.t);
        const clave = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        const x = porDia.get(clave) || { min: l.hojas, max: l.hojas };
        x.min = Math.min(x.min, l.hojas);
        x.max = Math.max(x.max, l.hojas);
        porDia.set(clave, x);
    }
    // Las hojas de un día = máximo de ese día - máximo del día anterior con datos.
    const claves = [...porDia.keys()].sort();
    const out = [];
    let anterior = null;
    for (const k of claves) {
        const x = porDia.get(k);
        const base = anterior === null ? x.min : anterior;
        out.push({ dia: k, hojas: Math.max(0, x.max - base) });
        anterior = x.max;
    }
    const desde = new Date(ahora - dias * DIA).toISOString().slice(0, 10);
    return out.filter((x) => x.dia >= desde);
}

/** Los cambios de cartucho que se ven en la historia. */
export function recambios(lecturas, campo) {
    const out = [];
    let prev = null;
    for (const l of lecturas) {
        if (typeof l[campo] !== 'number') continue;
        if (prev !== null && l[campo] - prev > SALTO_RECAMBIO) out.push({ t: l.t, de: prev, a: l[campo] });
        prev = l[campo];
    }
    return out;
}

function cartucho(c, pron, umbralAviso, diasAnticipo, hojasDia) {
    if (!c) return { pct: null, estado: null, texto: 'Sin dato', nivel: 'info', pronostico: pron, modelo: null, hojasRestantes: null, hojas: null };
    // El equipo dice cuántas hojas le quedan al tóner: con lo que se imprime al día,
    // da los días desde el primer día, sin esperar a tener historia del %.
    if (c.hojasRestantes != null && hojasDia > 0) {
        const dias = Math.round(c.hojasRestantes / hojasDia);
        pron = Object.assign({}, pron || { porDia: null }, {
            dias, fecha: Date.now() + dias * DIA, hojasRestantes: c.hojasRestantes, fuente: 'equipo',
        });
    }
    const est = ESTADO_CARTUCHO[c.estado] || null;
    let nivel = est ? est.nivel : 'ok';
    if (c.pct !== null && c.pct <= umbralAviso && pesoDe(nivel) < pesoDe('aviso')) nivel = 'aviso';
    // Se acaba antes de la próxima visita: es un aviso aunque el % todavía parezca alto.
    if (pron && pron.dias <= diasAnticipo && pesoDe(nivel) < pesoDe('aviso')) nivel = 'aviso';
    if (c.pct === 0) nivel = 'error';
    return {
        pct: c.pct, estado: c.estado,
        texto: est ? est.texto : (c.pct === null ? 'Sin dato' : 'Normal'),
        nivel, pronostico: pron,
        modelo: c.modelo || null,
        hojasRestantes: c.hojasRestantes ?? null,
        hojas: c.hojas ?? null,
    };
}

/**
 * Lo que enseña el panel de UNA impresora.
 * @param cfg {umbralToner, umbralTambor, sinConexionMin}
 */
export function vista(imp, lecturas, cfg, ahora = Date.now()) {
    const alertas = Object.entries(imp.estados || {})
        .map(([id, desde]) => Object.assign(traducir(id), { desde }))
        .sort((a, b) => pesoDe(b.nivel) - pesoDe(a.nivel) || a.desde - b.desde);
    const sinConexion = !imp.ultimoReporte || ahora - imp.ultimoReporte > cfg.sinConexionMin * 60000;
    const hd = hojasPorDia(lecturas, 30, ahora);
    const toner = cartucho(imp.toner, pronosticar(lecturas, 'toner', ahora), cfg.umbralToner, cfg.diasAnticipo, hd);
    const tambor = cartucho(imp.tambor, pronosticar(lecturas, 'tambor', ahora), cfg.umbralTambor, cfg.diasAnticipo, hd);
    const conModelo = (nombre, c) => (c.modelo ? nombre + ' ' + c.modelo : nombre);
    // Lo que hay que LLEVAR en la próxima visita, sin repetir.
    const llevar = new Set();
    if ((toner.nivel !== 'ok' && toner.pct !== null) || (toner.pronostico && toner.pronostico.dias <= cfg.diasAnticipo)) llevar.add(conModelo('Tóner', toner));
    if ((tambor.nivel !== 'ok' && tambor.pct !== null) || (tambor.pronostico && tambor.pronostico.dias <= cfg.diasAnticipo)) llevar.add(conModelo('Tambor', tambor));
    for (const a of alertas) {
        if (a.pieza === 'fusor' && /vida|Falta/.test(a.texto)) llevar.add('Fusor');
        if (a.pieza === 'residual' && a.nivel !== 'info') llevar.add('Depósito residual');
        if (a.pieza === 'rodillo' && /vida/.test(a.texto)) llevar.add('Rodillo de transferencia');
        if (a.nivel === 'falla') llevar.add('Visita técnica');
    }
    const nivel = sinConexion ? 'sin' : peor([...alertas.map((a) => a.nivel), toner.nivel, tambor.nivel]
        .map((n) => (n === 'info' ? 'ok' : n)));
    return {
        serie: imp.serie,
        nombre: imp.nombre,
        ubicacion: imp.ubicacion,
        notas: imp.notas,
        empresaId: imp.empresaId,
        modelo: imp.modelo,
        fw: imp.fw,
        ip: imp.ip,
        canal: imp.canal,
        primerReporte: imp.primerReporte,
        ultimoReporte: imp.ultimoReporte,
        sinConexion,
        nivel,
        toner,
        tambor,
        cobertura: imp.cobertura,
        cont: imp.cont || {},
        hojasDia: hd,
        web: imp.web === true,
        ipLocal: imp.ipLocal || '',
        alertas,
        llevar: [...llevar],
    };
}
