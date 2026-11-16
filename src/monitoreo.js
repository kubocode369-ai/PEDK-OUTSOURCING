/**
 * MONITOREO REMOTO: lo que la impresora sabe de sí misma, para mandarlo al servidor de
 * monitoreo (carpeta `monitor/` del repo) y saber desde lejos qué insumo llevar.
 *
 * FASE 1 (esto): SÓLO LEE. Nada de aquí cambia el equipo. Diagnóstico > Consumibles
 * lee todo, lo escribe en el log con el prefijo [monitoreo] y manda UN envío de prueba
 * a `config.MONITOREO_URL_PRUEBA`. MEDIDO en la BM5220ADW el 07-10-2026:
 *
 *  - SÍ: `ProductInfo` (serie, modelo, uuid, getKTonerStatus/getKDrumModuleStatus ->
 *    0 normal, 1 no instalado, 2 no coincide, 3 fin de vida, 4 pronto fin) y los
 *    contadores de `pedk.device.setting` (total, mono, A4, oficio, escaneos; carta da
 *    EOPNOTSUPP).
 *  - NO: `DeviceInfo` no existe, ni ninguna global con el % de tóner o tambor, la
 *    cobertura o el firmware (se buscó en todo pedk y las 238 globales).
 *  - Esos datos SÍ están en la web propia del equipo, sin iniciar sesión: ver
 *    `leerWebEquipo` (% de tóner y tambor, modelo de cartucho, hojas que quedan…).
 *  - Fusor, residual, rodillo: NO tienen %. Sólo avisos del canal de estados
 *    (W_PRINT_FUSER_NEAR_LIFE_END, E_PRINT_FUSER_LIFE_END, F_PRINT_FUSER_*…), que
 *    `estados.js` ya escucha y aquí se mandan como `activos`.
 *
 * Que el SDK lo documente no prueba que el firmware lo tenga (pasó con getFileList y
 * pedk.quota): por eso cada lectura guarda también lo que devolvió de verdad.
 */
import { config } from './config.js';
import * as estados from './estados.js';
import { guard } from './guard.js';

const VERSION_INFORME = 1;

function log(texto) {
    console.log('[monitoreo] ' + texto);
}

function corto(e) {
    return String((e && e.message) || e).slice(0, 40);
}

/**
 * Llama a `obj[metodo](...args)` sin que nada pueda lanzar hacia fuera.
 * @returns {{ok: boolean, valor: any, crudo: string}}
 */
function llamar(obj, metodo, args) {
    if (!obj || typeof obj[metodo] !== 'function') {
        return { ok: false, valor: null, crudo: 'no existe' };
    }
    try {
        const v = obj[metodo].apply(obj, args || []);
        return { ok: true, valor: v, crudo: typeof v + ' ' + JSON.stringify(v) };
    } catch (e) {
        return { ok: false, valor: null, crudo: 'LANZÓ ' + corto(e) };
    }
}

/**
 * Un número de verdad, o null. Los porcentajes llegan como String ("80") y los
 * contadores como Number; un ERROR_NO ("EINVALIDPARAM", "EOPNOTSUPP"…) no es número.
 */
export function numero(v) {
    if (typeof v === 'number') {
        return isFinite(v) ? v : null;
    }
    if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*%?\s*$/.test(v)) {
        return Number(v.replace('%', ''));
    }
    return null;
}

/** Un % entre 0 y 100, o null si el equipo devolvió otra cosa. */
function porcentaje(v) {
    const n = numero(v);
    return n !== null && n >= 0 && n <= 100 ? n : null;
}

function instancia(s, clase) {
    if (!s || typeof s[clase] !== 'function') {
        return null;
    }
    try {
        return new s[clase]();
    } catch (e) {
        log(clase + ' lanzó: ' + corto(e));
        return null;
    }
}

function tamanio(nombre) {
    const M = globalThis.MEDIA_SIZE;
    return (M && M[nombre]) || nombre;
}

/**
 * Sin DeviceInfo (así está la BM5220ADW), se intenta la nativa global con el mismo
 * patrón que usa ProductInfo: getKTonerStatus() -> getProductInfoKTonerStatus(), así
 * que getKTonerRemainVal() sería getDeviceInfoKTonerRemainVal(). MEDIDO 07-10-2026: en
 * la BM5220ADW tampoco existen (no hay ninguna global con el %); el % sale de la web
 * del equipo (leerWebEquipo). Se deja por si otro firmware sí las trae.
 */
