/**
 * Modo RETENCIÓN: impresión segura del driver, listada y liberada desde la app.
 *
 * El PC manda el documento como "Impresión segura" con nombre y contraseña; el equipo
 * lo guarda (se ve en IM SGR del menú del equipo, medido el 15-09-2026). Cada persona
 * pone en el driver su usuario de la app como Nombre y su PIN como Contraseña; en la
 * impresora entra con usuario y PIN (validados por la app) y aquí se buscan sus
 * documentos y se imprimen: una sola identificación, y el historial queda a su nombre.
 *
 * Por qué no basta con `new EncryptJobPrint()` (fuente del firmware leída con
 * Diagnóstico > Explorar SDK, 16-09-2026):
 *
 *   class EncryptJobPrint extends PesfPrintJob {
 *     constructor(jobId) { super(); super.EncryptJobPrint(jobId); ... }
 *     setJobId() { throw TypeError('not a function') }   // "para evitar llamadas externas"
 *
 * El constructor lanza justo "not a function", el mensaje de esa trampa: todo indica
 * que la parte nativa llama a `setJobId` y cae en la sobrescritura. Las funciones que
 * importan son nativas de `PesfPrintJob` (getUserNameList, getEncryptJobList,
 * EncryPrint_start) y devuelven TEXTO separado por comas, no objetos JobInfo como dice
 * la documentación. Se prueban, en orden, formas de construir sin la trampa y se
 * recuerda la primera que funciona; cada intento queda en el log con [retencion].
 */

import * as store from './store.js';

/** Tras liberar, el guardián deja pasar impresiones durante este tiempo (el trabajo liberado). */
const VENTANA_MS = 25000;

let creado = null;   // {obj, variante}
let errores = [];
/** Última consulta: EncryPrint_start necesita dueño, posición y nombre del documento. */
let consulta = null; // {docs: [{dueno, indice, item, usuario}]} — la última lista enseñada

function printNs() {
    return (globalThis.pedk && pedk.jobs && pedk.jobs.print) || null;
}

function claseOficial() {
    const ns = printNs();
    return ns && typeof ns.EncryptJobPrint === 'function' ? ns.EncryptJobPrint : null;
}

function claseBase() {
    if (typeof globalThis.PesfPrintJob === 'function') {
        return globalThis.PesfPrintJob;
    }
    const oficial = claseOficial();
    const base = oficial ? Object.getPrototypeOf(oficial) : null;
    return typeof base === 'function' && base !== Function.prototype ? base : null;
}

function mensaje(e) {
    return String((e && e.message) || e).slice(0, 60);
}

/** Formas de obtener un objeto con las funciones nativas de impresión segura. */
const VARIANTES = [
    ['oficial', () => {
        const Clase = claseOficial();
        return Clase ? new Clase() : null;
    }],
    ['oficial sin trampa', () => {
        const Clase = claseOficial();
        const base = claseBase();
        if (!Clase || !base || typeof base.prototype.setJobId !== 'function') {
            return null;
        }
        const trampa = Clase.prototype.setJobId;
        Clase.prototype.setJobId = base.prototype.setJobId;
        try {
            return new Clase();
        } finally {
            Clase.prototype.setJobId = trampa;
        }
    }],
    ['propia', () => {
        const Base = claseBase();
        if (!Base) {
            return null;
        }
        class Retenidos extends Base {
            constructor() {
                super();
                super.EncryptJobPrint();
            }
        }
        return new Retenidos();
    }],
    ['base', () => {
        const Base = claseBase();
        if (!Base) {
            return null;
        }
        const obj = new Base();
        try {
            obj.EncryptJobPrint();
        } catch (e) {
            console.log('[retencion] base.EncryptJobPrint() lanzó: ' + mensaje(e) + ' (se sigue igual)');
        }
        return obj;
    }],
];

