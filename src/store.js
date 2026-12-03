/**
 * Memoria del equipo: usuarios, contadores, registro y ajustes. No hay servidor: esto
 * es la fuente de verdad, y por eso se guarda en DOS SITIOS a la vez.
 *
 * POR QUÉ SE PERDÍAN LOS USUARIOS AL REINICIAR (medido el 17-09-2026 con
 * Diagnóstico > Probar memoria, log [explorar]):
 *
 *   `getUserDefinedData()` NO devuelve un objeto como dice la doc del SDK: en esta
 *   impresora devuelve un STRING (`""` con la memoria vacía). El código comprobaba
 *   `typeof todo === 'object'` y por tanto **nunca conseguía releer sus propios
 *   datos**: cada arranque empezaba con cero usuarios. No era una carrera al
 *   encender; fallaba siempre. Aquí se parsea el string.
 *
 * Y se guarda además con `Object.save`/`Object.load`, que es lo que la doc recomienda
 * y lo único cuya ida y vuelta está COMPROBADA en este equipo. Ojo: `Object.save`
 * devuelve basura (se midió -4.4e-95, igual que `EncryPrint_start`), así que su
 * retorno no se mira; la escritura se verifica releyéndola.
 *
 * Lo que este equipo NO tiene, por si alguien lo busca: no hay acceso a ficheros de
 * una flash USB (sólo `setUsbHostEnable`, encender/apagar) y `getFileList` no existe.
 * Para sacar o meter datos, lo que sí hay es red: `pedk.net.wget.wget` y
 * `pedk.net.http.uploadFile`.
 *
 * De los PIN sólo se guarda una huella. No es criptografía seria —este motor no trae
 * `crypto`, y un PIN de 4 dígitos se adivina probando—; lo que protege de verdad es
 * el límite de intentos.
 */
import { config } from './config.js';

const CLAVE = 'impresionPin';

/**
 * Fichero de `Object.save`. Se guarda en los dos nombres porque el equipo aceptó los
 * dos y no se sabe cuál sobrevive a una reinstalación: `/storage` es, según la doc,
 * el almacenamiento persistente.
 */
const FICHEROS = ['impresionPin.json', '/storage/impresionPin.json'];

/** Contador donde cae lo que se imprimió sin ninguna sesión abierta. */
export const SIN_SESION = '(sin sesion)';

function ns() {
    return (globalThis.pedk && pedk.device && pedk.device.storage) || null;
}

function vacio() {
    return {
        version: 1,
        /** [{nombre, huella, activo, creado, nombreCompleto?}] */
        usuarios: [],
        /** {nombre: {impresiones, paginas, copias, paginasCopia, escaneos, paginasEscaneo}} */
        contadores: {},
        /** [{hora, quien, tipo, paginas, doc, estado, origen}] — lo más nuevo primero */
        registro: [],
        /** Trabajos del historial ya contados (claves). */
        vistos: [],
        /**
         * Suelo del historial: todo trabajo con número <= éste ya está contado (o es
         * anterior a la app). Ver marcarVistos.
         */
        pisoVisto: 0,
        /**
         * Número de trabajo más alto ya contado. Es la red contra contar dos veces
         * cuando el equipo cambia la hora de una entrada del historial (medido el
         * 25-09-2026: el #290 se contó dos veces). Ver yaVisto.
         */
        maxContado: 0,
        /** false hasta la primera lectura del historial: lo anterior no se cuenta. */
        historialIniciado: false,
        /**
         * Impresión segura: qué hay en cada cajón del equipo (ver retencion.js). Se guarda
         * para que, si la app se reinicia tras un cuelgue, no vuelva a abrir lo que la colgó.
         */
        retencion: retencionVacia(),
        /**
         * Impresión contada por PC: {PC: usuario}. La PC es el nombre que trae el
         * historial (host_name, sin el "pt" que le pone el driver). Ver normalizarPc.
         */
        pcs: {},
        /** PCs vistas imprimiendo: {PC: {veces, ultima}}, para asignarlas desde la web. */
        pcsVistas: {},
        ajustes: {
            /** 'sesion' (desbloquea al entrar) o 'retencion' (impresión confidencial). */
            modo: 'sesion',
            /** Apagado de fábrica: nada se bloquea hasta que el admin lo encienda. */
            bloqueoActivo: false,
            /** Bloquear también la copia desde el panel fuera de sesión. */
            bloquearCopia: false,
            /** Bloquear también el escaneo (panel y desde un PC) fuera de sesión. */
            bloquearEscaneo: false,
            /**
             * Entrar sólo con el PIN, sin escribir el usuario. Apagado de fábrica. Con él
             * encendido, el PIN de cada persona es de 4 dígitos y no se repite: la app
             * reconoce a quién pertenece.
             */
            soloPin: false,
            /**
             * Modo sesión: la impresión desde PC (red) no pide PIN y se cuenta por el
             * nombre de la PC; copia, escaneo y USB siguen con PIN. Pensado para quitar
             * la impresión segura, que en ráfagas cuelga la impresora (01/02-12-2026).
             */
            impresionPorPc: false,
            /**
             * La carpeta compartida a donde va lo que se escanea, con una subcarpeta por
             * persona. {servidor, ruta, usuario, clave, puerto}. Sin servidor, la opción
             * "Mi carpeta" no se le ofrece a nadie.
             *
             * OJO: la contraseña se guarda tal cual porque hay que dársela al equipo en
             * cada trabajo, y por tanto viaja en la copia de seguridad. Use una cuenta
             * de sólo escritura en esa carpeta, no la del administrador del PC.
             */
            carpetaEscaneo: null,
            minutosSesion: config.MINUTOS_SESION_DEFECTO,
            huellaAdmin: null,
            /** 'AAAA-MM-DD hh:mm' del último restablecimiento del PIN de admin por Soprint. */
            pinRestablecido: null,
        },
    };
}

let cache = null;

/**
 * MODO SÓLO LECTURA. El fallo que borraba a los usuarios estaba aquí: una lectura
 * FALLIDA y "todavía no hay nada guardado" acababan las dos en un objeto vacío, y el
 * primer `guardar()` escribía ese vacío ENCIMA de los datos buenos.
 *
 * Y la app escribe a los pocos milisegundos de arrancar: `arrancar()` llama a
 * `historial.vigilar`, que da su primera vuelta en el acto, ve `historialIniciado`
 * falso y llama a `marcarVistos(..., true)`. O sea que el momento más probable de que
 * el almacenamiento aún no responda —recién encendida la impresora— es justo el
 * momento en que la app graba.
 *
 * Ahora se distingue: si la lectura LANZA o no devuelve un objeto, no se guarda nada
 * y se reintenta leer más tarde. Perder los contadores de un rato es reparable;
 * perder los usuarios y el PIN de administrador, no.
 */
let soloLectura = false;
let motivo = null;
let ultimoIntento = 0;
/** Cada cuánto se vuelve a intentar leer mientras se está en sólo lectura. */
const REINTENTO_MS = 15000;

/** @returns {{soloLectura: boolean, motivo: ?string}} */
export function estado() {
    return { soloLectura, motivo };
}

