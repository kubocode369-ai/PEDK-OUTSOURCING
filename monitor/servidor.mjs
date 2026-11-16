/**
 * MONITOR VIZO: recibe lo que mandan las impresoras y lo enseña por empresa.
 *
 *   Arrancar:  doble clic en "Iniciar monitor.bat"  (o: node monitor/servidor.mjs)
 *   Panel:     http://localhost:8290
 *   Impresoras: POST http://<este-pc>:8290/api/v1/reporte   (cabecera X-Vizo-Clave)
 *
 * Sin dependencias: sólo Node 18 o más nuevo. Lo mismo corre luego en la nube detrás
 * de un proxy con HTTPS (Caddy/nginx); la carpeta de datos se cambia con MONITOR_DATOS
 * y el puerto con MONITOR_PUERTO.
 */
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { Almacen } from './lib/almacen.mjs';
import { vista, hojasDiarias, recambios } from './lib/analisis.mjs';
import { traducir, PIEZAS } from './lib/estados.mjs';
import { validarInforme } from './lib/informe.mjs';

const AQUI = dirname(fileURLToPath(import.meta.url));
const DATOS = process.env.MONITOR_DATOS || join(AQUI, 'datos');
const PUBLICO = join(AQUI, 'publico');
const MAX_CUERPO = 16 * 1024;

/* ---------------- configuración ---------------- */

const CONFIG_DEFECTO = {
    puerto: 8290,
    /** La que lleva cada Vizo en config.MONITOREO_CLAVE. */
    claveDispositivos: 'vizo-pruebas',
    /** Cada cuánto se le pide a la impresora que informe (segundos). */
    intervaloS: 3600,
    /** Sin noticias en este tiempo = "sin conexión". 2,5 informes. */
    sinConexionMin: 150,
    umbralToner: 15,
    umbralTambor: 10,
    /** Si el pronóstico dice que se acaba en menos de esto, se pide llevarlo. */
    diasAnticipo: 14,
    admin: null,
};

const almacen = new Almacen(DATOS);
const rutaConfig = join(DATOS, 'config.json');
let cfg = Object.assign({}, CONFIG_DEFECTO,
    existsSync(rutaConfig) ? JSON.parse(readFileSync(rutaConfig, 'utf8')) : {});
function guardarConfig() {
    writeFileSync(rutaConfig, JSON.stringify(cfg, null, 2));
}
if (!existsSync(rutaConfig)) guardarConfig();
const PUERTO = Number(process.env.MONITOR_PUERTO) || cfg.puerto;

/* ---------------- sesiones del panel ---------------- */

const sesiones = new Map();
const SESION_MS = 12 * 3600 * 1000;

function hash(clave, sal) {
    return scryptSync(String(clave), sal, 32).toString('hex');
}