function crear() {
    if (creado) {
        return creado;
    }
    errores = [];
    for (const [variante, fabricar] of VARIANTES) {
        try {
            const obj = fabricar();
            if (!obj) {
                errores.push(variante + ': no existe');
                continue;
            }
            if (typeof obj.EncryPrint_start !== 'function') {
                errores.push(variante + ': sin EncryPrint_start');
                continue;
            }
            creado = { obj, variante };
            console.log('[retencion] impresión segura disponible con la variante "' + variante + '"'
                + (errores.length ? ' (antes: ' + errores.join(' | ') + ')' : ''));
            return creado;
        } catch (e) {
            errores.push(variante + ': ' + mensaje(e));
            console.log('[retencion] variante "' + variante + '" lanzó: ' + mensaje(e));
        }
    }
    return null;
}

/** @returns {{ok: boolean, detalle: string}} */
export function disponible() {
    const c = crear();
    return c
        ? { ok: true, detalle: 'variante ' + c.variante }
        : { ok: false, detalle: errores.join(' | ') || 'el firmware no expone EncryptJobPrint' };
}

/** Enciende la función en el equipo; sin ella no retiene nada. */
export function encenderFuncion() {
    const s = globalThis.pedk && pedk.device && pedk.device.setting;
    if (!s || typeof s.setFunctionSwitch !== 'function') {
        return false;
    }
    try {
        const tipos = s.FUNCTION_TYPE || {};
        const sw = s.FUNCTION_SWITCH || {};
        s.setFunctionSwitch(tipos.FUNC_T_SECURE_PRINT || 'FUNC_T_SECURE_PRINT', sw.FUNC_SW_ON || 'FUNC_SW_ON');
        return true;
    } catch (e) {
        return false;
    }
}

/**
 * Convierte lo que da el firmware en una lista. Llega como texto con comas, a veces
 * con corchetes y comillas (`["a","b"]`), que el propio firmware quita a mano.
 */