/**
 * Lo que devuelva `getUserDefinedData`, convertido a objeto.
 *
 * En este equipo devuelve un STRING: `""` cuando no hay nada guardado, y el JSON
 * cuando sí. La doc del SDK promete un Object, así que se aceptan los dos. Un string
 * que no sea JSON es un ERROR_NO del SDK: eso LANZA, porque un fallo de lectura no
 * puede confundirse nunca con una memoria vacía (confundirlos era lo que la borraba).
 *
 * @returns {?object} el objeto completo de la memoria, o null si está vacía.
 * @throws si lo devuelto no se entiende.
 */
function comoObjeto(valor) {
    if (valor === null || valor === undefined) {
        return null;
    }
    if (typeof valor === 'object') {
        return valor;
    }
    if (typeof valor === 'string') {
        const s = valor.replace(/^\s+|\s+$/g, '');
        if (s === '') {
            return null;                // memoria vacía (medido en la BM5220ADW)
        }
        const d = JSON.parse(s);        // si es un ERROR_NO, lanza: es lo correcto
        if (!d || typeof d !== 'object') {
            throw new Error('el JSON no es un objeto');
        }
        return d;
    }
    throw new Error('devolvió ' + typeof valor);
}

/** ¿Tiene pinta de ser nuestro registro y no basura? */
function esNuestro(d) {
    return !!d && typeof d === 'object' && Array.isArray(d.usuarios);
}

/** Lee el fichero de `Object.save`. Devuelve null si no hay o no vale. */
function leerFichero() {
    const O = globalThis.Object;
    if (typeof O.load !== 'function') {
        return null;
    }
    for (const f of FICHEROS) {
        try {
            const d = O.load(f);
            if (esNuestro(d)) {
                return d;
            }
        } catch (e) { /* no existe todavía, o no se puede leer: se prueba el siguiente */ }
    }
    return null;
}

/**
 * Lee la memoria del equipo de los dos sitios. Manda el fichero; si está vacío pero
 * `getUserDefinedData` sí tiene datos, se adoptan (y el siguiente guardado los pasa
 * al fichero). Sólo lanza si NINGUNO se pudo leer: con un sitio bueno se sigue.
 *
 * @returns {?object} lo guardado, o null si el equipo está legítimamente vacío.
 */
function leerDelEquipo() {
    const delFichero = leerFichero();
    if (delFichero) {
        return delFichero;
    }
    const s = ns();
    if (!s || typeof s.getUserDefinedData !== 'function') {
        // Sin API no hay nada que proteger: no se puede leer ni escribir.
        return null;
    }
    const todo = comoObjeto(s.getUserDefinedData());
    return (todo && todo[CLAVE]) || null;
}

function cargar() {
    if (cache) {
        // Si se quedó en sólo lectura, se vuelve a intentar de vez en cuando: puede
        // que el almacenamiento sólo estuviera dormido al arrancar.
        if (soloLectura && Date.now() - ultimoIntento >= REINTENTO_MS) {
            ultimoIntento = Date.now();
            try {
                const guardado = leerDelEquipo();
                if (guardado) {
                    cache = normalizar(guardado);
                    soloLectura = false;
                    motivo = null;
                    console.log('[store] la memoria respondió: se recuperan los datos y se vuelve a guardar');
                }
            } catch (e) {
                console.log('[store] sigue sin poder leerse: ' + (e && e.message));
            }
        }
        return cache;
    }
    ultimoIntento = Date.now();
    let guardado = null;
    try {
        guardado = leerDelEquipo();
    } catch (e) {
        soloLectura = true;
        motivo = String((e && e.message) || e).slice(0, 60);
        console.log('[store] NO SE PUDO LEER (' + motivo + '): no se guardará nada para no borrar lo que haya');
    }
    cache = normalizar(guardado);
    return cache;
}

function normalizar(d) {
    const base = vacio();
    if (!d || typeof d !== 'object') {
        return base;
    }
    base.usuarios = Array.isArray(d.usuarios) ? d.usuarios.filter((u) => u && u.nombre) : [];
    base.contadores = d.contadores && typeof d.contadores === 'object' ? d.contadores : {};
    base.registro = Array.isArray(d.registro) ? d.registro : [];
    base.vistos = Array.isArray(d.vistos) ? d.vistos : [];
    base.pisoVisto = Number(d.pisoVisto) > 0 ? Number(d.pisoVisto) : 0;
    base.maxContado = Number(d.maxContado) > 0 ? Number(d.maxContado) : 0;
    base.historialIniciado = !!d.historialIniciado;
    base.retencion = normalizarRetencion(d.retencion);
    base.pcs = normalizarPcs(d.pcs);
    base.pcsVistas = {};
    if (d.pcsVistas && typeof d.pcsVistas === 'object') {
        Object.keys(d.pcsVistas).slice(0, config.PCS_MAX).forEach((k) => {
            const pc = normalizarPc(k);
            const v = d.pcsVistas[k] || {};
            if (pc) base.pcsVistas[pc] = { veces: Math.max(0, Math.floor(Number(v.veces)) || 0), ultima: String(v.ultima || '').slice(0, 19) };
        });
    }
    if (d.ajustes && typeof d.ajustes === 'object') {
        const a = d.ajustes;
        base.ajustes.modo = a.modo === 'retencion' ? 'retencion' : 'sesion';
        base.ajustes.bloqueoActivo = !!a.bloqueoActivo;
        base.ajustes.bloquearCopia = !!a.bloquearCopia;
        base.ajustes.bloquearEscaneo = !!a.bloquearEscaneo;
        base.ajustes.soloPin = !!a.soloPin;
        base.ajustes.impresionPorPc = !!a.impresionPorPc;
        base.ajustes.carpetaEscaneo = normalizarCarpeta(a.carpetaEscaneo);
        if (config.MINUTOS_SESION_OPCIONES.indexOf(a.minutosSesion) >= 0) {
            base.ajustes.minutosSesion = a.minutosSesion;
        }
        base.ajustes.huellaAdmin = a.huellaAdmin || null;
        base.ajustes.pinRestablecido = typeof a.pinRestablecido === 'string' ? a.pinRestablecido.slice(0, 16) : null;
    }
    return base;
}

/** Si ya se comprobó que una escritura llega de verdad al equipo. */
let escrituraComprobada = false;

/**
 * Guarda en los DOS sitios: el fichero de `Object.save` y `setUserDefinedData`.
 * Basta con que uno funcione. Que fallen los dos es lo que se avisa a gritos.
 */
function guardar() {
    if (soloLectura) {
        console.log('[store] NO se guarda: la memoria no se pudo leer (' + motivo + ')');
        return false;
    }
    const enFichero = guardarEnFichero();
    const enMemoria = guardarEnMemoria(enFichero);
    if (!enFichero && !enMemoria) {
        console.log('[store] AVISO GRAVE: no se pudo guardar en ningún sitio');
        return false;
    }
    if (!escrituraComprobada) {
        escrituraComprobada = true;
        comprobarEscritura(enFichero, enMemoria);
    }
    revision++;
    return true;
}

/** `Object.save`: devuelve basura, así que sólo cuenta que no lance. */
function guardarEnFichero() {
    const O = globalThis.Object;
    if (typeof O.save !== 'function') {
        return false;
    }
    let alguno = false;
    for (const f of FICHEROS) {
        try {
            O.save(f, cache);
            alguno = true;
        } catch (e) {
            console.log('[store] Object.save ' + f + ': ' + (e && e.message));
        }
    }
    return alguno;
}

