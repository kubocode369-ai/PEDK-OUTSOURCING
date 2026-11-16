/**
 * Lo que manda cada Vizo (ver src/monitoreo.js). Sólo pasa lo que se espera: nada de
 * lo que llegue de una impresora se guarda tal cual.
 */
const SERIE = /^[A-Za-z0-9_-]{3,40}$/;

function numeroONull(v, min, max) {
    return typeof v === 'number' && isFinite(v) && v >= min && v <= max ? v : null;
}

export function validarInforme(c) {
    if (!c || typeof c !== 'object' || !SERIE.test(String(c.serie || ''))) return null;
    const texto = (v) => (typeof v === 'string' ? v.slice(0, 60) : null);
    // modelo / hojasRestantes / hojas salen de la web del equipo (07-10-2026).
    const cart = (x) => (x && typeof x === 'object'
        ? {
            pct: numeroONull(x.pct, 0, 100), estado: numeroONull(x.estado, 0, 9),
            modelo: typeof x.modelo === 'string' && /^[\w .-]{1,30}$/.test(x.modelo) ? x.modelo : null,
            hojasRestantes: numeroONull(x.hojasRestantes, 0, 1e7),
            hojas: numeroONull(x.hojas, 0, 1e9),
        } : null);
    const cont = {};
    if (c.cont && typeof c.cont === 'object') {
        for (const [k, v] of Object.entries(c.cont).slice(0, 20)) {
            if (/^[a-zA-Z][a-zA-Z0-9]{0,11}$/.test(k) && numeroONull(v, 0, 1e9) !== null) cont[k] = v;
        }
    }
    return {
        serie: String(c.serie),
        modelo: texto(c.modelo),
        fw: c.fw && typeof c.fw === 'object' ? { dc: texto(c.fw.dc), ec: texto(c.fw.ec) } : null,
        app: texto(c.app),
        toner: cart(c.toner),
        tambor: cart(c.tambor),
        cobertura: numeroONull(c.cobertura, 0, 100),
        cont,
        estados: Array.isArray(c.estados)
            ? c.estados.filter((x) => typeof x === 'string' && /^[A-Z0-9_]{3,80}$/.test(x)).map((x) => x.replace(/^PEDK_SID_/, ''))
            : [],
        canal: c.canal !== false,
        web: c.web === true,
        ipLocal: typeof c.ipLocal === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(c.ipLocal) ? c.ipLocal : null,
    };
}