function deDevice(dev, metodo) {
    if (dev) {
        return llamar(dev, metodo);
    }
    const nativa = metodo.replace(/^get/, 'getDeviceInfo');
    const r = llamar(globalThis, nativa);
    return Object.assign(r, { crudo: nativa + ' ' + r.crudo });
}

/**
 * Lee todo. NUNCA lanza.
 * @returns {{informe: object, crudo: Array<[string, string]>}}
 *   informe: lo que se manda al servidor (compacto: el envío no está medido aún).
 *   crudo:   cada lectura tal cual la devolvió el equipo, para el log.
 */
export function leer() {
    const crudo = [];
    const s = globalThis.pedk && pedk.device && pedk.device.setting;
    const anotar = (nombre, r) => {
        crudo.push([nombre, r.crudo]);
        return r.ok ? r.valor : null;
    };

    const dev = instancia(s, 'DeviceInfo');
    const prod = instancia(s, 'ProductInfo');
    crudo.push(['DeviceInfo', dev ? 'ok' : 'NO']);
    crudo.push(['ProductInfo', prod ? 'ok' : 'NO']);

    const serie = anotar('serie', llamar(prod, 'getProductSerialNumber'));
    const modelo = anotar('modelo', llamar(prod, 'getProductName'));
    const uuid = anotar('uuid', llamar(prod, 'getProductUuid'));
    const posicion = anotar('posicion', llamar(prod, 'getProductPosition'));

    const toner = {
        pct: porcentaje(anotar('toner%', deDevice(dev, 'getKTonerRemainVal'))),
        estado: numero(anotar('tonerEstado', llamar(prod, 'getKTonerStatus'))),
    };
    const tambor = {
        pct: porcentaje(anotar('tambor%', deDevice(dev, 'getKDrumModuleRemainVal'))),
        estado: numero(anotar('tamborEstado', llamar(prod, 'getKDrumModuleStatus'))),
    };
    const cobertura = numero(anotar('cobertura', deDevice(dev, 'getDeviceAverageCoverageRate')));
    const fw = {
        dc: anotar('fwDC', deDevice(dev, 'getDC_FW_Version')),
        ec: anotar('fwEC', deDevice(dev, 'getEC_FW_Version')),
    };

    const cont = {};
    const contador = (clave, metodo, args) => {
        const n = numero(anotar(clave, llamar(s, metodo, args)));
        if (n !== null) {
            cont[clave] = n;
        }
    };
    contador('hojas', 'getTotalPrintedSheets');
    contador('mono', 'getTotalMonoPrintPage');
    contador('a4', 'getTotalPagesByMediaSize', [tamanio('MEDIA_SIZE_A4')]);
    contador('carta', 'getTotalPagesByMediaSize', [tamanio('MEDIA_SIZE_LETTER')]);
    contador('oficio', 'getTotalPagesByMediaSize', [tamanio('MEDIA_SIZE_LEGAL')]);
    contador('fbCopia', 'getFBScanCopyedPage');
    contador('fbPc', 'getFBScanHostPage');
    contador('adfCopia', 'getADFScanCopyedPage');
    contador('adfPc', 'getADFScanHostPage');

    const texto = (v) => (typeof v === 'string' && v && !/^E[A-Z]+$/.test(v) ? v.slice(0, 60) : null);
    const informe = {
        v: VERSION_INFORME,
        serie: texto(serie),
        modelo: texto(modelo),
        uuid: texto(uuid),
        posicion: texto(posicion),
        fw: { dc: texto(fw.dc), ec: texto(fw.ec) },
        app: config.WEB_APP,
        toner,
        tambor,
        cobertura,
        cont,
        estados: estados.activos(),
        canal: estados.escuchando(),
        // El equipo va ~8 h adelantado; el servidor pone su propia hora al recibir.
        enviado: Date.now(),
    };
    return { informe, crudo };
}