/**
 * Lo que se manda a `setUserDefinedData`: SÓLO lo pequeño y precioso.
 *
 * Medido el 18-09-2026: `getUserDefinedData()` devolvía el JSON CORTADO A MEDIAS
 * ("unexpected end of string", "expecting ']'"), o sea que esta memoria tiene un tope
 * de tamaño. Lo que abulta son `registro` (60 trabajos) y `vistos` (200 claves), que
 * son prescindibles; los usuarios, sus huellas, los contadores y los ajustes caben de
 * sobra. El registro completo vive en el fichero de `Object.save`, que no se corta.
 *
 * Perder `vistos` en esta copia significa que, si alguna vez hubiera que tirar SÓLO de
 * ella, algún trabajo viejo podría contarse dos veces. Es mucho menos malo que quedarse
 * sin la copia entera por no caber.
 */
function paraMemoria() {
    return {
        version: cache.version,
        usuarios: cache.usuarios,
        contadores: cache.contadores,
        historialIniciado: cache.historialIniciado,
        ajustes: cache.ajustes,
        pcs: cache.pcs,
    };
}

/** El aviso de que la memoria no se deja releer se da una vez, no en cada guardado. */
let avisadoRelectura = false;
/** Ídem con el aviso de que los datos ya no caben en la memoria. */
let avisadoTope = false;

/**
 * @param {boolean} hayFichero si el fichero de Object.save se acaba de guardar. Sólo
 *   entonces se puede dejar la memoria sin escribir: si no, sería perder los datos.
 */
function guardarEnMemoria(hayFichero) {
    const s = ns();
    if (!s || typeof s.setUserDefinedData !== 'function') {
        return false;
    }
    // Lo que no cabe se guarda cortado y acaba colgando la app (ver MEMORIA_MAX_BYTES).
    // Ni se escribe ni se relee: el fichero ya tiene los datos.
    if (hayFichero) {
        let largo = 0;
        try {
            largo = JSON.stringify({ [CLAVE]: paraMemoria() }).length;
        } catch (e) {
            largo = Infinity;
        }
        if (largo > config.MEMORIA_MAX_BYTES) {
            if (!avisadoTope) {
                avisadoTope = true;
                console.log('[store] ' + largo + ' bytes no caben en la memoria del equipo (tope '
                    + config.MEMORIA_MAX_BYTES + '): se guarda sólo en el fichero');
            }
            return false;
        }
    }
    try {
        // Se respeta lo que haya de otras apps, pero sólo si se puede leer: si la
        // lectura falla aquí, se escribe únicamente nuestra clave en vez de arrasar.
        let todo = {};
        try {
            todo = comoObjeto(s.getUserDefinedData()) || {};
        } catch (e) {
            if (!avisadoRelectura) {
                avisadoRelectura = true;
                console.log('[store] la memoria no se deja releer (' + (e && e.message)
                    + '): se escribe sólo ' + CLAVE + ' y manda el fichero');
            }
        }
        todo[CLAVE] = paraMemoria();
        s.setUserDefinedData(todo);
        return true;
    } catch (e) {
        console.log('[store] setUserDefinedData: ' + (e && e.message));
        return false;
    }
}

/**
 * La primera escritura se verifica releyéndola, en cada sitio por separado. Ninguna
 * de las dos APIs es de fiar por su retorno: `setUserDefinedData` devuelve un ERROR_NO
 * que la app ignoraba, y `Object.save` devuelve basura (-4.4e-95, medido). Así que la
 * única prueba de que algo se guardó es volver a leerlo.
 *
 * Se comprueba una vez y no en cada trabajo: releer en cada contada sale caro.
 */
function comprobarEscritura(enFichero, enMemoria) {
    let fichero = 'no se intentó';
    if (enFichero) {
        const d = leerFichero();
        fichero = d ? 'ok (' + d.usuarios.length + ' usuario(s))' : 'NO VUELVE';
    }
    let memoria = 'no se intentó';
    if (enMemoria) {
        try {
            const s = ns();
            const todo = comoObjeto(s.getUserDefinedData());
            const d = todo && todo[CLAVE];
            memoria = esNuestro(d) ? 'ok (' + d.usuarios.length + ' usuario(s))' : 'NO VUELVE';
        } catch (e) {
            memoria = 'al releer lanzó ' + (e && e.message);
        }
    }
    console.log('[store] primera escritura · fichero: ' + fichero + ' · memoria: ' + memoria);
}

/* ------------------------------------------------------------------ */
/* Respaldo: sacar todo y volver a meterlo                              */
/* ------------------------------------------------------------------ */

/**
 * Sube de uno en uno con cada guardado. Sirve para que el respaldo automático sepa si
 * hay algo nuevo y no repita el mismo envío cada media hora.
 */
let revision = 0;

export function revisionActual() {
    return revision;
}

/**
 * TODO lo guardado, para la copia de seguridad. Incluye las huellas de los PIN: es lo
 * que hace que la copia sirva para restaurar, y también lo que la vuelve sensible. Una
 * huella de un PIN de 4 dígitos se rompe probando las 10.000, así que este objeto
 * vale lo mismo que la lista de PIN en claro.
 */
export function respaldo() {
    const d = cargar();
    return {
        formato: 1,
        app: config.WEB_APP,
        revision,
        usuarios: d.usuarios,
        contadores: d.contadores,
        registro: d.registro,
        ajustes: d.ajustes,
        pcs: d.pcs,
    };
}

/**
 * Mete usuarios de un respaldo o de una lista preparada a mano.
 *
 * Acepta `{usuarios: [...]}` (un respaldo entero) o directamente `[...]`. Cada usuario
 * vale con `huella` (viene de un respaldo: el PIN sigue siendo el de antes) o con
 * `pin` (una lista escrita a mano: se calcula la huella aquí).
 *
 * NO borra a nadie: lo que ya existe se actualiza y lo que no, se crea. Borrar por
 * error a toda la plantilla desde un fichero mal escrito es un daño que no compensa.
 *
 * @returns {{ok: boolean, creados: number, actualizados: number, malos: number, error?: string}}
 */