function claveCorrecta(clave) {
    if (!cfg.admin) return false;
    const a = Buffer.from(hash(clave, cfg.admin.sal), 'hex');
    const b = Buffer.from(cfg.admin.hash, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
}

function abrirSesion(res) {
    const token = randomBytes(24).toString('hex');
    sesiones.set(token, Date.now() + SESION_MS);
    res.setHeader('Set-Cookie', 'monitor=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + SESION_MS / 1000);
}

/** "Ver demo.bat": datos de ejemplo, sin contraseña. Nunca con datos reales. */
const DEMO = process.env.MONITOR_DEMO === '1';

function conSesion(req) {
    if (DEMO) return true;
    const m = /(?:^|;\s*)monitor=([a-f0-9]+)/.exec(req.headers.cookie || '');
    const hasta = m && sesiones.get(m[1]);
    if (!hasta || hasta < Date.now()) return false;
    sesiones.set(m[1], Date.now() + SESION_MS);
    return true;
}

/* ---------------- utilidades HTTP ---------------- */

function json(res, codigo, obj) {
    const cuerpo = JSON.stringify(obj);
    res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(cuerpo);
}

function leerCuerpo(req) {
    return new Promise((ok, mal) => {
        let n = 0;
        const trozos = [];
        let demasiado = false;
        req.on('data', (c) => {
            n += c.length;
            if (demasiado) return;          // se deja escurrir para poder contestar 413
            if (n > MAX_CUERPO) {
                demasiado = true;
                trozos.length = 0;
                mal(Object.assign(new Error('demasiado grande'), { codigo: 413 }));
            } else {
                trozos.push(c);
            }
        });
        req.on('end', () => {
            if (demasiado) return;
            const texto = Buffer.concat(trozos).toString('utf8');
            if (!texto) return ok({});
            try {
                ok(JSON.parse(texto));
            } catch {
                mal(Object.assign(new Error('JSON no válido'), { codigo: 400 }));
            }
        });
        req.on('error', mal);
    });
}

const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };

function estatico(res, ruta) {
    const rel = normalize(ruta === '/' ? '/index.html' : ruta).replace(/^([/\\])+/, '');
    const f = join(PUBLICO, rel);
    if (!f.startsWith(PUBLICO) || !existsSync(f)) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('No existe');
    }
    res.writeHead(200, { 'Content-Type': TIPOS[extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(readFileSync(f));
}

function ipDe(req) {
    const fwd = req.headers['x-forwarded-for'];
    return String((fwd && fwd.split(',')[0]) || req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}

function hora(t) {
    return new Date(t).toLocaleString('es-EC', { hour12: false });
}

/* ---------------- lo que manda la impresora ---------------- */

async function recibirReporte(req, res) {
    if (req.headers['x-vizo-clave'] !== cfg.claveDispositivos) {
        console.log(hora(Date.now()) + '  RECHAZADO (clave) desde ' + ipDe(req));
        return json(res, 401, { ok: false, error: 'clave' });
    }
    const inf = validarInforme(await leerCuerpo(req));
    if (!inf) return json(res, 400, { ok: false, error: 'informe' });
    const r = almacen.recibir(inf, ipDe(req));
    const cambios = r.aparecidos.map((x) => '+' + traducir(x).texto).concat(r.retirados.map((x) => '-' + traducir(x).texto));
    console.log(hora(Date.now()) + '  ' + inf.serie + (r.nueva ? ' (NUEVA)' : '')
        + '  tóner ' + (inf.toner && inf.toner.pct !== null ? inf.toner.pct + '%' : '?')
        + '  tambor ' + (inf.tambor && inf.tambor.pct !== null ? inf.tambor.pct + '%' : '?')
        + (cambios.length ? '  ' + cambios.join(', ') : ''));
    // Respuesta corta: la impresora no necesita más. `intervalo` la usará la fase 3.
    json(res, 200, { ok: true, intervalo: cfg.intervaloS });
}

/* ---------------- lo que pide el panel ---------------- */

function vistaDe(imp, dias = 60) {
    return vista(imp, almacen.lecturas(imp.serie, dias), cfg);
}

function resumen() {
    return {
        ahora: Date.now(),
        empresas: Object.values(almacen.d.empresas).sort((a, b) => a.nombre.localeCompare(b.nombre)),
        impresoras: Object.values(almacen.d.impresoras).map((i) => vistaDe(i)),
        piezas: PIEZAS,
        ajustes: { intervaloS: cfg.intervaloS, sinConexionMin: cfg.sinConexionMin, umbralToner: cfg.umbralToner, umbralTambor: cfg.umbralTambor, diasAnticipo: cfg.diasAnticipo },
    };
}

function detalle(serie) {
    const imp = almacen.impresora(serie);
    if (!imp) return null;
    const lect = almacen.lecturas(serie, 90);
    // Para la gráfica basta un punto cada ~3 h: 90 días = 720 puntos como mucho.
    const serieGrafica = [];
    let ult = 0;
    for (const l of lect) {
        if (l.t - ult >= 3 * 3600 * 1000 || l === lect[lect.length - 1]) {
            serieGrafica.push({ t: l.t, toner: l.toner, tambor: l.tambor });
            ult = l.t;
        }
    }
    return {
        impresora: vistaDe(imp),
        grafica: serieGrafica,
        diarias: hojasDiarias(lect, 30),
        recambios: { toner: recambios(lect, 'toner'), tambor: recambios(lect, 'tambor') },
        eventos: eventos(200, serie),
    };
}

function eventos(limite, serie) {
    return almacen.d.eventos.filter((e) => !serie || e.serie === serie).slice(-limite).reverse()
        .map((e) => Object.assign({}, e, e.id === 'NUEVA'
            ? { texto: 'Empezó a informar', nivel: 'info', pieza: 'otro' } : traducir(e.id)));
}

async function api(req, res, ruta) {
    const m = req.method;
    if (ruta === '/api/v1/reporte' && m === 'POST') return recibirReporte(req, res);
    if (ruta === '/api/v1/ping') return json(res, 200, { monitor: 'vizo' });

    if (ruta === '/api/v1/sesion') {
        if (m === 'GET') return json(res, 200, { dentro: conSesion(req), crear: !cfg.admin });
        if (m === 'POST') {
            const { clave } = await leerCuerpo(req);
            if (!cfg.admin) {
                if (typeof clave !== 'string' || clave.length < 6) return json(res, 400, { error: 'La contraseña necesita al menos 6 caracteres' });
                const sal = randomBytes(16).toString('hex');
                cfg.admin = { sal, hash: hash(clave, sal) };
                guardarConfig();
            } else if (!claveCorrecta(clave)) {
                await new Promise((r) => setTimeout(r, 800));
                return json(res, 401, { error: 'Contraseña incorrecta' });
            }
            abrirSesion(res);
            return json(res, 200, { ok: true });
        }
        if (m === 'DELETE') {
            res.setHeader('Set-Cookie', 'monitor=; Path=/; Max-Age=0');
            return json(res, 200, { ok: true });
        }
    }

    if (!conSesion(req)) return json(res, 401, { error: 'sesion' });

    if (ruta === '/api/v1/resumen' && m === 'GET') return json(res, 200, resumen());
    if (ruta === '/api/v1/eventos' && m === 'GET') return json(res, 200, eventos(300));

    let x = /^\/api\/v1\/impresoras\/([A-Za-z0-9_-]+)$/.exec(ruta);
    if (x) {
        if (m === 'GET') {
            const d = detalle(x[1]);
            return d ? json(res, 200, d) : json(res, 404, { error: 'no existe' });
        }
        if (m === 'PUT') {
            const imp = almacen.editarImpresora(x[1], await leerCuerpo(req));
            return imp ? json(res, 200, vistaDe(imp)) : json(res, 404, { error: 'no existe' });
        }
        if (m === 'DELETE') return json(res, almacen.borrarImpresora(x[1]) ? 200 : 404, {});
    }

    if (ruta === '/api/v1/empresas' && m === 'POST') {
        const datos = await leerCuerpo(req);
        if (!datos.nombre || !String(datos.nombre).trim()) return json(res, 400, { error: 'Falta el nombre' });
        return json(res, 200, almacen.crearEmpresa(datos));
    }
    x = /^\/api\/v1\/empresas\/([a-z0-9-]+)$/.exec(ruta);
    if (x) {
        if (m === 'PUT') {
            const e = almacen.editarEmpresa(x[1], await leerCuerpo(req));
            return e ? json(res, 200, e) : json(res, 404, { error: 'no existe' });
        }
        if (m === 'DELETE') return json(res, almacen.borrarEmpresa(x[1]) ? 200 : 404, {});
    }
    json(res, 404, { error: 'ruta' });
}

const servidor = createServer(async (req, res) => {
    const ruta = new URL(req.url, 'http://x').pathname;
    try {
        if (ruta.startsWith('/api/')) return await api(req, res, ruta);
        if (req.method === 'GET') return estatico(res, ruta);
        res.writeHead(405).end();
    } catch (e) {
        if (!res.headersSent) json(res, e.codigo || 500, { error: e.message });
        if (!e.codigo) console.error(e);
    }
});

function guardarYSalir() {
    almacen.guardarYa();
    process.exit(0);
}
process.on('SIGINT', guardarYSalir);
process.on('SIGTERM', guardarYSalir);

servidor.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
        console.log('');
        console.log('  NO SE PUDO ARRANCAR: el puerto ' + PUERTO + ' ya está en uso.');
        console.log('  ¿Ya hay otra ventana del monitor abierta? Ciérrela y vuelva a abrir esto.');
        console.log('  Si no, otro programa usa ese puerto: cambie "puerto" en ' + rutaConfig);
        console.log('');
        process.exit(1);
    }
    throw e;
});

servidor.listen(PUERTO, () => {
    console.log('');
    console.log('  MONITOR VIZO funcionando');
    console.log('  Panel:       http://localhost:' + PUERTO);
    console.log('  Impresoras:  POST http://<IP de este PC>:' + PUERTO + '/api/v1/reporte');
    console.log('  Datos en:    ' + DATOS);
    console.log('  (No cierre esta ventana mientras quiera recibir informes)');
    console.log('');
    comprobarPuerto();
});

/**
 * Medido el 07-10-2026: Windows deja que DOS programas escuchen en el mismo puerto sin
 * dar error. En el PC de pruebas Wondershare (WsToastNotification) tenía el 8090 en
 * IPv4 y la impresora le hablaba a él (contestaba 501), no al monitor. Por eso, al
 * arrancar, se pregunta por IPv4 quién contesta de verdad.
 */
async function comprobarPuerto() {
    // Por las IP de la red, como llega la impresora: por 127.0.0.1 contestaba el
    // monitor y por 192.168.0.100 el otro programa.
    const ips = Object.values(networkInterfaces()).flat()
        .filter((x) => x && x.family === 'IPv4' && !x.internal).map((x) => x.address);
    let malas = [];
    for (const ip of ips.length ? ips : ['127.0.0.1']) {
        try {
            const r = await fetch('http://' + ip + ':' + PUERTO + '/api/v1/ping', { signal: AbortSignal.timeout(3000) });
            const j = await r.json();
            if (j.monitor === 'vizo') continue;
        } catch { /* cuenta como mala */ }
        malas.push(ip);
    }
    if (!malas.length) return;
    console.log('  ************************************************************');
    console.log('  OJO: OTRO PROGRAMA está usando el puerto ' + PUERTO + ' (en ' + malas.join(', ') + ').');
    console.log('  Las impresoras le hablarán a él y no a este monitor.');
    console.log('  Cambie "puerto" en ' + rutaConfig);
    console.log('  (y la dirección en la impresora), y vuelva a abrir esto.');
    console.log('  ************************************************************');
}
