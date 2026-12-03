/**
 * Vigía de trabajos (`pedk.jobctl`): qué trabajos llegan al equipo y si se pueden
 * cancelar. Es una herramienta de medición, no de producción.
 *
 * Por qué existe: medido el 15-09-2026 en la BM5220ADW, la impresión segura del
 * driver funciona sola (el documento espera en IM SGR del menú del equipo), pero
 * apagar FUNC_T_NET_PRINT rechaza TAMBIÉN los trabajos seguros. Para obligar a usar
 * la impresión segura queda una vía: dejar la red abierta y cancelar al vuelo lo
 * que llegue sin contraseña. Antes hay que saber, en el equipo real:
 *
 *  - qué tipo (`getJobType`) trae un trabajo normal del PC y uno seguro; el SDK sólo
 *    documenta PRINT_ENCRYPT, PRINT_URL, PRINT_USBMEMORY y PRINT_LOCAL;
 *  - si `cancelJob` para un trabajo antes de que salga papel.
 *
 * Nada de sondear `getJobList` en bucle: en el agente de CloudPrint degradó el táctil.
 * Se escucha con `addJobListener` y la lista sólo se lee al pulsar un botón.
 */
import { guard } from './guard.js';
import { COLOR, ambito, boton, etiqueta, pantalla, recortar } from './ui.js';
import { mostrar, repintar, pantallaActiva } from './router.js';

const MAX_EVENTOS = 30;
const LINEAS = 7;
const ARMADO_MS = 3 * 60 * 1000;

let escuchando = false;
let clavesAnotadas = false;
/** Decisor del guardián: fn(evento) -> 'cancelar' | 'permitir' | 'ignorar'. Lo pone app.js. */
let guardianFn = null;
const canceladosGuardian = new Set();
/**
 * Trabajos que el guardián ya dejó pasar (por id). Un trabajo permitido NO se cancela después.
 * 04-12-2026: la app liberaba un documento largo, la ventana de 25 s se cerraba mientras
 * aún imprimía y, con el siguiente aviso de avance (página 4 de 12), el guardián lo volvía a
 * juzgar y lo CANCELABA. Igual con los que esperaban a que terminara otro: se perdían.
 */
const permitidosGuardian = new Set();
const PERMITIDOS_MAX = 200;
/** [{hora, origen, id, wo, tipo, estado, usuario, doc}] — lo más nuevo primero */
let eventos = [];
/** id -> 'tipo|estado' ya anotado, para no repetir el mismo evento. */
const ultimos = new Map();
/** {hasta, antes: Set de ids ya vistos} mientras la cancelación de prueba está armada. */
let armado = null;
let resultadoCancelacion = null;

/**
 * COPIAS A DOBLE CARA (medido el 30-11-2026, Pedk1.log): el historial del equipo apunta
 * una copia "2 a 2 caras" con `pages` = 0, aunque salió el papel (`[cuenta] #1 COPY 0
 * pág. (COMPLETED)`). Los avisos del trabajo sí traen lo copiado: `c_pages` sube a 2
 * mientras corre y se pone a 0 al terminar, junto con `c_copies` y `c_duplexs`
 * ("DOUBLE_TO_DOUBLE"). Aquí se guarda lo máximo visto de cada copia y, al terminar,
 * queda en una cola para que el conteo lo use cuando el historial dé 0.
 */
const copiasEnCurso = new Map();
let copiasTerminadas = [];
const COPIA_VIGENTE_MS = 5 * 60 * 1000;
const MAX_COPIAS_GUARDADAS = 10;

let alVolver = null;
let mensaje = '';
let colorMensaje = COLOR.suave;

function jobctl() {
    return (globalThis.pedk && pedk.jobctl) || null;
}