export function parsearLista(valor) {
    if (valor === null || valor === undefined) {
        return [];
    }
    if (Array.isArray(valor)) {
        return valor.map((x) => String(x).trim()).filter((x) => x.length > 0);
    }
    const s = String(valor).trim();
    if (s.length === 0) {
        return [];
    }
    return s.split(',')
        .map((x) => x.trim().replace(/^[\["\s]+|[\]"\s]+$/g, ''))
        .filter((x) => x.length > 0);
}

function llamar(nombre, ...args) {
    const c = crear();
    if (!c) {
        return null;
    }
    try {
        const v = c.obj[nombre](...args);
        console.log('[retencion] ' + nombre + ' -> ' + JSON.stringify(v));
        return v;
    } catch (e) {
        console.log('[retencion] ' + nombre + ' lanzó: ' + mensaje(e));
        return null;
    }
}

/** Nombres de los cajones con documentos retenidos, tal como los da el equipo. */
export function nombresConTrabajos() {
    return parsearLista(llamar('getUserNameList'));
}

/*
 * IMPRIMIR SIN LISTA (medido el 01-12-2026 en la impresora de pruebas).
 *
 * El equipo guarda cada documento seguro en un "cajón" con el nombre de la CUENTA DE
 * WINDOWS que lo mandó. `getEncryptJobList(cajón, PIN)` NO VUELVE NUNCA si en el cajón hay
 * un documento con otro PIN (cinco cuelgues del 30-11 al 01-12): el equipo mata la app.
 * Por eso la app YA NO LA LLAMA. `EncryPrint_start(posición, param, cuota, cajón, nombre)`
 * no lleva PIN, e imprimió bien en un cajón mezclado sin haber listado antes (tres pruebas):
 * la posición es el orden de llegada y, al imprimir uno, los de detrás suben un puesto.
 *
 * Así que la app lleva ella la lista de cada cajón:
 *   - Al llegar un documento seguro, el aviso trae el Nombre del driver (= usuario de la
 *     app). Al terminar de guardarse se mira qué cajón es el suyo (el nuevo; si no, el
 *     único, o el de la última vez) y se apunta AL FINAL de su lista.
 *   - La persona entra con usuario y PIN (los valida la app) y ve los que llevan su nombre.
 *   - Al imprimir, la app pide esa posición. Cuando el trabajo aparece, se comprueba que
 *     es de quien debía y se quita de la lista; si sale otro nombre, la lista de ese
 *     cajón ya no es fiable y se cierra.
 *   - `cola`: puede haber documentos que la app no vio llegar AL FINAL del cajón (de antes
 *     de arrancar, o de una llegada dudosa). Los de la lista siguen en su sitio y se pueden
 *     imprimir; lo que llegue después ya no se sabe dónde está y no se apunta.
 * La contraseña del driver deja de comprobarse: lo que manda es el Nombre.
 */
const llegadas = new Map(); // id del trabajo -> {usuario, nombre, antes: [cajones]}
let aviso = null;           // por qué la última consulta no pudo enseñar algo (o null)
let pendiente = null;       // lo último que se mandó imprimir: {cajon, indice, item, usuario}

function est() {
    return store.estadoRetencion();
}

function lista(c) {
    const e = est();
    if (!e.listas[c]) {
        e.listas[c] = { docs: [], cola: false };
    }
    return e.listas[c];
}

/** Lee los cajones que hay y pone al día las listas. */
function cajones() {
    const nombres = nombresConTrabajos();
    const e = est();
    let cambio = false;
    Object.keys(e.listas).forEach((c) => {
        if (nombres.indexOf(c) < 0) {
            delete e.listas[c];   // se vació: lo que la app creía que había ya salió
            cambio = true;
        }
    });
    nombres.forEach((c) => {
        const l = e.listas[c];
        if (!l) {
            // No se vio llenarse (de antes de arrancar, o llegando ahora mismo: en ese caso
            // terminaSeguro lo corrige en cuanto se guarde).
            e.listas[c] = { docs: [], cola: true };
            cambio = true;
        } else if (l.docs.length === 0 && !l.cola && llegadas.size === 0) {
            l.cola = true;        // la app no tiene nada apuntado y el cajón sigue ahí
            cambio = true;
        }
    });
    if (cambio) {
        store.guardarRetencion();
    }
    return nombres;
}

/** Al arrancar: si una versión anterior murió preguntando a un cajón, ese cajón se cierra. */
export function alArrancar() {
    const e = est();
    if (!e.consultando) {
        return null;
    }
    const c = e.consultando;
    e.listas[c] = { docs: [], cola: true };
    e.consultando = null;
    store.guardarRetencion();
    console.log('[retencion] la app se reinició preguntando al cajón "' + c + '": no se abre mientras tenga documentos');
    return c;
}

/** El nombre con que el equipo guarda un documento: ric, ric_1, ric_2… (medido el 16-09-2026). */
function nombreEnCajon(l, base) {
    const usados = l.docs.map((d) => d.item.toLowerCase());
    if (usados.indexOf(base.toLowerCase()) < 0) {
        return base;
    }
    let k = 1;
    while (usados.indexOf((base + '_' + k).toLowerCase()) >= 0) {
        k++;
    }
    return base + '_' + k;
}

function apuntar(c, usuario, nombre) {
    const l = lista(c);
    const item = nombreEnCajon(l, nombre || usuario);
    l.docs.push({ usuario, item });
    if (l.docs.length > 200) {
        l.docs = [];
        l.cola = true;
    }
    return item;
}

/** Un documento seguro empieza a llegar (aviso con el nombre entre comillas). */
export function empiezaSeguro(id, doc) {
    if (llegadas.has(id)) {
        return;
    }
    const nombre = String(doc || '').replace(/^"+|"+$/g, '').trim();
    llegadas.set(id, { usuario: store.normalizarUsuario(nombre), nombre, antes: nombresConTrabajos() });
    if (llegadas.size > 20) {
        llegadas.delete(llegadas.keys().next().value);
    }
}

/** El documento ya se guardó: se apunta al final de la lista de su cajón. Devuelve los cajones candidatos. */
export function terminaSeguro(id) {
    const l = llegadas.get(id);
    llegadas.delete(id);
    if (!l) {
        return [];
    }
    const e = est();
    const ahora = cajones();
    const nuevos = ahora.filter((c) => l.antes.indexOf(c) < 0);
    const habitual = e.habitual[l.usuario];
    let donde;
    if (nuevos.length === 1) {
        donde = nuevos;
    } else if (nuevos.length > 1) {
        donde = nuevos.indexOf(habitual) >= 0 ? [habitual] : nuevos;
    } else if (ahora.length === 1) {
        donde = ahora;
    } else {
        donde = ahora.indexOf(habitual) >= 0 ? [habitual] : ahora;
    }
    nuevos.forEach((c) => {
        e.listas[c] = { docs: [], cola: false };   // recién creado: sólo tiene lo que acaba de llegar
    });
    let texto;
    if (donde.length === 1) {
        const c = donde[0];
        if (lista(c).cola && nuevos.indexOf(c) < 0) {
            texto = 'cajón "' + c + '", detrás de documentos que no vio llegar: no se puede abrir';
        } else {
            texto = 'cajón "' + c + '" como ' + apuntar(c, l.usuario, l.nombre) + ' (posición ' + (lista(c).docs.length - 1) + ')';
        }
        e.habitual[l.usuario] = c;
    } else {
        // No se sabe en cuál quedó: lo de antes sigue en su sitio, lo que venga detrás no.
        donde.forEach((c) => { lista(c).cola = true; });
        texto = 'dudoso entre ' + donde.join(',') + ': no se apunta';
    }
    store.guardarRetencion();
    console.log('[retencion] llegó un documento de "' + l.usuario + '" -> ' + texto);
    return donde;
}

/** Por qué la última consulta no pudo enseñar algo, para decírselo a la persona (o null). */
export function avisoConsulta() {
    return aviso;
}

/**
 * ¿El documento `item` es de `usuario`? El equipo numera los repetidos ("t", "t_1", "t_2"…).
 */
export function esDe(item, usuario) {
    const i = String(item).toLowerCase();
    const u = String(usuario).toLowerCase();
    return i === u || (i.indexOf(u + '_') === 0 && /^\d+$/.test(i.substring(u.length + 1)));
}

/**
 * Documentos retenidos de un usuario ya validado en la app, según las listas de la app.
 * No se le pregunta nada al equipo con PIN (ver arriba). `pin` ya no hace falta.
 * @returns {Array<{id: number, doc: string, dueno: string, paginas: number}>}
 */
export function trabajosDe(usuario) {
    consulta = null;
    aviso = null;
    const u = store.normalizarUsuario(usuario);
    const docs = [];
    let cerrado = false;
    const e = est();
    for (const c of cajones()) {
        const l = e.listas[c];
        l.docs.forEach((d, indice) => {
            if (d.usuario === u) {
                docs.push({ dueno: c, indice, item: d.item, usuario: u });
            }
        });
        if (l.cola) {
            cerrado = true;
        }
    }
    if (docs.length === 0 && cerrado) {
        aviso = 'cerrado';
        console.log('[retencion] ' + u + ': hay documentos que la app no vio llegar ('
            + Object.keys(e.listas).filter((c) => e.listas[c].cola).join(',') + ')');
    }
    consulta = { docs };
    return docs.map((d, id) => ({ id, doc: d.item, dueno: d.dueno, paginas: 0 }));
}

/**
 * La función nativa no devuelve un resultado fiable: medido el 16-09-2026 devolvió
 * -2.2093146182312478e-95 y el documento salió. Sólo cuenta como fallo un error
 * explícito; si de verdad imprimió se comprueba cuando aparece el trabajo.
 */
function fallo(r) {
    return (typeof r === 'number' && Number.isInteger(r) && r < 0)
        || (typeof r === 'string' && /FAIL|ERR|PARAM|DEFICIENCY|OTHER/i.test(r));
}

let ventanaHasta = 0;        // hasta cuándo el guardián debe dejar pasar el trabajo liberado

/** ¿Se acaba de liberar un documento y el guardián debe dejarlo imprimir? */
export function ventanaAbierta(ahora) {
    return (typeof ahora === 'number' ? ahora : Date.now()) < ventanaHasta;
}

/** Manda imprimir la posición `indice` del cajón `c` (el documento `item`, de `usuario`). */
function imprimir(c, indice, item, usuario) {
    const obj = crear();
    if (!obj) {
        return { ok: false, detalle: 'sin impresión segura' };
    }
    if (typeof obj.obj.EncryPrint_start !== 'function') {
        return { ok: false, detalle: 'falta EncryPrint_start' };
    }
    const ns = printNs();
    const param = ns && typeof ns.PrintParameterSet === 'function' ? new ns.PrintParameterSet() : {};
    // Antes de llamar: el trabajo puede avisar mientras la función todavía no ha vuelto.
    pendiente = { cajon: c, indice, item, usuario };
    ventanaHasta = Date.now() + VENTANA_MS;
    try {
        const r = obj.obj.EncryPrint_start(indice, param, {}, c, item);
        console.log('[retencion] imprimir "' + item + '" de ' + c + ' #' + indice + ' (' + obj.variante + ') -> ' + JSON.stringify(r));
        if (fallo(r)) {
            pendiente = null;
            ventanaHasta = 0;
            return { ok: false, detalle: String(r) };
        }
        return { ok: true, detalle: String(r) };
    } catch (e) {
        pendiente = null;
        ventanaHasta = 0;
        console.log('[retencion] imprimir lanzó: ' + mensaje(e));
        return { ok: false, detalle: mensaje(e) };
    }
}

/**
 * Imprime un documento de la última consulta. Tras imprimir, los de detrás suben un
 * puesto: hay que volver a consultar antes de liberar otro.
 */
export function liberar(id) {
    const d = consulta && consulta.docs[id];
    if (!d) {
        return { ok: false, detalle: 'consulte la lista otra vez' };
    }
    consulta = null;
    const l = est().listas[d.dueno];
    const actual = l && l.docs[d.indice];
    if (!actual || actual.item !== d.item) {
        return { ok: false, detalle: 'la lista cambió: vuelva a mirarla' };
    }
    return imprimir(d.dueno, d.indice, d.item, d.usuario);
}

/**
 * Aparece un trabajo de impresión normal (sin comillas) mientras hay algo pendiente: es
 * lo que se acaba de liberar. Medido: sale con el Nombre sin numerar ("kubo" para kubo_1).
 * Si es de quien debía, se quita de la lista; si no, la lista de ese cajón no es fiable.
 */
export function trabajoImpreso(doc) {
    const p = pendiente;
    if (!p) {
        return null;
    }
    pendiente = null;
    const nombre = store.normalizarUsuario(String(doc || '').replace(/^"+|"+$/g, ''));
    const l = est().listas[p.cajon];
    const bien = nombre === p.usuario || nombre === p.item.toLowerCase() || esDe(nombre, p.usuario);
    if (bien && l && l.docs[p.indice] && l.docs[p.indice].item === p.item) {
        l.docs.splice(p.indice, 1);
        console.log('[retencion] salió "' + p.item + '" de ' + p.cajon + ': quedan ' + l.docs.length + ' apuntados');
    } else if (l) {
        est().listas[p.cajon] = { docs: [], cola: true };
        console.log('[retencion] se pidió "' + p.item + '" de ' + p.cajon + ' y salió "' + nombre
            + '": la lista de ese cajón no es fiable, se cierra');
    }
    store.guardarRetencion();
    return bien;
}

/** ¿El último documento mandado a imprimir todavía no ha aparecido? (true = no se confirmó). */
export function sigueRetenido() {
    return pendiente !== null;
}

/*
 * PÁGINA DE PRUEBA de la web (Ajustes > Respaldo > Prueba: imprimir sin lista).
 */

/** Las listas de la app, cajón por cajón. */
export function ordenVisto() {
    const e = est();
    return cajones().map((c) => ({ cajon: c, nombres: e.listas[c].docs.map((d) => d.item), cola: e.listas[c].cola }));
}

/** Imprime a mano una posición de un cajón (y la lista se pone al día igual que desde el panel). */
export function imprimirSinLista(cajon, indice, nombre) {
    const usuario = store.normalizarUsuario(String(nombre).replace(/_\d+$/, ''));
    return imprimir(cajon, indice, nombre, usuario);
}

/** Sólo para las pruebas: apunta documentos en un cajón como si se hubieran visto llegar. */
export function _apuntar(cajon, usuario, n) {
    const u = store.normalizarUsuario(usuario);
    for (let i = 0; i < (n || 1); i++) {
        apuntar(cajon, u, usuario);
    }
    store.guardarRetencion();
}

/** Solo para las pruebas. */
export function _reiniciar() {
    creado = null;
    errores = [];
    consulta = null;
    pendiente = null;
    ventanaHasta = 0;
    llegadas.clear();
    aviso = null;
}