export function restaurarUsuarios(entrada) {
    const lista = Array.isArray(entrada) ? entrada
        : (entrada && Array.isArray(entrada.usuarios) ? entrada.usuarios : null);
    if (!lista) {
        return { ok: false, creados: 0, actualizados: 0, malos: 0, error: 'El fichero no trae una lista de usuarios' };
    }
    const d = cargar();
    let creados = 0;
    let actualizados = 0;
    let malos = 0;
    let sinSitio = 0;
    for (const u of lista) {
        const n = normalizarUsuario(u && u.nombre);
        const huellaNueva = u && u.huella ? String(u.huella)
            : (u && pinValido(u.pin) ? huella(n, u.pin) : null);
        if (!usuarioValido(n) || n === SIN_SESION || !huellaNueva) {
            malos++;
            continue;
        }
        // El nombre completo viaja con el usuario; si el fichero no lo trae, se conserva el
        // que ya hubiera (una copia vieja no borra lo que se escribió después).
        const extra = {};
        if (u.nombreCompleto) extra.nombreCompleto = normalizarNombreCompleto(u.nombreCompleto).slice(0, config.NOMBRE_COMPLETO_MAX);
        if (u.correo && correoValido(u.correo)) extra.correo = normalizarCorreo(u.correo);
        const ya = d.usuarios.filter((x) => x.nombre === n)[0];
        if (ya) {
            ya.huella = huellaNueva;
            ya.activo = u.activo === false ? false : true;
            Object.assign(ya, extra);
            actualizados++;
        } else if (d.usuarios.length >= config.USUARIOS_MAX) {
            sinSitio++;
            continue;
        } else {
            d.usuarios.push(Object.assign({
                nombre: n,
                huella: huellaNueva,
                activo: u.activo === false ? false : true,
                creado: u.creado || new Date().toISOString(),
            }, extra));
            creados++;
        }
        intentos.delete(n);
    }
    if (creados || actualizados) {
        guardar();
    }
    return { ok: creados + actualizados > 0, creados, actualizados, malos, sinSitio };
}

/** Nombres con los que se ha llamado la app: un respaldo de antes del cambio sigue valiendo. */
const NOMBRES_APP = [config.WEB_APP, 'impresion-pin-BM5220ADW'];

/**
 * Restaura una COPIA COMPLETA (lo que devuelve respaldo()): usuarios con su PIN, nombre
 * y cédula, contadores, registro y ajustes. Pensado para después de reinstalar, cuando
 * la impresora está vacía y hay que dejarla como estaba.
 *
 * Reglas, para que un fichero viejo no estropee nada:
 *  - usuarios: como restaurarUsuarios, crea y actualiza pero NUNCA borra;
 *  - contadores y registro: sólo si en la impresora aún no hay (si ya se ha contado
 *    algo, mezclar cifras de dos momentos daría totales falsos);
 *  - ajustes: se copian los simples (copia, minutos, PIN de administrador, IP del
 *    respaldo). El modo y el bloqueo NO: tocan los interruptores del equipo y los
 *    aplica quien llama con acciones.js, igual que el panel. Se devuelven en `aplicar`.
 *
 * @returns {{ok: boolean, error?: string, usuarios?: object, contadores?: boolean,
 *            aplicar?: {modo: string, bloqueoActivo: boolean}}}
 */
export function restaurarTodo(copia) {
    if (!copia || typeof copia !== 'object' || !Array.isArray(copia.usuarios)) {
        return { ok: false, error: 'El fichero no es una copia de esta app' };
    }
    if (copia.app && NOMBRES_APP.indexOf(copia.app) < 0) {
        return { ok: false, error: 'El fichero es de otra app (' + String(copia.app).slice(0, 30) + ')' };
    }
    const usuarios = copia.usuarios.length
        ? restaurarUsuarios(copia)
        : { ok: true, creados: 0, actualizados: 0, malos: 0 };
    const d = cargar();
    let contadores = false;
    if (Object.keys(d.contadores).length === 0 && copia.contadores && typeof copia.contadores === 'object') {
        Object.keys(copia.contadores).forEach((quien) => {
            const c = copia.contadores[quien] || {};
            const n = (v) => Math.max(0, Math.floor(Number(v)) || 0);
            d.contadores[String(quien).slice(0, 40)] = {
                impresiones: n(c.impresiones), paginas: n(c.paginas), copias: n(c.copias), paginasCopia: n(c.paginasCopia),
                escaneos: n(c.escaneos), paginasEscaneo: n(c.paginasEscaneo),
            };
        });
        contadores = Object.keys(d.contadores).length > 0;
    }
    if (d.registro.length === 0 && Array.isArray(copia.registro)) {
        d.registro = copia.registro.filter((r) => r && typeof r === 'object').slice(0, config.REGISTRO_MAX);
    }
    // Las PCs asignadas: sólo si aquí no hay ninguna (igual que los contadores).
    if (Object.keys(d.pcs).length === 0) {
        d.pcs = normalizarPcs(copia.pcs);
    }
    const a = normalizar({ usuarios: [], ajustes: copia.ajustes }).ajustes;
    const aj = d.ajustes;
    aj.bloquearCopia = a.bloquearCopia;
    aj.bloquearEscaneo = a.bloquearEscaneo;
    aj.soloPin = a.soloPin;
    aj.carpetaEscaneo = a.carpetaEscaneo;
    aj.minutosSesion = a.minutosSesion;
    aj.huellaAdmin = a.huellaAdmin;
    guardar();
    return { ok: true, usuarios, contadores, aplicar: { modo: a.modo, bloqueoActivo: a.bloqueoActivo, impresionPorPc: a.impresionPorPc } };
}

/** Solo para las pruebas: olvida la copia en memoria y relee del equipo. */
export function _recargar() {
    cache = null;
    intentos.clear();
    soloLectura = false;
    motivo = null;
    ultimoIntento = 0;
    escrituraComprobada = false;
    avisadoRelectura = false;
    revision = 0;
}

/* ------------------------------------------------------------------ */
/* Huellas                                                              */
/* ------------------------------------------------------------------ */