function hora() {
    const d = new Date();
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

/** Lee un dato de un JobInfo por su método o, si llega un objeto crudo, por su campo. */
function leer(info, metodo, campo) {
    try {
        if (info && typeof info[metodo] === 'function') {
            const v = info[metodo]();
            return v === undefined || v === null ? '' : String(v);
        }
        const v = info ? info[campo] : undefined;
        return v === undefined || v === null ? '' : String(v);
    } catch (e) {
        return '¡' + String((e && e.message) || e).slice(0, 20);
    }
}

export function disponible() {
    const j = jobctl();
    return {
        escucha: !!(j && typeof j.addJobListener === 'function'),
        lista: !!(j && typeof j.getJobList === 'function'),
        cancela: !!(j && (typeof j.cancelJob === 'function' || typeof j.cancelJobByWoNum === 'function')),
    };
}

function seguirCopia(info, e) {
    if (String(e.tipo).toUpperCase().indexOf('COPY') < 0) {
        return;
    }
    const existia = copiasEnCurso.has(e.id);
    const s = copiasEnCurso.get(e.id) || { paginas: 0, copias: 1, caras: '' };
    const n = parseInt(leer(info, 'getCopyPageNum', 'c_pages'), 10);
    const copias = parseInt(leer(info, 'getCopyCopies', 'c_copies'), 10);
    const caras = leer(info, 'getCopyDuplex', 'c_duplexs');
    if (n > s.paginas && n < 10000) {
        s.paginas = n;
    }
    if (copias > 0 && copias < 1000) {
        s.copias = copias;
    }
    if (/_TO_/.test(caras)) {
        s.caras = caras;
    }
    const estado = String(e.estado);
    if (estado.indexOf('Finish') >= 0) {
        copiasEnCurso.delete(e.id);
        if (existia) {
            copiasTerminadas.push({ paginas: s.paginas, copias: s.copias, caras: s.caras, t: Date.now() });
            if (copiasTerminadas.length > MAX_COPIAS_GUARDADAS) {
                copiasTerminadas.shift();
            }
            console.log('[vigia] copia #' + e.id + ' terminada: ' + s.paginas + ' cara(s), '
                + s.copias + ' copia(s), ' + (s.caras || 'caras ?'));
        }
        return;
    }
    if (estado.indexOf('Cancel') >= 0 || estado.indexOf('Abort') >= 0) {
        copiasEnCurso.delete(e.id);
        return;
    }
    copiasEnCurso.set(e.id, s);
    if (copiasEnCurso.size > MAX_COPIAS_GUARDADAS) {
        copiasEnCurso.delete(copiasEnCurso.keys().next().value);
    }
}

/**
 * La copia terminada más antigua que aún no se ha casado con el historial (o null).
 * Se llama con CADA copia completada del historial, tenga páginas o no, para que la
 * cola vaya al paso del historial.
 */
export function tomarCopiaTerminada(ahora) {
    const t = ahora === undefined ? Date.now() : ahora;
    copiasTerminadas = copiasTerminadas.filter((c) => t - c.t <= COPIA_VIGENTE_MS);
    return copiasTerminadas.shift() || null;
}

/**
 * Hojas de papel de una copia, desde las caras copiadas. Si la salida es a doble cara
 * cada hoja lleva dos caras (redondeando hacia arriba por cada juego).
 */
export function hojasDeCopia(c) {
    if (!c || !(c.paginas > 0)) {
        return 0;
    }
    if (!/TO_DOUBLE$/.test(c.caras || '')) {
        return c.paginas;
    }
    const copias = c.copias > 0 ? c.copias : 1;
    if (c.paginas % copias === 0) {
        return copias * Math.ceil(c.paginas / copias / 2);
    }
    return Math.ceil(c.paginas / 2);
}

/** Registra el listener. Se llama una vez al arrancar la app. */
export function iniciar() {
    const j = jobctl();
    if (escuchando || !j || typeof j.addJobListener !== 'function') {
        return escuchando;
    }
    try {
        const Clase = j.JobListener;
        const oyente = typeof Clase === 'function' ? new Clase() : {};
        oyente.notify = guard('vigiaNotify', (info) => anotar('aviso', info));
        escuchando = j.addJobListener(oyente) !== false;
    } catch (e) {
        console.log('[vigia] addJobListener lanzó: ' + (e && e.message));
        escuchando = false;
    }
    console.log('[vigia] escuchando trabajos: ' + (escuchando ? 'sí' : 'no'));
    const tipos = globalThis.PRINTER_JOB_TYPE;
    console.log('[vigia] PRINTER_JOB_TYPE: ' + (tipos ? Object.keys(tipos).join(',') : 'no existe'));
    return escuchando;
}

/** Anota un trabajo (de un aviso o de la lista) y, si toca, prueba a cancelarlo. */
export function anotar(origen, info) {
    if (!clavesAnotadas && info && typeof info === 'object') {
        clavesAnotadas = true;
        const claves = Object.keys(info).concat(Object.getOwnPropertyNames(Object.getPrototypeOf(info) || {}));
        console.log('[vigia] forma del trabajo: ' + claves.join(','));
    }
    const e = {
        hora: hora(),
        origen,
        id: leer(info, 'getJobId', 'id'),
        wo: leer(info, 'getWoNum', 'woNum'),
        tipo: leer(info, 'getJobType', 'jobType'),
        estado: leer(info, 'getJobState', 'state'),
        usuario: leer(info, 'getUserName', 'username'),
        doc: leer(info, 'getDocumentName', 'documentName'),
        paginas: leer(info, 'getPrintPageNum', 'currentPages') + '/' + leer(info, 'getPrintPageTotalNum', 'totalPages'),
    };
    const clave = e.tipo + '|' + e.estado;
    const nuevo = !ultimos.has(e.id);
    if (ultimos.get(e.id) !== clave) {
        ultimos.set(e.id, clave);
        eventos.unshift(e);
        if (eventos.length > MAX_EVENTOS) {
            eventos = eventos.slice(0, MAX_EVENTOS);
        }
        console.log('[vigia] ' + origen + ' #' + e.id + ' wo=' + e.wo + ' tipo=' + e.tipo + ' estado=' + e.estado
            + ' usuario=' + e.usuario + ' doc=' + e.doc + ' pag=' + e.paginas);
    }
    seguirCopia(info, e);
    aplicarGuardian(e);
    if (armado && nuevo && candidatoACancelar(e)) {
        cancelarPrueba(e);
    }
    // Antes se leía la lista (getJobList) una vez por trabajo nuevo, sólo para ver si
    // daba el tipo fino. QUITADO el 03-12-2026: en TODOS los cuelgues de ráfaga (20
    // documentos de golpe, seguros o normales) la impresora murió con una lectura de la
    // lista en el mismo segundo en que llegaba otro trabajo, y no se usaba para nada.
    // Queda el botón "Leer lista" de la pantalla Trabajos, a mano.
    if (pantallaActiva() === 'vigia') {
        repintar();
    }
    return e;
}

/**
 * El guardián: sólo se imprime con usuario y contraseña. Cada trabajo que llega se
 * consulta con app.js; si dice 'cancelar', se para antes de que salga papel (medido:
 * cancelJob en estado Running no saca hoja). Se cancela una sola vez por trabajo.
 */
export function guardian(fn) {
    guardianFn = fn;
}

function claveTrabajo(e) {
    return e.id + '|' + e.wo;
}

function aplicarGuardian(e) {
    if (typeof guardianFn !== 'function') {
        return;
    }
    const clave = claveTrabajo(e);
    if (canceladosGuardian.has(clave)) {
        return;
    }
    let decision = 'ignorar';
    try {
        decision = guardianFn(e);
    } catch (err) {
        console.log('[guardian] error al decidir: ' + (err && err.message));
    }
    const id = String(e.id);
    if (decision === 'permitir' && !permitidosGuardian.has(id)) {
        permitidosGuardian.add(id);
        if (permitidosGuardian.size > PERMITIDOS_MAX) {
            permitidosGuardian.delete(permitidosGuardian.values().next().value);
        }
    }
    if (decision === 'cancelar' && permitidosGuardian.has(id)) {
        return;   // ya se dejó pasar: se deja terminar aunque la ventana se haya cerrado
    }
    if (decision === 'cancelar') {
        canceladosGuardian.add(clave);
        const r = cancelarTrabajo(e);
        console.log('[guardian] CANCELADO #' + e.id + ' wo=' + e.wo + ' doc=' + e.doc + ' -> ' + r);
    }
}

/** Cancela un trabajo por id y, si no, por número de orden. */
function cancelarTrabajo(e) {
    const j = jobctl();
    const intentos = [];
    let ok = false;
    const probar = (nombre, arg) => {
        if (ok || !j || typeof j[nombre] !== 'function' || arg === '' || arg === undefined) {
            return;
        }
        try {
            const r = j[nombre](isNaN(Number(arg)) ? arg : Number(arg));
            intentos.push(nombre + '=' + r);
            ok = r === true || /SUCCESS|^0$/i.test(String(r));
        } catch (err) {
            intentos.push(nombre + ' lanzó');
        }
    };
    probar('cancelJob', e.id);
    probar('cancelJobByWoNum', e.wo);
    return intentos.join(' · ') || 'sin función';
}

function candidatoACancelar(e) {
    if (Date.now() > armado.hasta) {
        armado = null;
        resultadoCancelacion = 'caducó sin llegar ningún trabajo';
        return false;
    }
    return !armado.antes.has(e.id) && !/SCAN|COPY|FAX/i.test(e.tipo);
}

function cancelarPrueba(e) {
    armado = null;
    const j = jobctl();
    const intentos = [];
    let ok = false;
    const probar = (nombre, arg) => {
        if (ok || !j || typeof j[nombre] !== 'function' || arg === '') {
            return;
        }
        try {
            const r = j[nombre](isNaN(Number(arg)) ? arg : Number(arg));
            intentos.push(nombre + '=' + r);
            ok = r === true || /SUCCESS|^0$/i.test(String(r));
        } catch (err) {
            intentos.push(nombre + ' lanzó ' + String((err && err.message) || err).slice(0, 30));
        }
    };
    probar('cancelJob', e.id);
    probar('cancelJobByWoNum', e.wo);
    resultadoCancelacion = '#' + e.id + ' ' + e.tipo + ': ' + (intentos.join(' · ') || 'sin función para cancelar');
    console.log('[vigia] cancelación de prueba ' + resultadoCancelacion);
}

/** Lee la lista de trabajos del equipo una vez. */
export function leerLista() {
    const j = jobctl();
    if (!j || typeof j.getJobList !== 'function') {
        return -1;
    }
    let lista = [];
    try {
        lista = j.getJobList() || [];
    } catch (e) {
        console.log('[vigia] getJobList lanzó: ' + (e && e.message));
        return -1;
    }
    console.log('[vigia] getJobList: ' + lista.length + ' trabajo(s)');
    lista.forEach((info) => anotar('lista', info));
    return lista.length;
}

/** La próxima impresión que aparezca se intenta cancelar. */
export function armarCancelacion(ahora) {
    const t = typeof ahora === 'number' ? ahora : Date.now();
    armado = { hasta: t + ARMADO_MS, antes: new Set(ultimos.keys()) };
    resultadoCancelacion = null;
}

export function estadoCancelacion(ahora) {
    const t = typeof ahora === 'number' ? ahora : Date.now();
    if (armado && t > armado.hasta) {
        armado = null;
        resultadoCancelacion = 'caducó sin llegar ningún trabajo';
    }
    return armado ? 'armada' : resultadoCancelacion;
}

export function ultimosEventos() {
    return eventos.slice();
}

/** Líneas cortas para el informe de Diagnóstico. */
export function informe() {
    const d = disponible();
    const out = ['Trabajos: escucha ' + (escuchando ? 'sí' : d.escucha ? 'falló' : 'no')
        + ' · lista ' + (d.lista ? 'sí' : 'no') + ' · cancelar ' + (d.cancela ? 'sí' : 'no')];
    const u = eventos[0];
    if (u) {
        out.push('Ult. trabajo: ' + u.tipo + ' ' + u.estado + ' ' + u.usuario);
    }
    return out;
}

/* ------------------------------------------------------------------ */
/* Pantalla                                                             */
/* ------------------------------------------------------------------ */

export function abrirVigia(volver) {
    alVolver = volver;
    mensaje = escuchando ? 'Mande algo a imprimir: aparecerá aquí' : 'Este equipo no avisa: use Leer lista';
    colorMensaje = COLOR.suave;
    mostrar('vigia', render);
}

function decir(texto, color) {
    mensaje = texto || '';
    colorMensaje = color || COLOR.suave;
}

function render() {
    ambito('vg');
    const w = [pantalla()];
    w.push(etiqueta('t', 12, 8, 340, 22, 'Trabajos que llegan', COLOR.texto));
    w.push(boton('volver', 376, 6, 92, 30, 'Volver', COLOR.acento, () => alVolver && alVolver()));
    if (eventos.length === 0) {
        w.push(etiqueta('vacio', 12, 60, 456, 22, 'Todavía no llegó ningún trabajo', COLOR.tenue, 'center'));
    }
    eventos.slice(0, LINEAS).forEach((e, i) => {
        const texto = e.hora + ' #' + e.id + (e.origen === 'lista' ? ' L ' : ' ') + e.tipo + ' '
            + e.estado.replace('JBSts_', '') + ' ' + e.paginas + 'p ' + e.usuario;
        w.push(etiqueta('e' + i, 12, 40 + i * 25, 456, 22, recortar(texto, 62), COLOR.texto));
    });
    w.push(boton('lista', 12, 222, 220, 34, 'Leer lista', COLOR.acento, () => {
        const n = leerLista();
        decir(n < 0 ? 'Este equipo no da la lista' : n + ' trabajo(s) en la lista', n < 0 ? COLOR.peligro : COLOR.ok);
        repintar();
    }));
    const est = estadoCancelacion();
    w.push(boton('cancelar', 244, 222, 224, 34, est === 'armada' ? 'Cancelación armada' : 'Cancelar el próximo',
        est === 'armada' ? COLOR.aviso : COLOR.peligro, () => {
            armarCancelacion();
            decir('Mande UNA impresión normal ahora', COLOR.aviso);
            repintar();
        }));
    w.push(etiqueta('msg', 12, 262, 456, 22, recortar(mensaje, 62), colorMensaje));
    w.push(etiqueta('canc', 12, 288, 456, 22, recortar(est && est !== 'armada' ? 'Cancelación: ' + est : '', 62),
        COLOR.suave));
    return w;
}

/** Solo para las pruebas. */
/** Sólo pruebas: escucha al equipo nuevo del simulador sin perder el guardián. */
export function _reengancharse() {
    escuchando = false;
    return iniciar();
}

export function _reiniciar() {
    escuchando = false;
    clavesAnotadas = false;
    eventos = [];
    ultimos.clear();
    armado = null;
    resultadoCancelacion = null;
    guardianFn = null;
    canceladosGuardian.clear();
    permitidosGuardian.clear();
    copiasEnCurso.clear();
    copiasTerminadas = [];
}