/** Líneas cortas para el panel de diagnóstico. */
export function lineas(lectura) {
    const i = lectura.informe;
    const pct = (x) => (x.pct === null ? '?' : x.pct + '%') + ' · estado ' + (x.estado === null ? '?' : x.estado);
    const out = [
        'Equipo: ' + (i.modelo || '?') + ' · ' + (i.serie || '?'),
        'Tóner: ' + pct(i.toner) + (i.toner.modelo ? ' · ' + i.toner.modelo : '')
            + (i.toner.hojasRestantes != null ? ' · quedan ~' + i.toner.hojasRestantes + ' hojas' : ''),
        'Tambor: ' + pct(i.tambor) + (i.tambor.modelo ? ' · ' + i.tambor.modelo : '')
            + (i.tambor.hojas != null ? ' · ' + i.tambor.hojas + ' hojas hechas' : ''),
        'Cobertura: ' + (i.cobertura === null ? '?' : i.cobertura + '%') + ' · FW ' + (i.fw.dc || '?'),
        'Contadores: ' + (Object.keys(i.cont).map((k) => k + ' ' + i.cont[k]).join(', ') || 'ninguno'),
        'Avisos activos: ' + (i.estados.map((x) => x.replace('PEDK_SID_', '')).join(',') || 'ninguno'),
    ];
    // Lo crudo también al panel: es lo que hay que ver si algo sale '?'.
    for (const [k, v] of lectura.crudo) {
        out.push(k + ': ' + v);
    }
    return out;
}

/** Al log, una línea por lectura: es lo que hay que mirar tras la prueba. */
export function volcar(lectura) {
    for (const [k, v] of lectura.crudo) {
        log(k + ' = ' + v);
    }
    log('informe ' + JSON.stringify(lectura.informe));
}

/* ------------------------------------------------------------------ */
/* Envío                                                                */
/* ------------------------------------------------------------------ */

function http() {
    return (globalThis.pedk && pedk.net && pedk.net.http) || null;
}

export function puedeEnviar() {
    const h = http();
    return !!(h && typeof h.fetchData === 'function' && typeof h.Request === 'function');
}

/* ------------------------------------------------------------------ */
/* Lo que el SDK no da: la web propia del equipo                        */
/* ------------------------------------------------------------------ */

/**
 * MEDIDO el 07-10-2026 con curl desde el PC: la web de Pantum del equipo, SIN iniciar
 * sesión, da en `/shtml/omDB.shtml?DEVICE` (la página "Información del dispositivo")
 * todo lo que al SDK le falta, como líneas JS con el valor en base64:
 *
 *   SN.DATA.TonerRemain = new OM('NzY=', 'TonerRemain', ...)   -> "76"
 *
 *   CartridgeType "TLB5220", TonerRemain "76", printedPages "480", aveCoverage "8",
 *   expectedPrintNum "776", drumType "DLB5220", drumRemain "98", drumPrintedNum "480",
 *   TotalPageCnt "814", omFirmVersion "3.H.1.2", omPowerOnCount "427". 1869 bytes.
 *
 * La app la pide a sí misma (127.0.0.1), así funciona igual con el servidor en la nube.
 * OJO: INICIAR SESIÓN en esa web deja sorda a la app (06-10-2026); esto no inicia
 * sesión, sólo lee lo que la página enseña a cualquiera. SIN MEDIR desde la app.
 */
const RUTA_WEB_EQUIPO = '/shtml/omDB.shtml?DEVICE';
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** base64 -> texto (los valores son ASCII; el motor del equipo puede no tener atob). */
export function base64(s) {
    let bits = 0;
    let n = 0;
    let out = '';
    for (const c of String(s)) {
        const v = B64.indexOf(c);
        if (v < 0) {
            continue;
        }
        bits = (bits << 6) | v;
        n += 6;
        if (n >= 8) {
            n -= 8;
            out += String.fromCharCode((bits >> n) & 0xff);
        }
    }
    return out;
}

/** Las líneas `SN.DATA.x = new OM('b64', 'x', ...)` -> {x: 'texto'}. */
export function leerOmDB(texto) {
    const out = {};
    const re = /new OM\('([^']*)',\s*'([A-Za-z0-9_]+)'/g;
    let m;
    while ((m = re.exec(String(texto || ''))) !== null) {
        out[m[2]] = base64(m[1]);
    }
    return out;
}