function fnv1a(texto, semilla) {
    let h = semilla >>> 0;
    for (let i = 0; i < texto.length; i++) {
        h ^= texto.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
}

export function huella(nombre, pin) {
    const t = 'impresion-pin|' + String(nombre) + '|' + String(pin);
    return fnv1a(t, 2166136261).toString(16) + fnv1a(t, 0x9747b28c).toString(16);
}

/* ------------------------------------------------------------------ */
/* Ajustes y administrador                                              */
/* ------------------------------------------------------------------ */

/**
 * Deja la carpeta en {servidor, ruta, usuario, clave, puerto} o en null. Sin servidor
 * no hay carpeta: media configuración es peor que ninguna.
 */
export function normalizarCarpeta(c) {
    if (!c || typeof c !== 'object') {
        return null;
    }
    const texto = (v, max) => String(v === undefined || v === null ? '' : v)
        .replace(/[<>;"\r\n\t]/g, '').trim().slice(0, max);
    const servidor = texto(c.servidor, 60);
    if (!servidor) {
        return null;
    }
    const puerto = Math.floor(Number(c.puerto));
    return {
        servidor,
        ruta: texto(c.ruta, 80),
        usuario: texto(c.usuario, 40),
        clave: texto(c.clave, 40),
        puerto: puerto > 0 && puerto <= 65535 ? puerto : 445,
    };
}

/** La carpeta compartida de los escaneos, o null si no hay ninguna configurada. */
export function carpetaEscaneo() {
    return cargar().ajustes.carpetaEscaneo || null;
}

export function ajustes() {
    return cargar().ajustes;
}

/* ------------------------------------------------------------------ */
/* Impresión contada por PC                                             */
/* ------------------------------------------------------------------ */

/** ¿La impresión desde PC va libre y contada por PC? (sólo en modo sesión) */
export function impresionPorPc() {
    const a = cargar().ajustes;
    return a.modo === 'sesion' && !!a.impresionPorPc;
}

/**
 * El nombre de la PC tal como se guarda. El historial lo trae con "pt" delante
 * (medido el 02-12-2026: "ptDESKTOP-PKLEIH9" para la PC DESKTOP-PKLEIH9, en tres PCs).
 * Si una PC se llamara de verdad "PT..." y un driver no añadiera el prefijo, saldría sin
 * esas dos letras: no importa, la misma PC da siempre la misma clave.
 */
export function normalizarPc(texto) {
    let s = String(texto === undefined || texto === null ? '' : texto).trim();
    if (/^pt./i.test(s)) {
        s = s.slice(2);
    }
    s = s.toUpperCase().replace(/[^A-Z0-9._-]/g, '').slice(0, 30);
    return s || null;
}

function normalizarPcs(p) {
    const r = {};
    if (p && typeof p === 'object') {
        Object.keys(p).slice(0, config.PCS_MAX).forEach((k) => {
            const pc = normalizarPc(k);
            const u = normalizarUsuario(p[k]);
            if (pc && usuarioValido(u) && u !== SIN_SESION) r[pc] = u;
        });
    }
    return r;
}

/** A quién se le cuenta lo que imprime esa PC (null si no está asignada). */
export function usuarioDePc(pc) {
    const k = normalizarPc(pc);
    return (k && cargar().pcs[k]) || null;
}

/**
 * Asigna una PC a un usuario que exista. Sin usuario, la quita.
 * @returns {{ok: boolean, error?: string, pc?: string}}
 */
export function asignarPc(pc, usuario) {
    const d = cargar();
    const k = normalizarPc(pc);
    if (!k) {
        return { ok: false, error: 'Falta el nombre de la PC' };
    }
    const u = normalizarUsuario(usuario);
    if (!u) {
        delete d.pcs[k];
        guardar();
        return { ok: true, pc: k };
    }
    if (!d.usuarios.some((x) => x.nombre === u)) {
        return { ok: false, error: 'No existe el usuario ' + u };
    }
    if (!d.pcs[k] && Object.keys(d.pcs).length >= config.PCS_MAX) {
        return { ok: false, error: 'Máximo ' + config.PCS_MAX + ' PCs' };
    }
    d.pcs[k] = u;
    guardar();
    return { ok: true, pc: k };
}

/**
 * Apunta que una PC imprimió. NO guarda: se llama justo antes de contar(), que guarda.
 * Se quedan las PCS_MAX más recientes.
 */
export function anotarPcVista(pc, hora) {
    const d = cargar();
    const k = normalizarPc(pc);
    if (!k) {
        return;
    }
    const v = d.pcsVistas[k] || { veces: 0, ultima: '' };
    v.veces += 1;
    v.ultima = String(hora || new Date().toISOString().slice(0, 19).replace('T', ' ')).slice(0, 19);
    d.pcsVistas[k] = v;
    const claves = Object.keys(d.pcsVistas);
    if (claves.length > config.PCS_MAX) {
        claves.sort((a, b) => (d.pcsVistas[a].ultima < d.pcsVistas[b].ultima ? -1 : 1));
        delete d.pcsVistas[claves[0]];
    }
}

/** Las PCs asignadas a un usuario, ordenadas. */
export function pcsDeUsuario(nombre) {
    const n = normalizarUsuario(nombre);
    const p = cargar().pcs;
    return Object.keys(p).filter((k) => p[k] === n).sort();
}

/** "DESKTOP-A, ptLAPTOP-B" -> ['DESKTOP-A', 'LAPTOP-B'] (sin repetir). */
export function leerPcs(texto) {
    return String(texto === undefined || texto === null ? '' : texto).split(/[\s,;]+/)
        .map(normalizarPc).filter((x, i, a) => x && a.indexOf(x) === i);
}

/**
 * Deja a `nombre` con exactamente las PCs de `texto` (separadas por comas; vacío = ninguna).
 * Una PC que era de otra persona pasa a ésta, y se dice en `movidas`.
 * @returns {{ok: boolean, error?: string, pcs?: string[], movidas?: Array<{pc: string, de: string}>}}
 */
export function fijarPcsDeUsuario(nombre, texto) {
    const d = cargar();
    const n = normalizarUsuario(nombre);
    if (!d.usuarios.some((u) => u.nombre === n)) {
        return { ok: false, error: 'No existe el usuario ' + n };
    }
    const nuevas = leerPcs(texto);
    if (nuevas.length > config.PCS_POR_USUARIO) {
        return { ok: false, error: 'Máximo ' + config.PCS_POR_USUARIO + ' PCs por usuario' };
    }
    const quedan = Object.keys(d.pcs).filter((k) => d.pcs[k] !== n && nuevas.indexOf(k) < 0);
    if (quedan.length + nuevas.length > config.PCS_MAX) {
        return { ok: false, error: 'Máximo ' + config.PCS_MAX + ' PCs en total' };
    }
    const movidas = nuevas.filter((pc) => d.pcs[pc] && d.pcs[pc] !== n).map((pc) => ({ pc, de: d.pcs[pc] }));
    const antes = pcsDeUsuario(n);
    if (antes.join() === nuevas.slice().sort().join()) {
        return { ok: true, pcs: antes, movidas: [] };
    }
    Object.keys(d.pcs).forEach((k) => {
        if (d.pcs[k] === n) delete d.pcs[k];
    });
    nuevas.forEach((pc) => { d.pcs[pc] = n; });
    guardar();
    return { ok: true, pcs: nuevas, movidas };
}

/** [{pc, usuario, veces, ultima}]: las sin asignar primero, luego por nombre. */
export function pcs() {
    const d = cargar();
    const todas = {};
    Object.keys(d.pcsVistas).forEach((k) => { todas[k] = true; });
    Object.keys(d.pcs).forEach((k) => { todas[k] = true; });
    return Object.keys(todas).map((pc) => ({
        pc,
        usuario: d.pcs[pc] || null,
        veces: (d.pcsVistas[pc] && d.pcsVistas[pc].veces) || 0,
        ultima: (d.pcsVistas[pc] && d.pcsVistas[pc].ultima) || '',
    })).sort((a, b) => (!!a.usuario - !!b.usuario) || (a.pc < b.pc ? -1 : 1));
}

export function cambiarAjuste(clave, valor) {
    cargar().ajustes[clave] = valor;
    guardar();
    return cache.ajustes;
}

export function esPinAdmin(pin) {
    if (!pin) {
        return false;
    }
    const h = cargar().ajustes.huellaAdmin;
    return h ? h === huella('#admin', pin) : String(pin) === config.PIN_ADMIN_FABRICA;
}

export function pinValido(pin) {
    const p = String(pin || '');
    return /^[0-9]+$/.test(p) && p.length >= config.PIN_MIN && p.length <= config.PIN_MAX;
}

export function cambiarPinAdmin(pin) {
    if (!pinValido(pin)) {
        return false;
    }
    cambiarAjuste('huellaAdmin', huella('#admin', pin));
    return true;
}

export function pinAdminDeFabrica() {
    return !cargar().ajustes.huellaAdmin;
}

/**
 * El PIN de admin vuelve al de fábrica (rescate.js, con el código de Soprint). Sólo
 * eso: usuarios, contadores y demás ajustes no se tocan. Queda la fecha, para que el
 * administrador vea en Ajustes que se hizo.
 */
export function restablecerPinAdmin() {
    const a = cargar().ajustes;
    a.huellaAdmin = null;
    a.pinRestablecido = new Date().toISOString().slice(0, 16).replace('T', ' ');
    guardar();
}

/** Fecha del último restablecimiento por Soprint, o null. */
export function pinRestablecido() {
    return cargar().ajustes.pinRestablecido || null;
}

/* ------------------------------------------------------------------ */
/* Usuarios                                                             */
/* ------------------------------------------------------------------ */

function retencionVacia() {
    /*
     * listas: {cajón: {docs: [{usuario, item}], cola}}  lo que la app vio llegar a cada
     *         cajón, en orden (la posición es la que pide el equipo para imprimir);
     *         cola = puede haber detrás documentos que la app no vio llegar
     * habitual: {usuario: cajón}  desde dónde mandó la última vez
     * consultando: cajón al que una versión anterior estaba preguntando (o null)
     */
    return { listas: {}, habitual: {}, consultando: null };
}

function normalizarRetencion(r) {
    const b = retencionVacia();
    if (!r || typeof r !== 'object') {
        return b;
    }
    if (r.listas && typeof r.listas === 'object') {
        Object.keys(r.listas).slice(0, 300).forEach((k) => {
            const v = r.listas[k];
            if (!v || typeof v !== 'object') {
                return;
            }
            const docs = (Array.isArray(v.docs) ? v.docs : []).slice(0, 200)
                .filter((d) => d && d.item && d.usuario)
                .map((d) => ({ usuario: String(d.usuario), item: String(d.item) }));
            b.listas[k] = { docs, cola: !!v.cola };
        });
    }
    if (r.habitual && typeof r.habitual === 'object') {
        Object.keys(r.habitual).slice(0, 2000).forEach((u) => {
            b.habitual[u] = String(r.habitual[u]);
        });
    }
    b.consultando = r.consultando ? String(r.consultando) : null;
    return b;
}

/** El estado de la impresión segura, para modificarlo en el sitio (luego guardarRetencion). */
export function estadoRetencion() {
    return cargar().retencion;
}

export function guardarRetencion() {
    guardar();
}

export function normalizarUsuario(texto) {
    return String(texto || '').trim().toLowerCase();
}

export function usuarioValido(texto) {
    const n = normalizarUsuario(texto);
    return n.length >= 1 && n.length <= config.USUARIO_MAX && /^[a-z0-9._-]+$/.test(n);
}

export function usuarios() {
    return cargar().usuarios.slice().sort((a, b) => (a.nombre < b.nombre ? -1 : 1));
}

/** La ficha de una persona, o null. */
export function usuario(nombre) {
    return buscar(nombre);
}

function buscar(nombre) {
    const n = normalizarUsuario(nombre);
    return cargar().usuarios.filter((u) => u.nombre === n)[0] || null;
}

/*
 * Datos de la persona: para saber QUIÉN es cada usuario (el usuario es corto, como el
 * Nombre del driver). Opcionales: el panel de la impresora da de alta sin ellos.
 */

/** Espacios de más fuera; nada que pueda romper el HTML o el CSV. */
export function normalizarNombreCompleto(texto) {
    return String(texto || '').replace(/[<>;"\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Valida y normaliza {nombreCompleto}.
 * @returns {{ok: boolean, error?: string, datos?: {nombreCompleto: string}}}
 */
function validarDatos(datos) {
    const nombreCompleto = normalizarNombreCompleto(datos && datos.nombreCompleto);
    if (nombreCompleto.length > config.NOMBRE_COMPLETO_MAX) {
        return { ok: false, error: 'Nombre completo de hasta ' + config.NOMBRE_COMPLETO_MAX + ' letras' };
    }
    const correo = normalizarCorreo(datos && datos.correo);
    if (correo && !correoValido(correo)) {
        return { ok: false, error: 'Correo no válido' };
    }
    return { ok: true, datos: { nombreCompleto, correo } };
}

/** El correo a donde mandar lo que escanee esta persona. Vacío = no se le ofrece. */
export function normalizarCorreo(texto) {
    return String(texto || '').replace(/[<>;"\r\n\t\s]/g, '').trim().toLowerCase().slice(0, config.CORREO_MAX);
}

export function correoValido(texto) {
    const c = normalizarCorreo(texto);
    return /^[^@]+@[^@.]+(\.[^@.]+)+$/.test(c);
}

/** Valida y crea SIN guardar: agregarUsuario guarda una vez; importarUsuarios, al final. */
function crearUsuario(nombre, pin, datos) {
    const n = normalizarUsuario(nombre);
    if (!usuarioValido(n)) {
        return { ok: false, error: 'Usuario no válido (a-z, 0-9, . _ -)' };
    }
    if (n === SIN_SESION) {
        return { ok: false, error: 'Nombre reservado' };
    }
    if (buscar(n)) {
        return { ok: false, error: 'Ese usuario ya existe', existe: true };
    }
    if (cargar().usuarios.length >= config.USUARIOS_MAX) {
        return { ok: false, error: 'Máximo de ' + config.USUARIOS_MAX + ' usuarios alcanzado', lleno: true };
    }
    const p = revisarPin(n, pin);
    if (!p.ok) {
        return p;
    }
    const v = validarDatos(datos);
    if (!v.ok) {
        return v;
    }
    cargar().usuarios.push(Object.assign({ nombre: n, huella: huella(n, pin), activo: true,
        creado: new Date().toISOString() }, v.datos));
    return { ok: true };
}

/** `datos` = {nombreCompleto}, opcional. */
export function agregarUsuario(nombre, pin, datos) {
    const r = crearUsuario(nombre, pin, datos);
    if (r.ok) {
        guardar();
    }
    return r;
}

/**
 * Alta EN BLOQUE (importación desde Excel). Cada fila pasa por las mismas reglas que el
 * alta manual, pero se guarda UNA vez al final: guardar tras cada persona serían ~0,85 s
 * por cada 1000 usuarios, por persona (medido): minutos con la impresora parada.
 * Quien ya existe se SALTA sin tocarlo: para cambiar a alguien está su ficha.
 *
 * @param {Array<{fila: number, usuario: string, pin: string, nombreCompleto?: string}>} filas
 * @returns {{creados: number, existentes: string[], errores: Array<{fila: number, usuario: string, error: string}>}}
 */
export function importarUsuarios(filas) {
    const out = { creados: 0, existentes: [], errores: [] };
    for (const f of filas || []) {
        const r = crearUsuario(f && f.usuario, f && f.pin, { nombreCompleto: f && f.nombreCompleto });
        if (r.ok) {
            out.creados++;
        } else if (r.existe) {
            out.existentes.push(normalizarUsuario(f.usuario));
        } else {
            out.errores.push({ fila: Number(f && f.fila) || 0, usuario: String((f && f.usuario) || '').slice(0, 20), error: r.error });
        }
    }
    if (out.creados) {
        guardar();
    }
    return out;
}

/** Cambia cédula y nombre completo. Vacíos = se borran. */
export function cambiarDatosUsuario(nombre, datos) {
    const u = buscar(nombre);
    if (!u) {
        return { ok: false, error: 'No existe el usuario ' + normalizarUsuario(nombre) };
    }
    const v = validarDatos(datos);
    if (!v.ok) {
        return v;
    }
    Object.assign(u, v.datos);
    guardar();
    return { ok: true };
}

export function cambiarPinUsuario(nombre, pin) {
    return fijarPinUsuario(nombre, pin).ok;
}

/** Como cambiarPinUsuario, pero dice por qué no: {ok, error?}. */
export function fijarPinUsuario(nombre, pin) {
    const u = buscar(nombre);
    if (!u) {
        return { ok: false, error: 'No existe el usuario ' + normalizarUsuario(nombre) };
    }
    const p = revisarPin(u.nombre, pin);
    if (!p.ok) {
        return p;
    }
    u.huella = huella(u.nombre, pin);
    intentos.delete(u.nombre);
    guardar();
    return { ok: true };
}

/*
 * ENTRADA CON SÓLO PIN (ajuste soloPin). Las huellas llevan el nombre dentro, así que
 * para saber de quién es un PIN se calcula con cada usuario y se compara: con 1000
 * usuarios es instantáneo. No hay que convertir nada al encenderlo ni al apagarlo.
 */

/** Lo que se le pide a un PIN de persona, para enseñarlo en el panel y en la web. */
export function reglaPin() {
    return cargar().ajustes.soloPin ? config.PIN_SOLO + ' dígitos, distinto para cada persona'
        : 'De ' + config.PIN_MIN + ' a ' + config.PIN_MAX + ' dígitos';
}

/** Los usuarios (salvo `excepto`) cuyo PIN es `pin`. */
function duenosDelPin(pin, excepto) {
    return cargar().usuarios.filter((u) => u.nombre !== excepto && u.huella === huella(u.nombre, pin));
}

/** ¿Vale este PIN para esta persona con los ajustes de ahora? {ok, error?} */
function revisarPin(nombre, pin) {
    if (!pinValido(pin)) {
        return { ok: false, error: 'PIN de ' + config.PIN_MIN + ' a ' + config.PIN_MAX + ' dígitos' };
    }
    if (!cargar().ajustes.soloPin) {
        return { ok: true };
    }
    if (String(pin).length !== config.PIN_SOLO) {
        return { ok: false, error: 'El PIN debe tener ' + config.PIN_SOLO + ' dígitos' };
    }
    if (duenosDelPin(pin, normalizarUsuario(nombre)).length) {
        return { ok: false, error: 'Ese PIN ya lo tiene otra persona' };
    }
    return { ok: true };
}

/** La clave de los intentos fallidos con sólo PIN: no hay nombre, cuentan todos juntos. */
const SOLO_PIN = '#solo-pin';

/**
 * ¿De quién es este PIN? Si lo tienen dos personas (PIN puestos antes de encender el
 * ajuste) no entra ninguna: nunca se abre la sesión de otro.
 * @returns {{ok: boolean, error?: string, usuario?: string}}
 */
export function validarPin(pin, ahora) {
    const espera = esperaPorIntentos(SOLO_PIN, ahora);
    if (espera > 0) {
        return { ok: false, error: 'Demasiados intentos. Espere ' + espera + ' min' };
    }
    const duenos = pinValido(pin) ? duenosDelPin(pin, null) : [];
    if (duenos.length === 0) {
        anotarFallo(SOLO_PIN, ahora, config.BLOQUEO_SOLO_PIN_MS);
        return { ok: false, error: 'PIN incorrecto' };
    }
    if (duenos.length > 1) {
        console.log('[store] PIN repetido en ' + duenos.map((u) => u.nombre).join(', '));
        return { ok: false, error: 'PIN repetido: avise al administrador' };
    }
    if (duenos[0].activo === false) {
        return { ok: false, error: 'Usuario desactivado' };
    }
    olvidarFallos(SOLO_PIN);
    return { ok: true, usuario: duenos[0].nombre };
}

export function activarUsuario(nombre, activo) {
    const u = buscar(nombre);
    if (!u) {
        return false;
    }
    u.activo = !!activo;
    guardar();
    return true;
}

/** Borra el usuario. Sus contadores se conservan hasta reiniciarlos. */
export function quitarUsuario(nombre) {
    const n = normalizarUsuario(nombre);
    const d = cargar();
    const antes = d.usuarios.length;
    d.usuarios = d.usuarios.filter((u) => u.nombre !== n);
    // Sus PCs quedan sin asignar: lo que impriman no puede ir a alguien que ya no existe.
    Object.keys(d.pcs).forEach((k) => {
        if (d.pcs[k] === n) delete d.pcs[k];
    });
    guardar();
    return d.usuarios.length < antes;
}

/** Intentos fallidos en memoria: {nombre: {fallos, hasta}}. Reiniciar la app los borra. */
const intentos = new Map();

/** Minutos que le quedan de bloqueo por intentos a ese nombre (0 si puede probar). */
export function esperaPorIntentos(nombre, ahora) {
    const t = typeof ahora === 'number' ? ahora : Date.now();
    const reg = intentos.get(normalizarUsuario(nombre));
    return reg && reg.hasta > t ? Math.ceil((reg.hasta - t) / 60000) : 0;
}

/** Suma un fallo; al llegar al máximo bloquea ese nombre un rato (`ms`, o el de siempre). */
export function anotarFallo(nombre, ahora, ms) {
    const t = typeof ahora === 'number' ? ahora : Date.now();
    const n = normalizarUsuario(nombre);
    const reg = intentos.get(n);
    // Un bloqueo ya vencido no arrastra fallos: se empieza de cero.
    const r = reg && reg.hasta === 0 ? reg : { fallos: 0, hasta: 0 };
    r.fallos += 1;
    if (r.fallos >= config.INTENTOS_MAX) {
        r.hasta = t + (ms || config.BLOQUEO_INTENTOS_MS);
        r.fallos = 0;
    }
    intentos.set(n, r);
}

export function olvidarFallos(nombre) {
    intentos.delete(normalizarUsuario(nombre));
}

/**
 * ¿Usuario y PIN correctos?
 * @returns {{ok: boolean, error?: string, usuario?: string}}
 */
export function validarUsuario(nombre, pin, ahora) {
    const n = normalizarUsuario(nombre);
    const espera = esperaPorIntentos(n, ahora);
    if (espera > 0) {
        return { ok: false, error: 'Demasiados intentos. Espere ' + espera + ' min' };
    }
    const u = buscar(n);
    // El mismo mensaje para usuario inexistente y PIN malo: no se revela quién existe.
    if (!u || u.huella !== huella(n, pin)) {
        anotarFallo(n, ahora);
        return { ok: false, error: 'Usuario o PIN incorrecto' };
    }
    if (u.activo === false) {
        return { ok: false, error: 'Usuario desactivado' };
    }
    olvidarFallos(n);
    return { ok: true, usuario: u.nombre };
}

/* ------------------------------------------------------------------ */
/* Contadores                                                           */
/* ------------------------------------------------------------------ */

/**
 * Los contadores de una persona recién puestos a cero. Los datos viejos no traen los
 * campos de escaneo (se añadieron el 24-09-2026), así que todo lo que sale de aquí se
 * completa con esto: las cuentas nunca deben dar NaN por un respaldo antiguo.
 */
function cero() {
    return { impresiones: 0, paginas: 0, copias: 0, paginasCopia: 0, escaneos: 0, paginasEscaneo: 0 };
}

/**
 * Suma un trabajo del historial a una persona (o a SIN_SESION).
 * @param {string} quien
 * @param {{tipo: string, paginas: number, doc?: string, estado?: string, hora?: string, origen?: string}} t
 */
export function contar(quien, t) {
    const d = cargar();
    const clave = String(quien || SIN_SESION);
    const c = Object.assign(cero(), d.contadores[clave]);
    const paginas = Math.max(0, Number(t.paginas) || 0);
    if (t.tipo === 'COPY') {
        c.copias += 1;
        c.paginasCopia += paginas;
    } else if (t.tipo === 'SCAN') {
        c.escaneos += 1;
        c.paginasEscaneo += paginas;
    } else {
        c.impresiones += 1;
        c.paginas += paginas;
    }
    d.contadores[clave] = c;
    d.registro.unshift({
        hora: t.hora || new Date().toISOString().slice(0, 19).replace('T', ' '),
        quien: clave,
        tipo: t.tipo === 'COPY' || t.tipo === 'SCAN' ? t.tipo : 'PRINT',
        paginas,
        doc: t.doc ? String(t.doc).slice(0, 40) : null,
        estado: t.estado || null,
        origen: t.origen ? String(t.origen).slice(0, 30) : null,
    });
    if (d.registro.length > config.REGISTRO_MAX) {
        d.registro = d.registro.slice(0, config.REGISTRO_MAX);
    }
    guardar();
    return c;
}

/** [{quien, impresiones, paginas, copias, paginasCopia}] ordenado por páginas. */
export function contadores() {
    const c = cargar().contadores;
    return Object.keys(c)
        .map((quien) => Object.assign({ quien }, cero(), c[quien]))
        .sort((a, b) => (b.paginas + b.paginasCopia) - (a.paginas + a.paginasCopia));
}

/**
 * Contadores de TODOS: cada usuario aunque no haya impreso nada (para ver quién no
 * imprime), más quien ya no existe pero tiene páginas contadas y lo impreso sin
 * identificarse. Ordenado por páginas y, a igualdad, por usuario.
 * [{quien, nombreCompleto, existe, activo, impresiones, paginas, copias, paginasCopia}]
 */
export function contadoresDeTodos() {
    const d = cargar();
    const filas = d.usuarios.map((u) => Object.assign({ quien: u.nombre, nombreCompleto: u.nombreCompleto || '',
        existe: true, activo: u.activo !== false }, cero(), d.contadores[u.nombre]));
    Object.keys(d.contadores).forEach((quien) => {
        if (!d.usuarios.some((u) => u.nombre === quien)) {
            filas.push(Object.assign({ quien, nombreCompleto: '', existe: false, activo: false },
                cero(), d.contadores[quien]));
        }
    });
    const total = (r) => r.paginas + r.paginasCopia;
    return filas.sort((a, b) => total(b) - total(a) || (a.quien < b.quien ? -1 : a.quien > b.quien ? 1 : 0));
}

export function contadorDe(quien) {
    return Object.assign(cero(), cargar().contadores[quien]);
}

export function totales() {
    return contadores().reduce((s, r) => {
        s.impresiones += r.impresiones;
        s.paginas += r.paginas;
        s.copias += r.copias;
        s.paginasCopia += r.paginasCopia;
        s.escaneos += r.escaneos;
        s.paginasEscaneo += r.paginasEscaneo;
        return s;
    }, cero());
}

export function registro() {
    return cargar().registro.slice();
}

export function reiniciarContadores() {
    const d = cargar();
    d.contadores = {};
    d.registro = [];
    guardar();
}

/* ------------------------------------------------------------------ */
/* Trabajos ya contados                                                 */
/* ------------------------------------------------------------------ */

export function historialIniciado() {
    return cargar().historialIniciado;
}

/** Número de trabajo de una clave "id|hora", o NaN si no es numérico. */
function idDe(clave) {
    return parseInt(String(clave).split('|')[0], 10);
}

export function yaVisto(clave) {
    const d = cargar();
    const id = idDe(clave);
    /*
     * El NÚMERO manda sobre la clave completa.
     *
     * MEDIDO el 25-09-2026: el trabajo #290 se contó DOS VECES con nueve minutos de
     * diferencia, sin reiniciar la app y sin restaurar nada. La clave era `id|hora`, o
     * sea que basta con que el equipo reescriba la hora de una entrada (o cree un
     * segundo registro con el mismo número) para que parezca otro trabajo. Los números
     * sólo crecen, así que lo ya contado se decide por número y punto.
     */
    if (!Number.isNaN(id) && (id <= d.pisoVisto || id <= d.maxContado)) {
        return true;
    }
    return d.vistos.indexOf(String(clave)) >= 0;
}

/** El número de trabajo más alto que ya se contó. Sólo sube. */
export function maxContado() {
    return cargar().maxContado;
}

/**
 * Anota que este trabajo ya se contó. Se llama con el trabajo entregado, no con lo
 * leído: lo que no se cuenta (un escaneo antiguo, un tipo que no nos interesa) no
 * tiene por qué subir el techo.
 */
export function anotarContado(id) {
    const n = parseInt(String(id), 10);
    if (Number.isNaN(n)) {
        return;
    }
    const d = cargar();
    if (n > d.maxContado) {
        d.maxContado = n;
        guardar();
    }
}

/**
 * Marca claves como contadas; `iniciar` marca además el arranque del historial.
 *
 * FALLO QUE CONTABA LOS TRABAJOS VARIAS VECES (visto en el equipo el 22-09-2026): la
 * lista tenía un máximo de 200 claves y, al pasarse, olvidaba las más viejas. Pero el
 * historial del equipo ya traía MÁS de 200 trabajos: los olvidados parecían nuevos en la
 * siguiente lectura, se volvían a apuntar y echaban a otros, y en ese vaivén acababan
 * saliendo también trabajos recientes, que se contaban otra vez y se cargaban a quien
 * tuviera la sesión abierta (una impresión de 2 páginas salió 4 veces, a dos personas).
 *
 * Ahora, en vez de olvidar, se sube un SUELO: todo trabajo con número <= pisoVisto se da
 * por contado. Los trabajos viejos ya no pueden volver a parecer nuevos, tenga el
 * historial el tamaño que tenga. Los números de trabajo del equipo sólo crecen.
 */
export function marcarVistos(claves, iniciar) {
    const d = cargar();
    for (const c of claves) {
        if (!yaVisto(c)) {
            d.vistos.push(String(c));
        }
    }
    if (d.vistos.length > config.VISTOS_MAX) {
        // Se quedan los de número más alto; el más alto de los que salen pasa a ser el suelo.
        const ordenados = d.vistos.slice().sort((x, y) => (idDe(x) || 0) - (idDe(y) || 0));
        const fuera = ordenados.slice(0, ordenados.length - config.VISTOS_MAX);
        const suelo = fuera.reduce((m, c) => Math.max(m, idDe(c) || 0), 0);
        d.pisoVisto = Math.max(d.pisoVisto, suelo);
        d.vistos = ordenados.slice(ordenados.length - config.VISTOS_MAX).filter((c) => !(idDe(c) <= d.pisoVisto));
    }
    if (iniciar) {
        d.historialIniciado = true;
    }
    guardar();
}