/** Lo de la web, añadido al informe. Sólo lo que sea un número o texto razonable. */
export function completarConWeb(informe, om) {
    const pct = (v) => porcentaje(v);
    const n = (v) => numero(v);
    const t = (v) => (typeof v === 'string' && /^[\w .-]{1,30}$/.test(v) ? v : null);
    if (pct(om.TonerRemain) !== null) {
        informe.toner.pct = pct(om.TonerRemain);
    }
    if (pct(om.drumRemain) !== null) {
        informe.tambor.pct = pct(om.drumRemain);
    }
    informe.toner.modelo = t(om.CartridgeType);
    informe.toner.hojasRestantes = n(om.expectedPrintNum);
    informe.toner.hojas = n(om.printedPages);
    informe.tambor.modelo = t(om.drumType);
    informe.tambor.hojas = n(om.drumPrintedNum);
    if (informe.cobertura === null && n(om.aveCoverage) !== null) {
        informe.cobertura = n(om.aveCoverage);
    }
    if (!informe.fw.dc && t(om.omFirmVersion)) {
        informe.fw.dc = t(om.omFirmVersion);
    }
    if (n(om.TotalPageCnt) !== null) {
        informe.cont.total = n(om.TotalPageCnt);
    }
    if (n(om.omPowerOnCount) !== null) {
        informe.cont.encendidos = n(om.omPowerOnCount);
    }
    informe.web = true;
    return informe;
}

/**
 * Pide la página del equipo y completa el informe. `alTerminar({ok, detalle})` se
 * llama UNA vez; si falla, el informe sigue valiendo con lo del SDK.
 */
/** IPv4 de verdad (no un ERROR_NO, no 0.0.0.0). */
function ipValida(v) {
    return typeof v === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(v) && v !== '0.0.0.0';
}

/**
 * Las IP propias del equipo, de cable y wifi (pedk.device.setting.netsetting).
 * @returns {string[]}
 */
export function ipsDelEquipo() {
    const s = globalThis.pedk && pedk.device && pedk.device.setting;
    const ns = instancia(s, 'netsetting');
    const out = [];
    for (const m of ['getWiredNetIPv4Addr', 'getWiFiIpAddrInfo']) {
        const r = llamar(ns, m);
        log(m + ' = ' + r.crudo);
        if (r.ok && ipValida(r.valor) && out.indexOf(r.valor) < 0) {
            out.push(r.valor);
        }
    }
    return out;
}

/** Una petición a la web del equipo en `host`. `cb({ok, detalle, om})` UNA vez. */
function pedirWeb(h, host, cb) {
    const t0 = Date.now();
    let hecho = false;
    const fin = (ok, detalle, om) => {
        if (hecho) {
            return;
        }
        hecho = true;
        log('web del equipo en ' + host + ': ' + (ok ? 'OK' : 'FALLÓ') + ' en ' + (Date.now() - t0) + ' ms · ' + detalle);
        cb({ ok, detalle, om });
    };
    try {
        const req = new h.Request('http://' + host + RUTA_WEB_EQUIPO, 'GET', new h.Headers('Accept', 'text/plain'), null);
        if (typeof req.setTimeout === 'function') {
            req.setTimeout(config.MONITOREO_TIMEOUT_MS);
        }
        h.fetchData(req, guard('monitoreoWeb', (error, resp) => {
            const codigo = resp && resp.code;
            const cuerpo = resp && resp.body;
            // Lo que llega de verdad, para saber cómo entrega fetchData un texto que no es JSON.
            log('web ' + host + ': code ' + codigo + ' · error ' + String(error).slice(0, 60)
                + ' · body ' + typeof cuerpo + ' ' + String(typeof cuerpo === 'string' ? cuerpo.length : JSON.stringify(cuerpo)).slice(0, 60));
            if (!(codigo >= 200 && codigo < 300) || typeof cuerpo !== 'string') {
                fin(false, 'respuesta ' + (codigo || '?') + ' ' + String(error).slice(0, 24) + ' · body ' + typeof cuerpo);
                return;
            }
            const om = leerOmDB(cuerpo);
            log('web ' + host + ': ' + JSON.stringify(om).slice(0, 600));
            if (om.TonerRemain === undefined && om.drumRemain === undefined) {
                fin(false, 'la página no trae tóner ni tambor');
                return;
            }
            fin(true, 'ok', om);
        }));
    } catch (e) {
        fin(false, 'LANZÓ ' + corto(e));
        return;
    }
    setTimeout(guard('monitoreoWebReloj', () => fin(false, 'sin respuesta')), config.MONITOREO_TIMEOUT_MS + 2000);
}

/**
 * Pide la página del equipo y completa el informe. `alTerminar({ok, detalle})` se
 * llama UNA vez; si falla, el informe sigue valiendo con lo del SDK.
 *
 * MEDIDO el 07-10-2026: por 127.0.0.1 la app recibe `code -2` "Connection Refused"
 * (la web del equipo no escucha ahí). Por la IP propia SÍ: code 200, body String de
 * 1869 bytes, en 100 ms, y la app siguió respondiendo. Se prueban 127.0.0.1, cable y
 * wifi, y la que funcione se recuerda para la próxima.
 */
let hostQueFunciona = null;

export function leerWebEquipo(informe, alTerminar) {
    const h = http();
    if (!puedeEnviar()) {
        alTerminar({ ok: false, detalle: 'sin fetchData' });
        return;
    }
    const ips = ipsDelEquipo();
    const hosts = [];
    for (const x of [hostQueFunciona, '127.0.0.1'].concat(ips)) {
        if (x && hosts.indexOf(x) < 0) {
            hosts.push(x);
        }
    }
    const fallos = [];
    const siguiente = (k) => {
        if (k >= hosts.length) {
            alTerminar({ ok: false, detalle: fallos.join(' | ').slice(0, 120) });
            return;
        }
        pedirWeb(h, hosts[k], (r) => {
            if (!r.ok) {
                fallos.push(hosts[k] + ': ' + r.detalle);
                siguiente(k + 1);
                return;
            }
            hostQueFunciona = hosts[k];
            // La IP por la que contestó es la que el equipo usa de verdad. MEDIDO
            // 07-10-2026: el cable da 192.168.0.103 (sin conectar, Connection Refused a
            // los 3 s) y la wifi 192.168.0.102, que es la buena.
            if (hosts[k] !== '127.0.0.1') {
                informe.ipLocal = hosts[k];
            }
            completarConWeb(informe, r.om);
            alTerminar({ ok: true, detalle: hosts[k] + ' · tóner ' + informe.toner.pct + '% · tambor ' + informe.tambor.pct + '%' });
        });
    };
    siguiente(0);
}

let enCurso = false;

/**
 * Manda el informe por POST. `alTerminar({ok, detalle, ms})` se llama UNA vez, sea
 * por la respuesta, por un fallo o por el reloj de seguridad (si el firmware no
 * llamara nunca al callback, la pantalla no se queda esperando para siempre).
 */
export function enviar(url, informe, alTerminar) {
    const fin = (() => {
        let hecho = false;
        return (ok, detalle) => {
            if (hecho) {
                return;
            }
            hecho = true;
            enCurso = false;
            const ms = Date.now() - t0;
            log('envío ' + (ok ? 'OK' : 'FALLÓ') + ' en ' + ms + ' ms: ' + detalle);
            if (alTerminar) {
                alTerminar({ ok, detalle, ms });
            }
        };
    })();
    const t0 = Date.now();
    const h = http();
    if (!puedeEnviar()) {
        fin(false, 'el equipo no tiene fetchData');
        return false;
    }
    if (enCurso) {
        fin(false, 'ya hay un envío en curso');
        return false;
    }
    enCurso = true;
    const cuerpo = JSON.stringify(informe);
    log('enviando ' + cuerpo.length + ' bytes a ' + url);
    try {
        const cab = new h.Headers('Content-Type', 'application/json');
        if (typeof cab.set === 'function') {
            cab.set('X-Vizo-Clave', config.MONITOREO_CLAVE);
        }
        const req = new h.Request(url, 'POST', cab, new h.RequestBody(informe));
        if (typeof req.setTimeout === 'function') {
            req.setTimeout(config.MONITOREO_TIMEOUT_MS);
        }
        const r = h.fetchData(req, guard('monitoreoRespuesta', (error, resp) => {
            const codigo = resp && resp.code;
            if (codigo >= 200 && codigo < 300) {
                fin(true, 'el servidor respondió ' + codigo);
            } else {
                fin(false, 'respuesta ' + (codigo || String(error).slice(0, 30)));
            }
        }));
        log('fetchData devolvió ' + JSON.stringify(r));
    } catch (e) {
        fin(false, 'LANZÓ ' + corto(e));
        return false;
    }
    setTimeout(guard('monitoreoReloj', () => fin(false, 'sin respuesta en '
        + (config.MONITOREO_TIMEOUT_MS / 1000) + ' s')), config.MONITOREO_TIMEOUT_MS + 2000);
    return true;
}
