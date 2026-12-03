/**
 * Pruebas contra un `pedk` simulado:   npm test
 *
 * No sustituyen a la prueba en el equipo (ver Diagnóstico > Probar cerradura), pero
 * cada camino —incluido el recorrido completo por el panel— se ejecuta de verdad.
 *
 * Los módulos de src/ se copian a .build/ como .mjs porque el paquete no es "module"
 * (cambiarlo afectaría a vite y a pedk-build). Se importan UNA vez y entre casos se
 * cambia `globalThis.pedk`: los módulos leen `pedk` en cada llamada.
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname, join, basename } from 'path';
import { fileURLToPath } from 'url';

const aqui = dirname(fileURLToPath(import.meta.url));
const build = join(aqui, '.build');
mkdirSync(build, { recursive: true });
for (const f of readdirSync(join(aqui, '..', 'src'))) {
    if (!f.endsWith('.js')) continue;
    const src = readFileSync(join(aqui, '..', 'src', f), 'utf8').replace(/from '\.\/([a-zA-Z0-9]+)\.js'/g, "from './$1.mjs'");
    writeFileSync(join(build, basename(f, '.js') + '.mjs'), src);
}

const { makePedk } = await import('./mock-pedk.mjs');

let ok = 0;
let fallos = 0;
function check(nombre, cond, detalle) {
    if (cond) {
        ok++;
        console.log('  OK    ' + nombre);
    } else {
        fallos++;
        console.log('  FALLA ' + nombre + (detalle !== undefined ? ' -> ' + detalle : ''));
    }
}
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// Silenciar la consola de la app; se muestra sólo si algo falla.
const logOriginal = console.log;
const consola = [];
function silenciar() { console.log = (...a) => consola.push(a.join(' ')); }
function hablar() { console.log = logOriginal; }

let mock = makePedk();
globalThis.pedk = mock.pedk;
const store = await import('./.build/store.mjs');
const cerradura = await import('./.build/cerradura.mjs');
const historial = await import('./.build/historial.mjs');
const sesion = await import('./.build/sesion.mjs');
const retencion = await import('./.build/retencion.mjs');
const vigia = await import('./.build/vigia.mjs');
const { config } = await import('./.build/config.mjs');

/** Equipo nuevo y memoria vacía. */
function equipo(opts) {
    mock = makePedk(opts);
    globalThis.pedk = mock.pedk;
    store._recargar();
    sesion._reiniciar();
    retencion._reiniciar();
    return mock;
}

logOriginal('\n=== Impresión con PIN · pruebas ===\n');
silenciar();

/* ------------------------------------------------------------------ */
hablar(); console.log('· Usuarios y PIN'); silenciar();
{
    equipo();
    hablar();
    check('alta de usuario', store.agregarUsuario('Ana', '4321').ok);
    check('el nombre se guarda en minúsculas', store.usuarios()[0].nombre === 'ana');
    check('no admite repetidos', !store.agregarUsuario('ana', '1111').ok);
    check('rechaza PIN corto', !store.agregarUsuario('beto', '12').ok);
    check('rechaza PIN con letras', !store.agregarUsuario('beto', '12ab').ok);
    check('rechaza nombres con espacios', !store.agregarUsuario('juan perez', '1234').ok);
    check('el PIN no se guarda en claro', JSON.stringify(mock.getStore()).indexOf('4321') < 0);
    check('usuario y PIN correctos entran', store.validarUsuario('ANA', '4321').ok);
    const malo = store.validarUsuario('ana', '0000');
    check('PIN malo no entra', !malo.ok && /incorrecto/.test(malo.error), malo.error);
    check('usuario inexistente da el mismo mensaje',
        store.validarUsuario('nadie', '4321').error === malo.error);

    const t0 = 1000000;
    for (let i = 0; i < config.INTENTOS_MAX; i++) store.validarUsuario('ana', '0000', t0);
    const bloqueado = store.validarUsuario('ana', '4321', t0 + 1000);
    check('tras ' + config.INTENTOS_MAX + ' fallos bloquea aunque el PIN sea bueno', !bloqueado.ok && /intentos/.test(bloqueado.error), bloqueado.error);
    check('el bloqueo por intentos caduca',
        store.validarUsuario('ana', '4321', t0 + config.BLOQUEO_INTENTOS_MS + 1).ok);

    store.activarUsuario('ana', false);
    check('usuario desactivado no entra', !store.validarUsuario('ana', '4321').ok);
    store.activarUsuario('ana', true);

    check('PIN de admin de fábrica vale', store.esPinAdmin(config.PIN_ADMIN_FABRICA));
    store.cambiarPinAdmin('97531');
    check('tras cambiarlo, el de fábrica ya no vale', !store.esPinAdmin(config.PIN_ADMIN_FABRICA) && store.esPinAdmin('97531'));

    store._recargar();
    check('todo sobrevive a releer la memoria', store.usuarios().length === 1 && store.esPinAdmin('97531'));
    const ajena = makePedk({ store: { otraApp: { x: 1 } } });
    globalThis.pedk = ajena.pedk;
    store._recargar();
    store.agregarUsuario('luis', '1234');
    check('respeta los datos de otras claves de la memoria', ajena.getStore().otraApp && ajena.getStore().otraApp.x === 1);
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Restaurar usuarios (lo que usa la copia de seguridad)'); silenciar();
{
    equipo();
    store.agregarUsuario('ana', '1234');
    hablar();
    const r = store.restaurarUsuarios({ usuarios: [
        { nombre: 'luis', pin: '4321' },
        { nombre: 'MARIA', pin: '1111' },
        { nombre: 'ana', pin: '9999' },
        { nombre: 'no valido!', pin: '1234' },
        { nombre: 'sinpin' },
        { nombre: 'pepe', huella: 'abc', activo: false },
    ] });
    check('da de alta a los nuevos y normaliza el nombre', store.usuarios().some((u) => u.nombre === 'luis')
        && store.usuarios().some((u) => u.nombre === 'maria'), JSON.stringify(store.usuarios().map((u) => u.nombre)));
    check('el PIN restaurado funciona', store.validarUsuario('luis', '4321').ok);
    check('actualiza el PIN de quien ya existía', store.validarUsuario('ana', '9999').ok && !store.validarUsuario('ana', '1234').ok);
    check('cuenta los mal escritos y no los da de alta', r.malos === 2 && r.creados === 3, JSON.stringify(r));
    check('restaura con la huella y respeta el desactivado', store.usuarios().filter((u) => u.nombre === 'pepe')[0].huella === 'abc'
        && store.usuarios().filter((u) => u.nombre === 'pepe')[0].activo === false);
    store.restaurarUsuarios({ usuarios: [{ nombre: 'otro', pin: '5555' }] });
    check('NO borra a nadie que no venga en el fichero', store.usuarios().length === 5, JSON.stringify(store.usuarios().map((u) => u.nombre)));
    check('un fichero sin lista de usuarios se rechaza sin romper', !store.restaurarUsuarios('no soy json').ok
        && !store.restaurarUsuarios({ usuarios: 'x' }).ok && store.usuarios().length === 5);
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Los datos sobreviven a un reinicio'); silenciar();
{
    // La prueba que faltaba desde el principio. El equipo devuelve un STRING en
    // getUserDefinedData (medido), no un objeto: eso hacía que la app no pudiera
    // releer nunca sus propios datos y arrancara siempre con cero usuarios.
    // "Reiniciar" aquí es _recargar() sin tocar lo que el equipo tiene guardado.
    const m = makePedk();
    globalThis.pedk = m.pedk;
    store._recargar();
    store.agregarUsuario('ana', '1234');
    store.cambiarPinAdmin('9876');
    store.contar('ana', { tipo: 'PRINT', paginas: 4 });

    store._recargar();                       // ← apagar y encender
    hablar();
    check('tras reiniciar, ana sigue ahí', store.usuarios().length === 1 && store.usuarios()[0].nombre === 'ana',
        JSON.stringify(store.usuarios()));
    check('tras reiniciar, su PIN sigue valiendo', store.validarUsuario('ana', '1234').ok);
    check('tras reiniciar, el PIN de admin cambiado sigue valiendo',
        store.esPinAdmin('9876') && !store.esPinAdmin(config.PIN_ADMIN_FABRICA));
    check('tras reiniciar, los contadores siguen ahí', store.contadorDe('ana').paginas === 4,
        JSON.stringify(store.contadorDe('ana')));
    check('se guardó en los dos sitios', Object.keys(m.getFicheros()).length === 2
        && !!m.getStore().impresionPin, Object.keys(m.getFicheros()).join(','));
    silenciar();

    // La memoria del equipo tiene un TOPE y devuelve el JSON cortado a medias (medido
    // el 18-09-2026). No puede costar los datos: el fichero es quien manda, y a la
    // memoria se le manda sólo lo pequeño y precioso, sin registro ni vistos.
    const tope = makePedk({ uddTope: 120 });
    globalThis.pedk = tope.pedk;
    store._recargar();
    store.agregarUsuario('ana', '1234');
    for (let i = 0; i < 40; i++) store.contar('ana', { tipo: 'PRINT', paginas: 1, doc: 'documento-largo-' + i });
    store._recargar();
    hablar();
    check('con la memoria cortada, los datos siguen ahí (manda el fichero)',
        store.usuarios().length === 1 && store.contadorDe('ana').paginas === 40,
        JSON.stringify(store.contadorDe('ana')));
    check('a la memoria no se le manda el registro ni los vistos', (() => {
        const d = tope.getStore().impresionPin;
        return !!d && d.usuarios.length === 1 && d.registro === undefined && d.vistos === undefined;
    })(), JSON.stringify(Object.keys(tope.getStore().impresionPin || {})));
    silenciar();
    // Object.save/load son globales y se los llevó `tope`: hay que devolverlos.
    globalThis.pedk = m.pedk;
    m.activar();
    store._recargar();

    // 30-11-2026: con muchos usuarios lo que va a la memoria pasa del tope y el equipo
    // lo guarda cortado (y se cuelga). Con el fichero bien, a la memoria no se escribe.
    const grande = makePedk();
    globalThis.pedk = grande.pedk;
    store._recargar();
    for (let i = 0; i < 30; i++) store.agregarUsuario('usuario' + i, String(1000 + i));
    const enMemoria = grande.getStore().impresionPin;
    store._recargar();
    hablar();
    check('con 30 usuarios no se escribe la memoria grande (sólo el fichero)',
        !enMemoria || JSON.stringify(enMemoria).length <= config.MEMORIA_MAX_BYTES,
        String(enMemoria && JSON.stringify(enMemoria).length));
    check('y los 30 usuarios siguen ahí al recargar', store.usuarios().length === 30, String(store.usuarios().length));
    silenciar();
    globalThis.pedk = m.pedk;
    m.activar();
    store._recargar();

    // Si se pierde un sitio, el otro salva los datos. Los dos casos.
    m.borrarFicheros();
    store._recargar();
    hablar();
    check('sin los ficheros, los recupera de setUserDefinedData', store.usuarios().length === 1);
    silenciar();
    store.agregarUsuario('luis', '4321');    // vuelve a poblar el fichero
    const soloFichero = makePedk({ ficheros: m.getFicheros() });
    globalThis.pedk = soloFichero.pedk;      // equipo con los ficheros pero sin memoria
    store._recargar();
    hablar();
    check('sin setUserDefinedData, los recupera del fichero', store.usuarios().length === 2,
        JSON.stringify(store.usuarios().map((u) => u.nombre)));
    silenciar();

    // Y si el equipo devuelve un objeto, como promete la doc, también vale.
    const doc = makePedk({ uddObjeto: true, sinObjectSave: true });
    globalThis.pedk = doc.pedk;
    store._recargar();
    store.agregarUsuario('ana', '1234');
    store._recargar();
    hablar();
    check('aguanta también la forma que promete la doc (objeto)', store.usuarios().length === 1,
        JSON.stringify(store.usuarios()));
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Memoria que no se deja leer (no debe borrar nada)'); silenciar();
{
    // Este es el fallo que perdía a los usuarios al reiniciar la impresora: si la
    // lectura falla al arrancar, el cache queda vacío y el primer guardado —que llega
    // a los milisegundos, desde historial.vigilar— escribía ese vacío encima.
    for (const modo of ['lanza', 'error']) {
        const previo = { impresionPin: { version: 1, usuarios: [{ nombre: 'ana', huella: 'x', activo: true }], contadores: { ana: { impresiones: 3, paginas: 7, copias: 0, paginasCopia: 0 } }, registro: [], vistos: [], historialIniciado: true, ajustes: {} } };
        const m = makePedk({ store: previo, memoriaFalla: modo });
        globalThis.pedk = m.pedk;
        store._recargar();
        hablar();
        // La lectura es perezosa: ocurre en el primer acceso, no al importar el módulo.
        check('memoria ' + modo + ': no ve usuarios (no puede leerlos)', store.usuarios().length === 0);
        check('memoria ' + modo + ': queda en sólo lectura', store.estado().soloLectura, JSON.stringify(store.estado()));
        silenciar();
        // Lo que hacía el arranque: marcar el historial y contar. No debe grabar.
        store.marcarVistos(['1|x'], true);
        store.contar('ana', { tipo: 'PRINT', paginas: 2 });
        hablar();
        check('memoria ' + modo + ': NO pisa a los usuarios guardados',
            m.getStore().impresionPin.usuarios.length === 1, JSON.stringify(m.getStore().impresionPin.usuarios));
        check('memoria ' + modo + ': NO pisa los contadores guardados',
            m.getStore().impresionPin.contadores.ana.paginas === 7, JSON.stringify(m.getStore().impresionPin.contadores));
        silenciar();
        // El equipo despierta: a partir de aquí se recuperan los datos y se guarda.
        m.memoriaResponde();
        const esperar15s = Date.now;
        Date.now = () => esperar15s() + 20000;
        const us = store.usuarios();
        Date.now = esperar15s;
        hablar();
        check('memoria ' + modo + ': al responder recupera a ana', us.length === 1 && us[0].nombre === 'ana', JSON.stringify(us));
        check('memoria ' + modo + ': y sale de sólo lectura', !store.estado().soloLectura);
        silenciar();
        store.agregarUsuario('luis', '4321');
        hablar();
        check('memoria ' + modo + ': ya vuelve a guardar', m.getStore().impresionPin.usuarios.length === 2,
            JSON.stringify(m.getStore().impresionPin.usuarios.map((u) => u.nombre)));
        silenciar();
    }
    // Un equipo de verdad vacío SÍ debe poder guardar: no es un fallo de lectura.
    const nuevo = makePedk();
    globalThis.pedk = nuevo.pedk;
    store._recargar();
    store.agregarUsuario('ana', '1234');
    hablar();
    check('equipo nuevo (memoria vacía) sí guarda', !store.estado().soloLectura
        && nuevo.getStore().impresionPin.usuarios.length === 1);
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Cerradura'); silenciar();
{
    equipo();
    const r = cerradura.cerrar({ impresion: true, copia: false });
    hablar();
    check('bloquear apaga red y USB', r.ok && mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_OFF'
        && mock.switches.FUNC_T_USBPORT_PRINT === 'FUNC_SW_OFF', JSON.stringify(mock.switches));
    check('sin pedirlo, no toca la copia', mock.switches.FUNC_T_COPY === 'FUNC_SW_ON');
    check('lee el estado bloqueado', cerradura.impresionBloqueada() === true);
    silenciar();
    const a = cerradura.abrir();
    hablar();
    check('desbloquear enciende todo', a.ok && Object.values(mock.switches).every((v) => v === 'FUNC_SW_ON'));
    silenciar();

    equipo({ ignora: ['FUNC_T_NET_PRINT'] });
    const r2 = cerradura.cerrar({ impresion: true });
    hablar();
    check('si el equipo acepta la orden y no cambia nada, NO se da por bloqueado', r2.ok === false, r2.resumen);
    check('y el resumen dice cuál falló', /NET_PRINT/.test(r2.resumen), r2.resumen);
    silenciar();

    equipo({ rechaza: ['FUNC_T_NET_PRINT'] });
    let lanzo = false;
    let r3;
    try { r3 = cerradura.cerrar({ impresion: true }); } catch (e) { lanzo = true; }
    hablar();
    check('un EOPNOTSUPP del firmware no revienta la app', !lanzo && r3.ok === false);
    silenciar();

    equipo({ exportados: ['FUNC_T_USBPORT_PRINT', 'FUNC_T_COPY'] });
    const r4 = cerradura.cerrar({ impresion: true });
    hablar();
    check('firmware sin NET_PRINT: no se da por bloqueado', r4.ok === false && cerradura.impresionBloqueada() === null);
    silenciar();

    // Escaneo (los interruptores existen en el equipo de verdad, medido 24-09-2026).
    equipo({
        exportados: ['FUNC_T_NET_PRINT', 'FUNC_T_USBPORT_PRINT', 'FUNC_T_COPY', 'FUNC_T_IDCOPY',
            'FUNC_T_BILL', 'FUNC_T_PUSH_SCAN', 'FUNC_T_PULL_SCAN', 'FUNC_T_SCAN_TO_PC'],
    });
    const r5 = cerradura.cerrar({ impresion: false, copia: false, escaneo: true });
    hablar();
    check('bloquear el escaneo apaga panel, PC y destino', r5.ok
        && mock.switches.FUNC_T_PUSH_SCAN === 'FUNC_SW_OFF'
        && mock.switches.FUNC_T_PULL_SCAN === 'FUNC_SW_OFF'
        && mock.switches.FUNC_T_SCAN_TO_PC === 'FUNC_SW_OFF', JSON.stringify(mock.switches));
    check('y no toca la impresión ni la copia', mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_ON'
        && mock.switches.FUNC_T_COPY === 'FUNC_SW_ON');
    silenciar();
    cerradura.abrir();
    hablar();
    check('desbloquear vuelve a encender el escaneo', mock.switches.FUNC_T_PUSH_SCAN === 'FUNC_SW_ON');
    silenciar();

    // Un firmware SIN esos interruptores: ni se tocan, ni impiden bloquear el resto.
    equipo();
    const r6 = cerradura.cerrar({ impresion: true, escaneo: true });
    hablar();
    check('sin interruptores de escaneo, el bloqueo sigue valiendo', r6.ok === true, r6.resumen);
    check('y no se inventa ninguno', !('FUNC_T_PUSH_SCAN' in mock.switches));
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Historial'); silenciar();
{
    equipo({ historialPrevio: [{ paginas: 5 }, { paginas: 2 }] });
    const vistos = [];
    const n0 = historial.revisar((e) => vistos.push(e));
    hablar();
    check('la primera lectura no cuenta lo que ya había', n0 === 0 && vistos.length === 0);
    silenciar();

    mock.imprimir({ tipo: 'PRINT', paginas: 3 });
    mock.imprimir({ tipo: 'COPY', paginas: 2 });
    mock.imprimir({ tipo: 'SCAN', paginas: 4 });
    const n1 = historial.revisar((e) => vistos.push(e));
    const n2 = historial.revisar((e) => vistos.push(e));
    hablar();
    check('entrega impresión, copia y escaneo', n1 === 3
        && vistos.map((v) => v.tipo).join() === 'PRINT,COPY,SCAN', JSON.stringify(vistos));
    check('lleva las páginas del equipo', vistos[0].paginas === 3 && vistos[1].paginas === 2
        && vistos[2].paginas === 4);
    check('no entrega dos veces lo mismo', n2 === 0);
    store._recargar();
    check('lo contado se recuerda tras reiniciar la app', historial.revisar(() => {}) === 0);
    silenciar();

    /*
     * LO QUE PASÓ DE VERDAD el 25-09-2026: el trabajo #290 se contó dos veces con
     * nueve minutos de diferencia, sin reiniciar la app. La clave era `id|hora`, así
     * que al equipo le bastó con devolver la MISMA entrada con otra hora para que
     * pareciera un trabajo nuevo. Ahora manda el número.
     */
    const contados = [];
    mock.imprimir({ tipo: 'PRINT', paginas: 2, hora: '2026-09-25 22:29:00' });
    historial.revisar((e) => contados.push(e.id));
    const idRepetido = contados[contados.length - 1];
    mock.imprimir({ tipo: 'PRINT', paginas: 2, id: idRepetido, hora: '2026-09-25 22:38:00' });
    const otra = historial.revisar((e) => contados.push(e.id));
    hablar();
    check('el mismo trabajo con otra hora NO se cuenta dos veces', otra === 0
        && contados.filter((x) => x === idRepetido).length === 1, contados.join(','));
    check('y el techo de lo contado sube solo', store.maxContado() >= Number(idRepetido),
        store.maxContado() + ' vs ' + idRepetido);
    silenciar();

    // Los escaneos van a su propio contador: no ensucian las impresiones (que es lo que
    // se factura) ni el total de papel.
    equipo();
    store.agregarUsuario('esc', '1234');
    store.contar('esc', { tipo: 'PRINT', paginas: 2 });
    store.contar('esc', { tipo: 'SCAN', paginas: 3 });
    store.contar('esc', { tipo: 'SCAN', paginas: 1 });
    const ce = store.contadorDe('esc');
    hablar();
    check('el escaneo suma en escaneos, no en impresiones',
        ce.impresiones === 1 && ce.paginas === 2 && ce.escaneos === 2 && ce.paginasEscaneo === 4, JSON.stringify(ce));
    check('el total de papel no cuenta lo escaneado', store.totales().paginas === 2);
    check('y queda en el registro con su tipo', store.registro()[0].tipo === 'SCAN', JSON.stringify(store.registro()[0]));
    silenciar();

    // Contadores viejos (de antes del 24-09-2026) no traen los campos de escaneo.
    equipo({ store: { impresionPin: { usuarios: [], contadores: { viejo: { impresiones: 2, paginas: 5, copias: 1, paginasCopia: 1 } } } } });
    store._recargar();
    const cv = store.contadorDe('viejo');
    hablar();
    check('un contador viejo se lee con los escaneos a cero, sin NaN',
        cv.escaneos === 0 && cv.paginasEscaneo === 0 && store.totales().paginasEscaneo === 0, JSON.stringify(cv));
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Sesión y atribución'); silenciar();
{
    equipo();
    store.agregarUsuario('ana', '4321');
    store.cambiarAjuste('bloqueoActivo', true);
    sesion.reposo();
    const t = 5000000;
    const r = sesion.abrir('ana', '4321', t);
    hablar();
    check('abrir sesión desbloquea', r.ok && mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_ON');
    check('con sesión, el trabajo es de quien entró', sesion.quienUsa(t + 1000) === 'ana');
    check('la sesión vence por inactividad',
        !sesion.vencida(t + 1000) && sesion.vencida(t + store.ajustes().minutosSesion * 60000 + 1));
    silenciar();
    const c = sesion.cerrar('boton', t + 2000);
    hablar();
    check('cerrar vuelve a bloquear', c.ok && mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_OFF');
    check('durante la gracia sigue siendo suyo', sesion.quienUsa(t + 2000 + config.GRACIA_MS - 1) === 'ana');
    check('pasada la gracia va a "sin sesión"', sesion.quienUsa(t + 2000 + config.GRACIA_MS + 1) === store.SIN_SESION);
    silenciar();

    equipo({ ignora: ['FUNC_T_NET_PRINT'] });
    store.agregarUsuario('ana', '4321');
    store.cambiarAjuste('bloqueoActivo', true);
    mock.switches.FUNC_T_NET_PRINT = 'FUNC_SW_OFF';
    const r2 = sesion.abrir('ana', '4321');
    hablar();
    check('si el equipo no se desbloquea, la sesión no se abre', !r2.ok && !sesion.activa(), r2.error);
    silenciar();

    equipo();
    mock.switches.FUNC_T_NET_PRINT = 'FUNC_SW_OFF';
    mock.switches.FUNC_T_COPY = 'FUNC_SW_OFF';
    const rep = sesion.reposo();
    hablar();
    check('con el bloqueo apagado (p. ej. tras reinstalar), el arranque desbloquea lo que quedó',
        rep.ok && Object.values(mock.switches).every((v) => v === 'FUNC_SW_ON'), JSON.stringify(mock.switches));
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Cambiar de modo no puede dejar la impresora sorda'); silenciar();
{
    // Lo que pasó en el equipo el 18-09-2026: con el bloqueo puesto en modo SESIÓN se
    // apaga NET_PRINT; al pasar a RETENCIÓN nadie lo volvía a encender, y NET_PRINT
    // apagado mata también la impresión segura. La primera tanda de documentos (la que
    // ya estaba retenida) salía bien, pero los siguientes NO LLEGABAN a la impresora:
    // la lista salía vacía y parecía un fallo de la retención.
    const m = equipo();
    store.agregarUsuario('ana', '1234');
    store.cambiarAjuste('bloqueoActivo', true);

    store.cambiarAjuste('modo', 'sesion');
    sesion.reposo();
    hablar();
    check('modo sesión + bloqueo apaga la impresión de red', m.switches.FUNC_T_NET_PRINT === 'FUNC_SW_OFF',
        m.switches.FUNC_T_NET_PRINT);
    silenciar();

    store.cambiarAjuste('modo', 'retencion');
    sesion.reposo();
    hablar();
    check('al pasar a retención, la impresión de red se vuelve a ENCENDER',
        m.switches.FUNC_T_NET_PRINT === 'FUNC_SW_ON', m.switches.FUNC_T_NET_PRINT);
    check('y la impresión segura sigue encendida', m.switches.FUNC_T_SECURE_PRINT === 'FUNC_SW_ON',
        m.switches.FUNC_T_SECURE_PRINT);
    silenciar();

    // Y al revés: volver a modo sesión tiene que apagarla otra vez.
    store.cambiarAjuste('modo', 'sesion');
    sesion.reposo();
    hablar();
    check('volver a modo sesión la apaga de nuevo', m.switches.FUNC_T_NET_PRINT === 'FUNC_SW_OFF',
        m.switches.FUNC_T_NET_PRINT);
    silenciar();

    // La copia sigue la misma regla: dejar de bloquearla tiene que reabrirla.
    store.cambiarAjuste('bloquearCopia', true);
    sesion.reposo();
    const copiaCerrada = m.switches.FUNC_T_COPY === 'FUNC_SW_OFF';
    store.cambiarAjuste('bloquearCopia', false);
    sesion.reposo();
    hablar();
    check('dejar de bloquear la copia la reabre', copiaCerrada && m.switches.FUNC_T_COPY === 'FUNC_SW_ON',
        copiaCerrada + ' / ' + m.switches.FUNC_T_COPY);
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Retención'); silenciar();
{
    // El cajón es la cuenta de Windows y cada trabajo lleva el Nombre del driver numerado.
    // KuboC y Sala sólo tienen cosas de ana; "Comun" (PC compartida) tiene de beto y de ana.
    equipo({ retencion: {
        KuboC: [{ doc: 'Ana', pin: '4321' }, { doc: 'ana_1', pin: '4321' }],
        Sala: [{ doc: 'ana_2', pin: '4321' }],
        Comun: [{ doc: 'beto', pin: '5555' }, { doc: 'ana', pin: '4321' }],
    } });
    store.agregarUsuario('ana', '4321');
    store.agregarUsuario('beto', '5555');
    // Lo que en el equipo se apunta al ver llegar cada documento (ver más abajo).
    retencion._apuntar('KuboC', 'Ana', 2);
    retencion._apuntar('Sala', 'ana', 1);
    retencion._apuntar('Comun', 'beto', 1);
    retencion._apuntar('Comun', 'ana', 1);
    hablar();
    const d = retencion.disponible();
    check('detecta la impresión segura', d.ok, d.detalle);
    check('lee los cajones que da el equipo como texto', retencion.nombresConTrabajos().join() === 'KuboC,Sala,Comun',
        retencion.nombresConTrabajos().join());
    check('parsea la lista con corchetes y comillas', retencion.parsearLista('["a.pdf","b c.doc"]').join('|') === 'a.pdf|b c.doc');
    check('reconoce los nombres numerados del equipo', retencion.esDe('ana_1', 'ana') && retencion.esDe('ANA', 'ana')
        && !retencion.esDe('anabel', 'ana') && !retencion.esDe('ana_x', 'ana'));
    const j = retencion.trabajosDe('ana');
    check('reúne los documentos de la persona de todos sus cajones, también del mezclado',
        j.map((x) => x.doc + '@' + x.dueno).join() === 'Ana@KuboC,Ana_1@KuboC,ana@Sala,ana@Comun', JSON.stringify(j));
    check('y NUNCA pregunta al equipo con PIN (eso lo colgaba)', mock.colgados.length === 0, mock.colgados.join());
    check('a quien no mandó nada no le sale nada', retencion.trabajosDe('carla').length === 0);
    check('beto sólo ve lo suyo del cajón mezclado', retencion.trabajosDe('beto').map((x) => x.doc).join() === 'beto');
    // ana imprime el suyo del cajón mezclado (posición 1, detrás del de beto).
    retencion.trabajosDe('ana');
    const lib = retencion.liberar(3);
    check('imprime por posición en el cajón mezclado, sin colgar', lib.ok && mock.liberados.join() === 'ana'
        && mock.colgados.length === 0, JSON.stringify(lib) + ' ' + mock.liberados.join());
    check('hasta que aparece el trabajo queda pendiente', retencion.sigueRetenido());
    // (aquí no hay vigía: el trabajo que sale se le pasa a mano, como haría la app)
    check('al aparecer el trabajo de quien debía se confirma', retencion.trabajoImpreso('ana') === true && !retencion.sigueRetenido());
    check('y se quita de la lista', retencion.trabajosDe('beto').length === 1
        && retencion.trabajosDe('ana').map((x) => x.doc).join() === 'Ana,Ana_1,ana', JSON.stringify(store.estadoRetencion().listas));
    retencion.liberar(0);
    retencion.trabajoImpreso('Ana');
    check('tras liberar hay que volver a consultar', !retencion.liberar(0).ok);
    // Lo de detrás sube un puesto: el segundo de KuboC (Ana_1) es ahora el primero.
    const tras = retencion.trabajosDe('ana');
    check('los de detrás suben un puesto', tras.map((x) => x.doc + '@' + x.dueno).join() === 'Ana_1@KuboC,ana@Sala', JSON.stringify(tras));
    retencion.liberar(0);
    retencion.trabajoImpreso('ana');
    check('y se imprime el correcto en su nueva posición', mock.liberados.join() === 'ana,Ana,ana_1', mock.liberados.join());
    // Un cajón que nunca se vio llenarse (de antes de arrancar) no enseña nada y se explica.
    mock.llegaSeguro('Viejo', 'ana', '4321');   // llega sin que la app lo vea terminar (no hay vigía aquí)
    const v = retencion.trabajosDe('carla');
    check('lo que la app no vio llegar no se enseña y se explica', v.length === 0 && retencion.avisoConsulta() === 'cerrado',
        retencion.avisoConsulta());
    // Si sale otro documento del que se pidió, la lista de ese cajón deja de ser fiable.
    store.estadoRetencion().listas.Sala.docs.unshift({ usuario: 'beto', item: 'fantasma' });
    retencion.trabajosDe('beto');
    retencion.liberar(0);   // pide "fantasma" (posición 0), el equipo imprime ana_2
    retencion.trabajoImpreso('ana');
    check('si sale otro nombre del pedido, ese cajón se cierra', store.estadoRetencion().listas.Sala.cola === true
        && store.estadoRetencion().listas.Sala.docs.length === 0, JSON.stringify(store.estadoRetencion().listas.Sala));
    // Una versión anterior murió preguntando a un cajón: al arrancar se cierra.
    store.estadoRetencion().consultando = 'KuboC';
    // (Si además la impresora ya no tiene ese cajón, su lista se borra: vacío no hace falta vetarlo.)
    check('al arrancar tras morir preguntando, ese cajón se cierra', retencion.alArrancar() === 'KuboC'
        && (store.estadoRetencion().listas.KuboC ? store.estadoRetencion().listas.KuboC.cola === true
            : retencion.nombresConTrabajos().indexOf('KuboC') < 0), JSON.stringify(store.estadoRetencion()));
    silenciar();
    // 01-12-2026 (cliente, usuario "seguridad"): mandó 6 documentos seguidos y luego 3; la
    // lista se quedó corta y al final salió "Hay documentos guardados que no se pueden abrir".
    // Los avisos se solapan: el 2º empieza antes de que el 1º se termine de guardar, así
    // que tampoco había visto el cajón y, al guardarse, lo daba por "nuevo" y lo vaciaba.
    equipo({ retencion: {} });
    store.agregarUsuario('seguridad', '1111');
    const nombreSeg = (i) => (i ? 'seguridad_' + i : 'seguridad');
    retencion.trabajosDe('seguridad');   // la app ya conoce los cajones (vacío)
    const preguntasAntes = consola.filter((x) => /getUserNameList/.test(x)).length;
    for (let i = 0; i < 6; i++) {
        retencion.empiezaSeguro(700 + i, '"seguridad"');
    }
    for (let i = 0; i < 5; i++) {
        mock.llegaSeguro('PCseg', 'seguridad', '1111', nombreSeg(i));
        retencion.terminaSeguro(700 + i);
    }
    const enTanda = retencion.trabajosDe('seguridad');
    const preguntasEnTanda = consola.filter((x) => /getUserNameList/.test(x)).length - preguntasAntes;
    hablar();
    // 01-12-2026: 20 de golpe colgaban la impresora entera si la app le preguntaba mientras llegaban.
    check('mientras llega una tanda, la app NO pregunta nada al equipo (eso lo colgaba)',
        preguntasEnTanda === 0 && enTanda.length === 0 && retencion.avisoConsulta() === 'llegando', preguntasEnTanda + ' preguntas');
    check('y a quien entra se le dice que están llegando, no que no se pueden abrir',
        retencion.avisoConsulta() === 'llegando');
    silenciar();
    mock.llegaSeguro('PCseg', 'seguridad', '1111', nombreSeg(5));
    retencion.terminaSeguro(705);
    hablar();
    check('con el último de la tanda, UNA sola pregunta coloca los 6',
        consola.filter((x) => /getUserNameList/.test(x)).length - preguntasAntes === 1
        && retencion.trabajosDe('seguridad').length === 6, JSON.stringify(store.estadoRetencion().listas));
    silenciar();
    // Y luego 3 más, de uno en uno.
    for (let i = 6; i < 9; i++) {
        retencion.empiezaSeguro(700 + i, '"seguridad"');
        mock.llegaSeguro('PCseg', 'seguridad', '1111', nombreSeg(i));
        retencion.terminaSeguro(700 + i);
    }
    hablar();
    const seg = retencion.trabajosDe('seguridad');
    check('documentos que llegan solapados: se apuntan todos, ninguno borra a los anteriores',
        seg.map((x) => x.doc).join() === [0, 1, 2, 3, 4, 5, 6, 7, 8].map(nombreSeg).join() && retencion.avisoConsulta() === null,
        JSON.stringify(store.estadoRetencion().listas));
    silenciar();
    mock.liberados.length = 0;
    for (let i = 0; i < 9; i++) {
        retencion.trabajosDe('seguridad');
        retencion.liberar(0);
        retencion.trabajoImpreso('seguridad');
    }
    hablar();
    check('y salen los 9 en orden, sin aviso de documentos que no se pueden abrir',
        mock.liberados.join() === [0, 1, 2, 3, 4, 5, 6, 7, 8].map(nombreSeg).join()
        && retencion.trabajosDe('seguridad').length === 0 && retencion.avisoConsulta() === null,
        mock.liberados.join() + ' / ' + retencion.avisoConsulta());
    silenciar();
    // Dos personas mezcladas en una tanda: eva manda desde su cajón de siempre (Sala, que ya
    // existe) y luis desde una PC nueva (cajón nuevo). Cada uno queda en el suyo, en orden.
    equipo({ retencion: { Sala: [{ doc: 'eva', pin: '2222' }] } });
    store.agregarUsuario('eva', '2222');
    store.agregarUsuario('luis', '3333');
    retencion._apuntar('Sala', 'eva', 1);
    store.estadoRetencion().habitual.eva = 'Sala';
    retencion.trabajosDe('eva');
    retencion.empiezaSeguro(800, '"eva"');
    retencion.empiezaSeguro(801, '"luis"');
    retencion.empiezaSeguro(802, '"eva"');
    mock.llegaSeguro('Sala', 'eva', '2222', 'eva_1');
    mock.llegaSeguro('PCluis', 'luis', '3333');
    mock.llegaSeguro('Sala', 'eva', '2222', 'eva_2');
    retencion.terminaSeguro(800);
    retencion.terminaSeguro(801);
    retencion.terminaSeguro(802);
    hablar();
    check('tanda mezclada: cada persona queda en su cajón y en orden',
        retencion.trabajosDe('eva').map((x) => x.doc + '@' + x.dueno).join() === 'eva@Sala,eva_1@Sala,eva_2@Sala'
        && retencion.trabajosDe('luis').map((x) => x.doc + '@' + x.dueno).join() === 'luis@PCluis',
        JSON.stringify(store.estadoRetencion().listas));
    silenciar();
    // Un documento que se cancela a medias no deja la tanda esperando para siempre.
    retencion.empiezaSeguro(810, '"luis"');
    retencion.empiezaSeguro(811, '"luis"');
    mock.llegaSeguro('PCluis', 'luis', '3333', 'luis_1');
    retencion.terminaSeguro(810);
    retencion.cancelaSeguro(811);
    hablar();
    check('si uno de la tanda se cancela, los demás se colocan igual',
        !retencion.llegando() && retencion.trabajosDe('luis').length === 2, JSON.stringify(store.estadoRetencion().listas));
    silenciar();

    // 03-12-2026: ccueva mandó 9 documentos con la app en modo SESIÓN (no los sigue); luego se
    // pasó a retención y llegaron 30 de kubo. La app no sabía que "User" era de antes y los dio
    // por dudosos. Al pasar a retención ahora pregunta qué cajones hay.
    {
        const acc = await import('./.build/acciones.mjs');
        equipo({ retencion: { User: [{ doc: 'ccueva', pin: '3333' }, { doc: 'ccueva_1', pin: '3333' }] } });
        retencion._reiniciar();
        store.estadoRetencion().listas = {};
        store.agregarUsuario('kubo', '1234');
        store.cambiarAjuste('modo', 'sesion');
        acc.fijarModo('retencion');
        for (let i = 0; i < 5; i++) retencion.empiezaSeguro(900 + i, '"kubo"');
        for (let i = 0; i < 5; i++) {
            mock.llegaSeguro('KuboC', 'kubo', '1234', i ? 'kubo_' + i : 'kubo');
            retencion.terminaSeguro(900 + i);
        }
        hablar();
        const k = retencion.trabajosDe('kubo');
        check('lo enviado antes de pasar a retención no hace dudar: la tanda nueva va a su cajón',
            k.length === 5 && k.every((x) => x.dueno === 'KuboC') && store.estadoRetencion().listas.User.cola === true,
            JSON.stringify(store.estadoRetencion().listas));
        silenciar();
    }

    // 03-12-2026: un reinicio de la IMPRESORA vacía sus cajones, pero las listas de la app
    // se guardan. Al arrancar se pregunta una vez y se borran las de cajones que ya no están.
    equipo({ retencion: { PCana: [{ doc: 'eva', pin: '2222' }] } });
    store.estadoRetencion().listas = {};
    retencion._apuntar('User', 'ccueva', 2);     // de antes del reinicio: User ya no existe
    retencion._apuntar('PCana', 'eva', 1);       // éste sigue en la impresora
    retencion.alArrancar();
    hablar();
    check('al arrancar se borran las listas de cajones que la impresora ya no tiene, y no las demás',
        !store.estadoRetencion().listas.User && store.estadoRetencion().listas.PCana.docs.length === 1,
        JSON.stringify(store.estadoRetencion().listas));
    silenciar();

    equipo({ retencion: {}, retencionRota: true });
    hablar();
    const rota = retencion.disponible();
    check('si registrar el trabajo falla, aún prueba con la base nativa', rota.ok && /base/.test(rota.detalle), rota.detalle);
    equipo();
    check('sin EncryptJobPrint, no se ofrece', !retencion.disponible().ok);
    silenciar();

    const explorar = await import('./.build/explorar.mjs');
    equipo({ retencion: {}, retencionRota: true });
    const inicio = consola.length;
    const resumen = explorar.volcar();
    const volcado = consola.slice(inicio);
    hablar();
    check('explorar lee la fuente de EncryptJobPrint', volcado.some((l) => /EncryptJobPrint\.fuente( 1\/\d+)?: class/.test(l)), volcado.slice(0, 5).join('\n'));
    check('y anota por qué falla el constructor', resumen.some((l) => /EXIT_FAILURE/.test(l)), resumen.join(' | '));
    check('trocea las líneas largas del log', volcado.every((l) => l.length < 900));
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Medición: copia, escaneo y cuotas desde la app'); silenciar();
{
    const explorar = await import('./.build/explorar.mjs');

    // El equipo tal como lo conocemos HOY: no se sabe si trae nada de esto, y la
    // medición tiene que decirlo en vez de romperse.
    equipo();
    hablar();
    const sin = explorar.medirTrabajos();
    check('sin soporte lo dice, no se rompe', sin.some((l) => /jobs\.copy: NO existe/.test(l))
        && sin.some((l) => /jobs\.scan: NO existe/.test(l))
        && sin.some((l) => /quota: NO existe/.test(l)), sin.join(' | '));
    check('y también si no hay capacidades', sin.some((l) => /capabilities: NO existe/.test(l)), sin.join(' | '));
    check('los interruptores de escaneo se leen igual', sin.some((l) => /^PUSH_SCAN: /.test(l)), sin.join(' | '));
    check('y sin libreta de direcciones lo dice', sin.some((l) => /^libreta: NO existe/.test(l)), sin.join(' | '));
    silenciar();

    // Un equipo que SÍ lo trae (lo que esperamos encontrar, o no).
    equipo({
        trabajos: true,
        exportados: ['FUNC_T_NET_PRINT', 'FUNC_T_USBPORT_PRINT', 'FUNC_T_COPY', 'FUNC_T_IDCOPY',
            'FUNC_T_BILL', 'FUNC_T_SECURE_PRINT', 'FUNC_T_PUSH_SCAN', 'FUNC_T_PULL_SCAN'],
    });
    const inicioMedir = consola.length;
    const con = explorar.medirTrabajos();
    hablar();
    check('resume lo que el equipo dice saber hacer',
        con.some((l) => /Escaneo: true · tipo ADF/.test(l))
        && con.some((l) => /Copia: true .*máx copias 99/.test(l)), con.join(' | '));
    check('construye copia y escaneo SIN arrancarlos',
        con.some((l) => /new CopyJob\(COPY_NORMAL\): funciona/.test(l))
        && con.some((l) => /new ScanJob\(SCAN_TO_USB\): funciona/.test(l)), con.join(' | '));
    check('lee la cuota local del equipo', con.some((l) => /cuota local: quota_switch/.test(l)), con.join(' | '));
    check('dice a dónde se puede escanear', con.some((l) => /^Escaneo a: .*UDISK/.test(l)), con.join(' | '));
    check('y qué ajustes del escaneo admite', con.some((l) => /^Escaneo admite: .*COLORTYPE/.test(l)), con.join(' | '));
    check('y cuántas direcciones hay en la libreta',
        con.some((l) => /^libreta: correo 2 · smb 1/.test(l)), con.join(' | '));
    check('y ve el interruptor del escaneo del panel', con.some((l) => /^PUSH_SCAN: FUNC_SW_ON$/.test(l)), con.join(' | '));
    check('el detalle va al log [explorar]',
        consola.slice(inicioMedir).some((l) => /^\[explorar\] pedk\.jobs\.copy: /.test(l)));
    check('y no arranca ningún trabajo de verdad', mock.arrancados.length === 0, mock.arrancados.join());
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Historial de más de 200 trabajos: nada se cuenta dos veces'); silenciar();
{
    // Visto en el equipo el 22-09-2026: con más de VISTOS_MAX trabajos en el historial, la
    // lista de ya contados "olvidaba" los viejos, reaparecían, echaban a los recientes y
    // éstos se volvían a contar (una impresión de 2 páginas salió 4 veces).
    const previos = [];
    for (let i = 0; i < 260; i++) previos.push({ tipo: i % 2 ? 'PRINT' : 'COPY', paginas: 1 });
    equipo({ historialPrevio: previos });
    const contados = [];
    historial.revisar((e) => contados.push(e));
    hablar();
    check('la primera lectura no cuenta los 260 trabajos previos', contados.length === 0);
    mock.imprimir({ tipo: 'PRINT', paginas: 2 });
    for (let i = 0; i < 30; i++) historial.revisar((e) => contados.push(e));
    mock.imprimir({ tipo: 'COPY', paginas: 1 });
    for (let i = 0; i < 30; i++) historial.revisar((e) => contados.push(e));
    check('en 60 lecturas cada trabajo nuevo se cuenta UNA vez', contados.length === 2
        && contados[0].paginas === 2 && contados[1].tipo === 'COPY', contados.map((e) => e.id).join(','));
    for (let i = 0; i < 400; i++) mock.imprimir({ tipo: 'PRINT', paginas: 1 });
    contados.length = 0;
    for (let i = 0; i < 5; i++) historial.revisar((e) => contados.push(e));
    check('con 400 trabajos de golpe, cada uno una vez', contados.length === 400
        && new Set(contados.map((e) => e.id)).size === 400, contados.length);
    // El estado que dejó el fallo en el equipo: 200 claves revueltas y sin suelo.
    const d = mock.getStore();
    check('la lista de ya contados no crece sin límite', store.estado && JSON.stringify(d).length < 200000);
    silenciar();
}

hablar(); console.log('· Vigía de trabajos'); silenciar();
{
    equipo();
    vigia._reiniciar();
    const escucha = vigia.iniciar();
    mock.llegaTrabajo({ id: 21, tipo: 'PRINT_NET', estado: 'JBSts_Running', usuario: 'KuboC', doc: 'hola.txt' });
    mock.llegaTrabajo({ id: 21, tipo: 'PRINT_NET', estado: 'JBSts_Running', usuario: 'KuboC', doc: 'hola.txt' });
    hablar();
    check('se registra como oyente de trabajos', escucha === true);
    const ev = vigia.ultimosEventos();
    check('anota tipo, estado y usuario del trabajo', ev.length === 1 && ev[0].tipo === 'PRINT_NET'
        && ev[0].usuario === 'KuboC', JSON.stringify(ev));
    silenciar();

    mock.llegaTrabajo({ id: 21, tipo: 'PRINT_NET', estado: 'JBSts_Finish' });
    vigia.armarCancelacion();
    mock.llegaTrabajo({ id: 21, tipo: 'PRINT_NET', estado: 'JBSts_Finish' });
    mock.llegaTrabajo({ id: 22, tipo: 'SCAN_TO_PC', estado: 'JBSts_Running' });
    hablar();
    check('un cambio de estado se anota como evento nuevo', vigia.ultimosEventos().length === 3, JSON.stringify(vigia.ultimosEventos()));
    check('armada, no cancela trabajos ya vistos ni escaneos', mock.cancelados.length === 0 && vigia.estadoCancelacion() === 'armada');
    silenciar();

    mock.llegaTrabajo({ id: 23, tipo: 'PRINT_NET', estado: 'JBSts_Ready' });
    mock.llegaTrabajo({ id: 24, tipo: 'PRINT_NET', estado: 'JBSts_Ready' });
    hablar();
    check('cancela la primera impresión nueva y se desarma', mock.cancelados.join() === '23', mock.cancelados.join());
    check('deja anotado el resultado', /#23 .*cancelJob=true/.test(vigia.estadoCancelacion()), vigia.estadoCancelacion());
    check('la lista se lee a pedido (el cancelado ya no está)', vigia.leerLista() === 3);
    silenciar();

    vigia.armarCancelacion(0);
    hablar();
    check('la cancelación armada caduca', vigia.estadoCancelacion() !== 'armada');
    silenciar();

    const sinJobs = makePedk();
    delete sinJobs.pedk.jobctl.addJobListener;
    globalThis.pedk = sinJobs.pedk;
    vigia._reiniciar();
    hablar();
    check('sin addJobListener no revienta y lo dice', vigia.iniciar() === false && /escucha no/.test(vigia.informe()[0]), vigia.informe()[0]);
    silenciar();

    // En el equipo el aviso dice "PRINT"; quizá la lista dé el tipo fino, y se anota aparte.
    equipo();
    vigia._reiniciar();
    vigia.iniciar();
    let lecturas = 0;
    const listaOriginal = mock.pedk.jobctl.getJobList;
    mock.pedk.jobctl.getJobList = () => {
        lecturas++;
        return listaOriginal().map((i) => ({ ...i, getJobType: () => 'PRINT_ENCRYPT' }));
    };
    mock.llegaTrabajo({ id: 30, tipo: 'PRINT', estado: 'JBSts_Ready' });
    mock.llegaTrabajo({ id: 30, tipo: 'PRINT', estado: 'JBSts_Running' });
    hablar();
    // 03-12-2026: leer la lista con cada trabajo coincidía con todos los cuelgues de ráfaga.
    check('un trabajo nuevo NO lee la lista del equipo (coincidía con los cuelgues)', lecturas === 0, lecturas);
    check('y la lista se sigue pudiendo leer a mano',
        vigia.leerLista() === 1 && lecturas === 1
        && vigia.ultimosEventos().some((x) => x.id === '30' && x.origen === 'lista' && x.tipo === 'PRINT_ENCRYPT'),
        JSON.stringify(vigia.ultimosEventos()));
    silenciar();
    vigia._reiniciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Guardián: sólo se imprime con usuario y PIN'); silenciar();
{
    equipo();
    vigia._reiniciar();
    vigia.iniciar();
    // Política igual que app.js: en retención con bloqueo, cancela lo normal.
    const citado = (doc) => { const s = String(doc || ''); return s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"'; };
    let ventana = false;
    vigia.guardian((e) => {
        if (String(e.tipo).indexOf('PRINT') < 0) return 'ignorar';
        if (citado(e.doc)) return 'permitir';
        if (ventana) return 'permitir';
        return 'cancelar';
    });

    mock.llegaTrabajo({ id: 1, wo: 0, tipo: 'PRINT', estado: 'JBSts_Ready', doc: '"t"' });   // seguro guardándose
    mock.llegaTrabajo({ id: 2, wo: 5, tipo: 'COPY', estado: 'JBSts_Running' });               // copia
    hablar();
    check('deja pasar el seguro que se está guardando', !mock.cancelados.includes(1));
    check('no toca las copias', !mock.cancelados.includes(2));
    silenciar();

    mock.llegaTrabajo({ id: 3, wo: 9, tipo: 'PRINT', estado: 'JBSts_Ready', doc: 'Documento sin PIN.docx' });
    hablar();
    check('cancela la impresión normal en cuanto llega', mock.cancelados.includes(3));
    silenciar();

    mock.cancelados.length = 0;
    ventana = true;   // la app acaba de liberar un documento
    mock.llegaTrabajo({ id: 4, wo: 1, tipo: 'PRINT', estado: 'JBSts_Ready', doc: 't' });
    hablar();
    check('deja pasar el documento liberado por la app', !mock.cancelados.includes(4));
    silenciar();
    // 04-12-2026: la ventana se cierra mientras el documento liberado aún imprime (largo, o
    // esperando a otro). Antes el siguiente aviso de avance lo CANCELABA a mitad.
    ventana = false;
    mock.llegaTrabajo({ id: 4, wo: 1, estado: 'JBSts_Running', paginas: 4 });
    mock.llegaTrabajo({ id: 4, wo: 1, estado: 'JBSts_Finish', paginas: 12 });
    hablar();
    check('un documento ya permitido no se cancela cuando se cierra la ventana', !mock.cancelados.includes(4),
        JSON.stringify(mock.cancelados));
    silenciar();
    // Y uno nuevo que llegue fuera de la ventana sí se cancela, como siempre.
    mock.llegaTrabajo({ id: 5, wo: 2, tipo: 'PRINT', estado: 'JBSts_Ready', doc: 'Otro sin PIN.docx' });
    hablar();
    check('lo que llega fuera de la ventana se sigue cancelando', mock.cancelados.includes(5));
    silenciar();
    vigia._reiniciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Entrada con sólo PIN'); silenciar();
{
    equipo();
    store.agregarUsuario('ana', '4321');
    store.agregarUsuario('beto', '4321');
    store.agregarUsuario('caro', '123456');
    hablar();
    check('viene apagada de fábrica', store.ajustes().soloPin === false);
    check('apagada, dos personas pueden tener el mismo PIN (como hasta ahora)', store.usuarios().length === 3);
    store.cambiarAjuste('soloPin', true);
    let r = store.agregarUsuario('dani', '12345');
    check('encendida, el PIN de una persona nueva es de ' + config.PIN_SOLO + ' dígitos', !r.ok && /4 dígitos/.test(r.error), r.error);
    r = store.agregarUsuario('dani', '4321');
    check('y no puede ser el de otra persona', !r.ok && /otra persona/.test(r.error), r.error);
    check('uno libre sí vale', store.agregarUsuario('dani', '2468').ok);
    check('el PIN solo dice quién es', store.validarPin('2468').usuario === 'dani');
    r = store.validarPin('4321');
    check('un PIN que tienen dos (de antes de encenderla) no abre la sesión de nadie', !r.ok && /repetido/.test(r.error), r.error);
    check('cambiar el PIN a uno ajeno no se deja', !store.fijarPinUsuario('dani', '4321').ok);
    check('volver a poner el suyo propio sí', store.fijarPinUsuario('dani', '2468').ok);
    check('arreglado el repetido, entra la persona correcta',
        store.fijarPinUsuario('beto', '1357').ok && store.validarPin('4321').usuario === 'ana' && store.validarPin('1357').usuario === 'beto');
    const imp = store.importarUsuarios([{ fila: 2, usuario: 'eli', pin: '9753' }, { fila: 3, usuario: 'fer', pin: '9753' }]);
    check('al importar, el segundo con el mismo PIN se rechaza', imp.creados === 1 && imp.errores.length === 1
        && /otra persona/.test(imp.errores[0].error), JSON.stringify(imp));
    store.activarUsuario('ana', false);
    check('una persona desactivada no entra', /desactivado/.test(store.validarPin('4321').error));
    store.activarUsuario('ana', true);
    const t0 = 5000000;
    for (let i = 0; i < config.INTENTOS_MAX; i++) store.validarPin('0000', t0);
    r = store.validarPin('2468', t0 + 1000);
    check('tras ' + config.INTENTOS_MAX + ' fallos espera aunque el PIN sea bueno', !r.ok && /intentos/.test(r.error), r.error);
    check('y la espera es corta (' + config.BLOQUEO_SOLO_PIN_MS / 1000 + ' s)', store.validarPin('2468', t0 + config.BLOQUEO_SOLO_PIN_MS + 1).ok);
    check('la regla que se enseña cambia con el ajuste', /distinto/.test(store.reglaPin()));
    store._recargar();
    check('el ajuste sobrevive a reiniciar la app', store.ajustes().soloPin === true);
    store.cambiarAjuste('soloPin', false);
    check('apagada, todo vuelve a ser como antes', store.agregarUsuario('gabi', '1357').ok && store.validarUsuario('gabi', '1357').ok
        && /De 4 a 8/.test(store.reglaPin()));
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Recorrido completo por el panel (modo sesión)'); silenciar();
{
    historial.detener();
    equipo({ historialPrevio: [{ paginas: 5 }, { paginas: 2 }] });
    const teclear = (texto) => texto.split('').forEach((c) => mock.pulsar(c));

    await import('./.build/app.mjs');
    hablar();
    check('arranca y dibuja el inicio', /Impresión con PIN/.test(mock.textos()), mock.textos());
    check('de fábrica el bloqueo está apagado y lo dice', /Bloqueo apagado/.test(mock.textos()));
    check('de fábrica no toca los interruptores', mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_ON');
    silenciar();

    // Se pasa por el login ANTES de ir a Ajustes, como hizo la persona en el equipo
    // (Pedk1.log, 17-09-2026). Importa el orden: el equipo no olvida los listeners, y
    // el primero registrado con un id gana para siempre. Si la pantalla de "Su
    // usuario" y la de "Nuevo usuario" comparten ids, a partir de aquí el Siguiente de
    // Ajustes ejecuta el del login y no se puede dar de alta a nadie.
    mock.pulsar('entrar');
    hablar();
    check('Entrar pide el usuario', /Su usuario/.test(mock.textos()), mock.textos());
    silenciar();
    const idsLogin = mock.botones();
    mock.pulsar('cancelar');

    mock.pulsar('ajustes');
    hablar();
    check('sin clave de Soprint no hay "¿Olvidó el PIN?"', !/Olvidó/.test(mock.textos()), mock.textos());
    silenciar();
    globalThis.__CLAVE_RESCATE__ = 'f'.repeat(64);
    mock.pulsar('volver');
    mock.pulsar('ajustes');
    hablar();
    check('con clave, el PIN de admin ofrece "¿Olvidó el PIN?"', /Olvidó el PIN/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('olvido');
    hablar();
    check('que lleva a la pantalla de Soprint con la serie', /Llame a Soprint/.test(mock.textos())
        && /CV3DV0004X/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('volver');
    hablar();
    check('y Volver regresa al PIN de admin', /PIN de administrador/.test(mock.textos()), mock.textos());
    silenciar();
    delete globalThis.__CLAVE_RESCATE__;
    teclear(config.PIN_ADMIN_FABRICA);
    mock.pulsar('OK');
    hablar();
    check('entra a Ajustes con el PIN de fábrica', /Ajustes/.test(mock.textos()) && /Usuarios/.test(mock.textos()), mock.textos());
    silenciar();

    mock.pulsar('bloqueo');
    hablar();
    check('no deja bloquear sin usuarios', /al menos un usuario/.test(mock.textos()) && mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_ON');
    silenciar();

    mock.pulsar('usuarios');
    mock.pulsar('nuevo');
    hablar();
    check('ninguna pantalla comparte ids con el login',
        mock.botones().filter((id) => idsLogin.indexOf(id) >= 0).length === 0,
        mock.botones().filter((id) => idsLogin.indexOf(id) >= 0).join(','));
    silenciar();
    teclear('ana');
    mock.pulsar('seguir');
    hablar();
    check('Siguiente pasa del nombre al PIN', /dígitos/.test(mock.textos()), mock.textos());
    silenciar();
    teclear('4321'); mock.pulsar('OK');
    teclear('4321'); mock.pulsar('OK');
    hablar();
    check('crea el usuario desde el panel', store.usuarios().some((u) => u.nombre === 'ana'), mock.textos());
    silenciar();

    mock.pulsar('volver');
    mock.pulsar('bloqueo');
    hablar();
    check('encender el bloqueo apaga la impresión de red y USB',
        mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_OFF' && mock.switches.FUNC_T_USBPORT_PRINT === 'FUNC_SW_OFF');
    silenciar();

    mock.pulsar('salir');
    hablar();
    check('el inicio dice que está bloqueado', /Equipo bloqueado/.test(mock.textos()), mock.textos());
    silenciar();

    mock.pulsar('entrar');
    teclear('ana');
    mock.pulsar('seguir');
    teclear('9999'); mock.pulsar('OK');
    hablar();
    check('PIN malo: no entra y sigue bloqueado', /incorrecto/.test(mock.textos()) && mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_OFF');
    silenciar();

    teclear('4321'); mock.pulsar('OK');
    hablar();
    check('PIN bueno: abre sesión y desbloquea', /Hola, ana/.test(mock.textos()) && mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_ON', mock.textos());
    silenciar();

    mock.imprimir({ tipo: 'PRINT', paginas: 3 });
    await esperar(config.HISTORIAL_CON_SESION_MS + 700);
    hablar();
    const c = store.contadorDe('ana');
    check('la impresión se le cuenta a ana', c.impresiones === 1 && c.paginas === 3, JSON.stringify(c));
    check('lo impreso antes de instalar no se le cuenta a nadie', store.contadores().length === 1, JSON.stringify(store.contadores()));
    check('la pantalla de la sesión lo muestra', /1 impresión\(es\), 3 pág\./.test(mock.textos()), mock.textos());
    silenciar();

    // El registro del equipo puede aflorar trabajos viejos (número más bajo): no se cuentan.
    mock.imprimir({ tipo: 'PRINT', paginas: 9, id: 5 });
    await esperar(config.HISTORIAL_CON_SESION_MS + 700);
    hablar();
    check('no cuenta trabajos viejos que afloran al activar el registro', store.contadorDe('ana').paginas === 3, JSON.stringify(store.contadorDe('ana')));
    silenciar();

    // Un escaneo o una copia cancelados sin una hoja no son un trabajo hecho (05-10-2026).
    mock.imprimir({ tipo: 'SCAN', paginas: 0, estado: 'CANCELLED' });
    mock.imprimir({ tipo: 'COPY', paginas: 0, estado: 'CANCELLED' });
    await esperar(config.HISTORIAL_CON_SESION_MS + 700);
    hablar();
    check('un escaneo o una copia cancelados sin hojas no se cuentan',
        store.contadorDe('ana').escaneos === 0 && store.contadorDe('ana').copias === 0, JSON.stringify(store.contadorDe('ana')));
    silenciar();

    // COPIA A DOBLE CARA (medido el 30-11-2026): el historial da 0 páginas; lo copiado
    // llega en los avisos del trabajo (c_pages sube y vuelve a 0 al terminar).
    mock.llegaTrabajo({ id: 71, tipo: 'COPY_NORMAL', estado: 'JBSts_Ready', copias: 1, caras: 'DOUBLE_TO_DOUBLE' });
    mock.llegaTrabajo({ id: 71, estado: 'JBSts_Running', copiadas: 2 });
    mock.llegaTrabajo({ id: 71, estado: 'JBSts_Finish', copiadas: 0, caras: '' });
    mock.imprimir({ tipo: 'COPY', paginas: 0 });
    await esperar(config.HISTORIAL_CON_SESION_MS + 700);
    hablar();
    check('una copia a doble cara (historial con 0 pág.) se cuenta: 2 caras = 1 hoja',
        store.contadorDe('ana').copias === 1 && store.contadorDe('ana').paginasCopia === 1,
        JSON.stringify(store.contadorDe('ana')));
    silenciar();
    // Una copia normal sigue contando lo del historial y no deja nada en la cola.
    mock.llegaTrabajo({ id: 72, tipo: 'COPY_NORMAL', estado: 'JBSts_Ready', copias: 1, caras: 'SINGLE_TO_SINGLE' });
    mock.llegaTrabajo({ id: 72, estado: 'JBSts_Running', copiadas: 1 });
    mock.llegaTrabajo({ id: 72, estado: 'JBSts_Finish', copiadas: 0 });
    mock.imprimir({ tipo: 'COPY', paginas: 1 });
    await esperar(config.HISTORIAL_CON_SESION_MS + 700);
    hablar();
    check('una copia a una cara cuenta lo del historial', store.contadorDe('ana').copias === 2
        && store.contadorDe('ana').paginasCopia === 2, JSON.stringify(store.contadorDe('ana')));
    silenciar();

    mock.imprimir({ tipo: 'PRINT', paginas: 2 });
    mock.pulsar('terminar');
    hablar();
    check('lo que ya terminó al pulsar Terminar se cuenta sin esperar', store.contadorDe('ana').paginas === 5, JSON.stringify(store.contadorDe('ana')));
    check('Terminar vuelve a bloquear', mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_OFF');
    check('y vuelve al inicio', /Hasta luego, ana/.test(mock.textos()), mock.textos());
    silenciar();

    mock.pulsar('ajustes');
    teclear(config.PIN_ADMIN_FABRICA); mock.pulsar('OK');
    mock.pulsar('contadores');
    hablar();
    check('Ajustes > Contadores muestra lo de ana', /ana/.test(mock.textos()) && /2 imp\. 5 pág\./.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('volver');
    mock.pulsar('diag');
    hablar();
    check('el diagnóstico se dibuja y lee los interruptores', /NET_PRINT: FUNC_SW_OFF/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('trabajos');
    mock.llegaTrabajo({ id: 90, tipo: 'PRINT_NET', estado: 'JBSts_Running', usuario: 'ric' });
    hablar();
    check('la pantalla Trabajos muestra lo que llega', /Trabajos que llegan/.test(mock.textos()) && /#90 PRINT_NET Running 0\/0p ric/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('cancelar');
    mock.llegaTrabajo({ id: 91, tipo: 'PRINT_NET', estado: 'JBSts_Ready' });
    hablar();
    check('desde el panel se prueba la cancelación', mock.cancelados.includes(91) && /Cancelación: #91/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('volver');
    hablar();
    check('Volver regresa al diagnóstico', /Diagnóstico \| Consumibles/.test(mock.textos()), mock.textos());
    silenciar();
    const antesExplorar = consola.length;
    mock.pulsar('explorar');
    hablar();
    check('Explorar SDK resume en el panel', /Globales: \d+/.test(mock.textos()) && /EncryptJobPrint: undefined/.test(mock.textos()), mock.textos());
    check('y vuelca el detalle al log', consola.slice(antesExplorar).some((l) => /^\[explorar\] pedk: /.test(l)));
    silenciar();
    mock.pulsar('medir');
    hablar();
    check('Copia/Esc mide desde el panel', /jobs\.copy: NO existe/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('volver');
    mock.pulsar('abrir');
    hablar();
    check('"Desbloquear equipo" abre todo y apaga el bloqueo',
        !store.ajustes().bloqueoActivo && Object.values(mock.switches).every((v) => v === 'FUNC_SW_ON'));
    silenciar();

    // IMPRESIÓN CONTADA POR PC (02-12-2026): la impresión segura cuelga la impresora en
    // ráfagas, así que se imprime normal y se cuenta por el nombre de la PC que trae el
    // historial ("ptDESKTOP-PKLEIH9", medido en tres PCs). Copia, escaneo y USB, con PIN.
    {
        const acc = await import('./.build/acciones.mjs');
        const copiaAntes = store.ajustes().bloquearCopia;
        store.agregarUsuario('pbecerra', '5555');
        acc.fijarBloqueo(true);
        acc.fijarBloqueoCopia(true);
        const r = acc.fijarImpresionPorPc(true);
        hablar();
        check('por PC: la red queda abierta y el USB y la copia cerrados',
            r.ok && mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_ON' && mock.switches.FUNC_T_USBPORT_PRINT === 'FUNC_SW_OFF'
            && mock.switches.FUNC_T_COPY === 'FUNC_SW_OFF', JSON.stringify(mock.switches) + ' ' + r.texto);
        check('el nombre de la PC se guarda sin el "pt" del driver',
            store.asignarPc('ptDESKTOP-PKLEIH9', 'pbecerra').pc === 'DESKTOP-PKLEIH9' && store.usuarioDePc('ptdesktop-pkleih9') === 'pbecerra');
        check('no se asigna una PC a un usuario que no existe', !store.asignarPc('PC-X', 'nadie').ok);
        silenciar();
        sesion.abrir('ana', '4321');   // ana está haciendo copias con su sesión abierta
        const antes = (q) => store.contadorDe(q);
        const [a0, p0, s0] = [antes('ana'), antes('pbecerra'), antes(store.SIN_SESION)];
        mock.imprimir({ tipo: 'PRINT', paginas: 2, host: 'ptDESKTOP-PKLEIH9' });
        mock.imprimir({ tipo: 'PRINT', paginas: 1, host: 'ptDESKTOP-0EJLGKE' });
        mock.imprimir({ tipo: 'PRINT', paginas: 4 });          // sin PC: USB o panel
        mock.imprimir({ tipo: 'COPY', paginas: 3 });
        await esperar(config.HISTORIAL_CON_SESION_MS + 700);
        const [a1, p1, s1] = [antes('ana'), antes('pbecerra'), antes(store.SIN_SESION)];
        hablar();
        check('lo de una PC asignada se le cuenta a su dueño aunque otro tenga la sesión',
            p1.impresiones - p0.impresiones === 1 && p1.paginas - p0.paginas === 2, JSON.stringify(p1));
        check('lo de una PC sin asignar va a "sin sesión", no a quien está dentro',
            s1.impresiones - s0.impresiones === 1 && s1.paginas - s0.paginas === 1, JSON.stringify(s1));
        check('lo que no trae PC (USB, panel) y la copia son de quien tiene la sesión',
            a1.impresiones - a0.impresiones === 1 && a1.paginas - a0.paginas === 4 && a1.copias - a0.copias === 1, JSON.stringify(a1));
        check('la PC sin asignar aparece la primera para asignarla',
            store.pcs()[0].pc === 'DESKTOP-0EJLGKE' && store.pcs()[0].usuario === null && store.pcs()[0].veces === 1,
            JSON.stringify(store.pcs()));
        silenciar();
        sesion.cerrar('prueba');
        hablar();
        check('al cerrar la sesión la red sigue abierta y la copia y el USB vuelven a cerrarse',
            mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_ON' && mock.switches.FUNC_T_USBPORT_PRINT === 'FUNC_SW_OFF'
            && mock.switches.FUNC_T_COPY === 'FUNC_SW_OFF', JSON.stringify(mock.switches));
        silenciar();
        acc.fijarImpresionPorPc(false);
        hablar();
        check('quitar "por PC" vuelve a pedir PIN para imprimir desde PC',
            mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_OFF' && !store.impresionPorPc());
        silenciar();
        // Sin "por PC", lo de una PC asignada vuelve a ser de quien tenga la sesión.
        sesion.abrir('ana', '4321');
        const a2 = antes('ana');
        mock.imprimir({ tipo: 'PRINT', paginas: 1, host: 'ptDESKTOP-PKLEIH9' });
        await esperar(config.HISTORIAL_CON_SESION_MS + 700);
        sesion.cerrar('prueba');
        hablar();
        check('sin "por PC" se cuenta como siempre, a quien tiene la sesión', antes('ana').paginas - a2.paginas === 1);
        silenciar();
        acc.desbloquearTodo();
        store.cambiarAjuste('bloquearCopia', copiaAntes);
    }

    // Modo retención de punta a punta: una sola identificación, en la app.
    // La persona se valida con su usuario y PIN de la app; en el driver puso ese usuario
    // como Nombre y ese PIN como Contraseña, desde la cuenta de Windows "KuboC".
    equipo({ retencion: { KuboC: [] } });
    vigia._reengancharse();   // los avisos de trabajos los da este equipo nuevo
    store.agregarUsuario('ric', '1234');
    store.agregarUsuario('otro', '9999');
    mock.pulsar('modo');
    hablar();
    check('Ajustes pasa a modo retención', store.ajustes().modo === 'retencion', mock.textos());
    silenciar();
    // Llegan los documentos del PC; al guardarse cada uno se aprende desde qué dueño viene.
    mock.llegaSeguro('KuboC', 'ric', '1234');
    await esperar(config.SEGURO_GUARDADO_MS + 200);
    mock.llegaSeguro('Sala', 'otro', '9999');
    await esperar(config.SEGURO_GUARDADO_MS + 200);
    mock.llegaSeguro('KuboC', 'ric', '1234', 'ric_1');
    await esperar(config.SEGURO_GUARDADO_MS + 200);
    hablar();
    const listas = store.estadoRetencion().listas;
    const items = (c) => (listas[c] ? listas[c].docs.map((x) => x.item).join() : '');
    check('al llegar cada documento seguro se apunta al final de la lista de su cajón',
        items('KuboC') === 'ric,ric_1' && items('Sala') === 'otro', JSON.stringify(listas));
    silenciar();
    mock.pulsar('salir');
    mock.pulsar('entrar');
    teclear('ric');
    mock.pulsar('seguir');
    teclear('0000'); mock.pulsar('OK');
    hablar();
    check('PIN malo: no entra', /incorrecto/.test(mock.textos()) && !sesion.activa(), mock.textos());
    silenciar();
    teclear('1234'); mock.pulsar('OK');
    hablar();
    check('validado en la máquina, lista SUS documentos retenidos', /ric · 2 documento/.test(mock.textos())
        && /Documento 2/.test(mock.textos()) && !/otro/.test(mock.textos()), mock.textos());
    check('y la sesión queda a nombre de la persona, no de Windows', sesion.usuario() === 'ric', sesion.usuario());
    silenciar();
    mock.pulsar('r1');
    hablar();
    check('Imprimir libera ese documento', mock.liberados.join() === 'ric_1' && /Imprimiendo/.test(mock.textos()), mock.textos());
    silenciar();
    await esperar(config.RETENCION_RELEER_MS + 300);
    hablar();
    check('y la lista se vuelve a pedir sola', /ric · 1 documento/.test(mock.textos()) && !/No se confirmó/.test(mock.textos()), mock.textos());
    check('en retención también hay botón para salir a la impresora', /Menú del equipo/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('terminar');

    // EL CUELGUE DEL 01-12-2026: con alguien dentro llegó un documento de pvivar desde otra
    // cuenta de Windows, pulsó Actualizar y la app preguntó a ese dueño con SU PIN.
    store.agregarUsuario('pvivar', '2468');
    mock.pulsar('entrar');
    teclear('ric');
    mock.pulsar('seguir');
    teclear('1234'); mock.pulsar('OK');
    mock.llegaSeguro('auxiliar', 'pvivar', '2468');
    await esperar(config.SEGURO_GUARDADO_MS + 200);
    mock.pulsar('actualizar');
    hablar();
    check('Actualizar con un documento de otra persona en otra cuenta: no pregunta con mi PIN',
        mock.colgados.length === 0 && /ric · 1 documento/.test(mock.textos()), mock.colgados.join() + ' ' + mock.textos());
    silenciar();
    mock.pulsar('terminar');
    mock.pulsar('entrar');
    teclear('pvivar');
    mock.pulsar('seguir');
    teclear('2468'); mock.pulsar('OK');
    hablar();
    check('y su dueño sí ve el documento', /pvivar · 1 documento/.test(mock.textos()) && mock.colgados.length === 0,
        mock.textos());
    silenciar();
    mock.pulsar('terminar');

    // PC COMPARTIDA (lo que colgaba el equipo el 01-12-2026): luis manda desde KuboC, donde
    // aún hay uno de ric. Con la lista propia cada uno ve lo suyo y lo imprime sin colgar.
    store.agregarUsuario('luis', '1357');
    store.agregarUsuario('marta', '8642');
    // luis ya había impreso desde KuboC (su cajón de siempre).
    store.estadoRetencion().habitual.luis = 'KuboC';
    mock.llegaSeguro('KuboC', 'luis', '1357');
    await esperar(config.SEGURO_GUARDADO_MS + 200);
    mock.pulsar('entrar');
    teclear('ric');
    mock.pulsar('seguir');
    teclear('1234'); mock.pulsar('OK');
    hablar();
    check('cajón mezclado: ric ve sólo lo suyo', mock.colgados.length === 0 && /ric · 1 documento/.test(mock.textos()),
        mock.colgados.join() + ' ' + mock.textos());
    silenciar();
    mock.pulsar('terminar');
    mock.pulsar('entrar');
    teclear('luis');
    mock.pulsar('seguir');
    teclear('1357'); mock.pulsar('OK');
    hablar();
    check('y luis ve el suyo', mock.colgados.length === 0 && /luis · 1 documento/.test(mock.textos()), mock.textos());
    silenciar();
    const antesLuis = mock.liberados.length;
    mock.pulsar('r0');
    await esperar(config.RETENCION_RELEER_MS + 300);
    hablar();
    check('luis imprime el suyo del cajón mezclado, sin colgar', mock.liberados.slice(antesLuis).join() === 'luis'
        && mock.colgados.length === 0 && !/No se confirmó/.test(mock.textos()) && /luis · 0 documento/.test(mock.textos()),
        mock.liberados.join() + ' ' + mock.textos());
    silenciar();
    mock.pulsar('terminar');

    // 04-12-2026: otra persona tiene un documento largo imprimiéndose (avisos de avance) y luis
    // libera el suyo. Antes, el aviso de avance del otro "confirmaba" lo de luis con otro nombre
    // → su cajón se cerraba ("Reinicie la impresora y vuelva a enviar").
    {
        mock.llegaTrabajo({ id: 300, tipo: 'PRINT', estado: 'JBSts_Running', doc: 'marta' });   // ya imprimiéndose
        mock.llegaSeguro('KuboC', 'luis', '1357', 'luis');
        await esperar(config.SEGURO_GUARDADO_MS + 200);
        const Base = Object.getPrototypeOf(mock.pedk.jobs.print.EncryptJobPrint.prototype);
        const original = Base.EncryPrint_start;
        Base.EncryPrint_start = function (...a) {
            mock.llegaTrabajo({ id: 300, estado: 'JBSts_Running', doc: 'marta', paginas: 7 });   // avance del otro
            return original.apply(this, a);
        };
        mock.pulsar('entrar');
        teclear('luis');
        mock.pulsar('seguir');
        teclear('1357'); mock.pulsar('OK');
        const antes = mock.liberados.length;
        mock.pulsar('r0');
        await esperar(config.RETENCION_RELEER_MS + 300);
        Base.EncryPrint_start = original;
        hablar();
        check('el avance de otro trabajo no hace creer que salió otro documento: el cajón sigue abierto',
            mock.liberados.slice(antes).join() === 'luis' && store.estadoRetencion().listas.KuboC
            && store.estadoRetencion().listas.KuboC.cola !== true && !/no se pueden abrir/i.test(mock.textos()),
            JSON.stringify(store.estadoRetencion().listas.KuboC) + ' ' + mock.textos());
        silenciar();
        mock.pulsar('terminar');
    }

    // marta nunca imprimió y hay varios cajones con documentos: no se sabe a cuál fue.
    mock.llegaSeguro('KuboC', 'marta', '8642');
    await esperar(config.SEGURO_GUARDADO_MS + 200);
    mock.pulsar('entrar');
    teclear('marta');
    mock.pulsar('seguir');
    teclear('8642'); mock.pulsar('OK');
    hablar();
    check('llegada dudosa (varios cajones, primera vez): no se enseña, se explica y no cuelga', mock.colgados.length === 0
        && /marta · 0 documento/.test(mock.textos()) && /no se pueden abrir/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('terminar');
    // Retención con "Copia: con PIN": al entrar se abre la copia y hay "Ir a copiar".
    equipo({ retencion: { KuboC: [{ doc: 'ric', pin: '1234' }] } });
    store.agregarUsuario('ric', '1234');
    retencion._apuntar('KuboC', 'ric', 1);
    store.cambiarAjuste('modo', 'retencion');
    store.cambiarAjuste('bloquearCopia', true);
    (await import('./.build/acciones.mjs')).fijarBloqueo(true);
    hablar();
    check('retención + copia con PIN: sin nadie dentro la copia está cerrada',
        store.ajustes().bloqueoActivo && mock.switches.FUNC_T_COPY === 'FUNC_SW_OFF' && mock.switches.FUNC_T_NET_PRINT === 'FUNC_SW_ON',
        JSON.stringify(mock.switches));
    silenciar();
    mock.pulsar('entrar');
    teclear('ric');
    mock.pulsar('seguir');
    teclear('1234'); mock.pulsar('OK');
    hablar();
    check('al entrar se abre la copia y aparece "Ir a copiar"', mock.switches.FUNC_T_COPY === 'FUNC_SW_ON'
        && /Ir a copiar/.test(mock.textos()), mock.textos() + ' ' + JSON.stringify(mock.switches));
    let alMenu = 0;
    const onBackReal = globalThis.process.on_back;
    globalThis.process.on_back = () => { alMenu++; };
    mock.pulsar('Ir a copiar');
    globalThis.process.on_back = onBackReal;
    check('"Ir a copiar" sale al menú de la impresora sin cerrar la sesión', alMenu === 1 && sesion.activa());
    // Lo que antes la traía al frente a los pocos segundos: repintados, reloj, la copia contada.
    const router = await import('./.build/router.mjs');
    const dibujosAntes = mock.dibujos();
    // Todo dibujo pasa por el router: repintado periódico, reloj de la sesión y copia contada.
    router.repintar();
    await esperar(config.REPINTADO_MS + 300);
    check('mientras copia, la app NO se dibuja (no le quita la pantalla)', mock.dibujos() === dibujosAntes,
        (mock.dibujos() - dibujosAntes) + ' dibujos');
    globalThis.process.on_front();
    check('al volver a la app se dibuja su pantalla', mock.dibujos() > dibujosAntes && /Ir a copiar/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('terminar');
    hablar();
    check('al terminar la copia se vuelve a cerrar', mock.switches.FUNC_T_COPY === 'FUNC_SW_OFF', JSON.stringify(mock.switches));
    silenciar();
    historial.detener();

    // Entrada con sólo PIN: la persona no escribe su usuario, el PIN dice quién es.
    equipo({ retencion: { KuboC: [{ doc: 'ric', pin: '1234' }], Sala: [{ doc: 'eva', pin: '5678' }] } });
    store.agregarUsuario('ric', '1234');
    store.agregarUsuario('eva', '5678');
    retencion._apuntar('KuboC', 'ric', 1);
    retencion._apuntar('Sala', 'eva', 1);
    store.cambiarAjuste('modo', 'retencion');
    (await import('./.build/acciones.mjs')).fijarSoloPin(true);
    mock.pulsar('entrar');
    hablar();
    check('sólo PIN: Entrar pide el PIN directamente', /Marque su PIN/.test(mock.textos()) && !/Su usuario/.test(mock.textos()), mock.textos());
    silenciar();
    teclear('0000');
    hablar();
    check('un PIN que no es de nadie no entra', /PIN incorrecto/.test(mock.textos()) && !sesion.activa(), mock.textos());
    silenciar();
    teclear('5678');
    hablar();
    check('al marcar el 4º dígito entra solo, como la dueña del PIN', sesion.activa() && sesion.usuario() === 'eva'
        && /eva · 1 documento/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('terminar');
    mock.pulsar('entrar');
    mock.pulsar('volver');
    hablar();
    check('Volver lleva al inicio, que explica la entrada', /Entrar y marque su PIN/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('ajustes');
    teclear(config.PIN_ADMIN_FABRICA);
    hablar();
    check('el PIN de admin NO entra solo a los 4 dígitos: espera a OK', /PIN de administrador/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('OK');
    hablar();
    check('Ajustes enseña la entrada actual', /Entrada: sólo PIN/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('entrada');
    hablar();
    check('y el botón la vuelve a usuario y PIN', !store.ajustes().soloPin && /Entrada: usuario\+PIN/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('salir');

    // Mismo panel, otro equipo: uno que acepta la orden y no bloquea.
    const { abrirAjustes } = await import('./.build/ajustes.mjs');
    equipo({ ignora: ['FUNC_T_NET_PRINT'] });
    store.agregarUsuario('ana', '4321');
    abrirAjustes(() => {});
    mock.pulsar('bloqueo');
    hablar();
    check('si el equipo no bloquea, lo dice y deja el bloqueo apagado',
        /No se pudo bloquear/.test(mock.textos()) && !store.ajustes().bloqueoActivo, mock.textos());
}

hablar(); console.log('· Panel web servido por la impresora'); silenciar();
{
    const web = await import('./.build/web.mjs');
    equipo();
    web._reiniciar();
    store.agregarUsuario('ana', '4321');
    const r = web.instalar();
    const BASE = '/pedk/app_notify/' + config.WEB_APP;
    // La forma de la petición no está documentada: se prueba con {url, method, body} en texto.
    const pedir = (ruta, metodo, cuerpo) => mock.pedk.net.http.receiveData(
        { url: BASE + ruta, method: metodo || 'GET', body: cuerpo || '' });
    const token = (html) => (/(?:name="s" value="|[?]s=)([0-9a-f]+)/.exec(html) || [])[1];
    // La lista la pinta el navegador: se ejecuta lista.js con un DOM mínimo y se leen las filas.
    /** Lo que pinta contadores.js: [{nombre, detalle, celdas, clase}]. */
    const verContadores = async (tok) => {
        const el = (tag) => ({ tag, children: [], textContent: '', className: '', attrs: {},
            appendChild(c) { this.children.push(c); return c; }, getAttribute(k) { return this.attrs[k]; } });
        const T = el('table');
        T.attrs['data-s'] = tok;
        let mayor = 0;
        const ctx = {
            document: { getElementById: () => T, createElement: el },
            fetch: (url) => {
                const [ruta, q] = url.split('?');
                const b = pedir('/' + ruta, 'GET', q).body;
                mayor = Math.max(mayor, web.bytesUtf8(b));
                return Promise.resolve({ text: () => Promise.resolve(b) });
            },
        };
        new Function(...Object.keys(ctx), pedir('/contadores.js').body)(...Object.values(ctx));
        await esperar(30);
        const filas = T.children.filter((r) => r.tag === 'tr' && r.children.length === 5 && r.children[0].tag === 'td').map((r) => ({
            nombre: r.children[0].children[0].textContent,
            detalle: (r.children[0].children[2] || {}).textContent || '',
            celdas: r.children.slice(1).map((c) => (c.children[0] || c).textContent),
            clase: r.className,
        }));
        const cab = T.children.filter((r) => r.tag === 'tr' && r.children[0] && r.children[0].tag === 'th')[0];
        return { filas, mayor, texto: T.textContent, cabecera: cab ? cab.children.map((c) => c.textContent).join('|') : '' };
    };
    /** Una copia con `n` personas del tamaño de las reales (nombre, contadores). */
    const copiaDe = (n) => {
        const usuarios = [];
        const contadores = {};
        for (let i = 0; i < n; i++) {
            const nombre = 'usuario.' + String(i).padStart(5, '0');
            usuarios.push({ nombre, huella: (0x10000000 + i * 7919).toString(16) + (0x20000000 + i * 104729).toString(16),
                activo: true, creado: '2026-09-21T12:00:00.000Z',
                nombreCompleto: 'Nombre Segundo Apellido Apellido ' + i });
            contadores[nombre] = { impresiones: 120 + i, paginas: 1500 + i, copias: 30, paginasCopia: 400 };
        }
        return { formato: 1, app: config.WEB_APP, usuarios, contadores, registro: [],
            ajustes: { modo: 'retencion', bloqueoActivo: true, bloquearCopia: true, bloquearEscaneo: true, minutosSesion: 3, huellaAdmin: null } };
    };
    let listaJs = null;   // se lee una vez: una prueba baja el tope y el script ya no cabría
    const verLista = async (tok) => {
        const el = (tag) => ({ tag, children: [], textContent: '', className: '', attrs: {},
            appendChild(c) { this.children.push(c); return c; }, getAttribute(k) { return this.attrs[k]; } });
        const T = el('table');
        T.attrs['data-s'] = tok;
        let partes = 0;
        let mayor = 0;
        const ctx = {
            document: { getElementById: () => T, createElement: el },
            fetch: (url) => {
                partes++;
                const [ruta, q] = url.split('?');
                const b = pedir('/' + ruta, 'GET', q).body;
                mayor = Math.max(mayor, web.bytesUtf8(b));
                return Promise.resolve({ text: () => Promise.resolve(b) });
            },
        };
        listaJs = listaJs || pedir('/lista.js').body;
        new Function(...Object.keys(ctx), listaJs)(...Object.values(ctx));
        await esperar(30);
        const filas = T.children.filter((r) => r.tag === 'tr' && r.children.length === 3 && r.children[0].tag === 'td').map((r) => ({
            nombre: r.children[0].children[0].textContent,
            completo: (r.children[0].children[2] || {}).textContent || '',
            estado: (r.children[1].children[0] || r.children[1]).textContent,
            botones: r.children[2].children.map((b) => b.value + '=' + b.textContent),
            clase: r.className,
        }));
        return { filas, partes, mayor, texto: T.textContent };
    };
    hablar();
    check('se engancha a receiveData', r.ok, r.motivo);

    let resp = pedir('');
    check('sin sesión enseña el login', resp.code === 200 && /PIN de administrador/.test(resp.body) && !/ana/.test(resp.body));
    check('lee ruta, método y campos de url y cuerpo',
        JSON.stringify(web.leerPeticion({ url: 'http://1.2.3.4' + BASE + '/usuarios/alta/?s=abc', method: 'post', body: 'nombre=Pe%C3%B1a+x&pin=12' }))
        === JSON.stringify({ ruta: '/usuarios/alta', metodo: 'POST', datos: { s: 'abc', nombre: 'Peña x', pin: '12' } }));
    check('entiende acentos en Latin-1 además de UTF-8',
        web.leerPeticion({ url: BASE, body: 'a=Jos%E9+P%E9rez+%D1u&b=Jos%C3%A9' }).datos.a === 'José Pérez Ñu'
        && web.leerPeticion({ url: BASE, body: 'b=Jos%C3%A9' }).datos.b === 'José');
    check('acepta el cuerpo como RequestBody o JSON',
        web.leerPeticion({ url: BASE, body: { data: { pin: 1 } } }).datos.pin === '1'
        && web.leerPeticion({ url: BASE, body: '{"pin":"2"}' }).datos.pin === '2');

    resp = pedir('/entrar', 'POST', 'pin=9999');
    check('PIN de administrador malo no entra', /PIN incorrecto/.test(resp.body) && !token(resp.body));
    resp = pedir('/usuarios', 'GET', 's=inventado');
    check('un token inventado no vale', /caducó/.test(resp.body) && !/ana/.test(resp.body));

    resp = pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA);
    const s = token(resp.body);
    check('el PIN de administrador abre la sesión y lista usuarios', !!s && /Usuarios \(1\)/.test(resp.body)
        && (await verLista(s)).filas.some((f) => f.nombre === 'ana'));
    check('avisa de que el PIN de admin es el de fábrica', /de fábrica/.test(resp.body));
    check('nunca muestra PIN ni huellas', !/4321/.test(resp.body) && !resp.body.includes(store.huella('ana', '4321')));

    resp = pedir('/alta', 'POST', 's=' + s + '&nombre=Beto&pin=5678');
    check('da de alta desde la web', /beto dado de alta/.test(resp.body) && store.validarUsuario('beto', '5678').ok);
    resp = pedir('/alta', 'POST', 's=' + s + '&nombre=beto&pin=1111');
    check('no admite repetidos', /ya existe/.test(resp.body));
    pedir('/alta', 'GET', 's=' + s + '&nombre=cid&pin=1111');
    check('por GET no cambia nada', !store.usuarios().some((u) => u.nombre === 'cid'));
    pedir('/cambiar', 'GET', 's=' + s + '&nombre=beto&a=borrar');
    check('ni borra', store.usuarios().some((u) => u.nombre === 'beto'));

    resp = pedir('/cambiar', 'POST', 's=' + s + '&nombre=beto&a=pin&pin=12');
    check('rechaza un PIN corto', /dígitos/.test(resp.body) && store.validarUsuario('beto', '5678').ok);
    resp = pedir('/cambiar', 'POST', 's=' + s + '&nombre=beto&a=pin&pin=2468');
    check('cambia el PIN', /cambiado/.test(resp.body) && store.validarUsuario('beto', '2468').ok);

    pedir('/cambiar', 'POST', 's=' + s + '&nombre=beto&a=desactivar');
    check('desactiva', !store.validarUsuario('beto', '2468').ok);
    pedir('/cambiar', 'POST', 's=' + s + '&nombre=beto&a=activar');
    check('y vuelve a activar', store.validarUsuario('beto', '2468').ok);

    resp = pedir('/cambiar', 'POST', 's=' + s + '&nombre=beto&a=borrar');
    check('borra', /beto borrado/.test(resp.body) && !store.usuarios().some((u) => u.nombre === 'beto'));

    // Acciones visibles en cada fila de la lista.
    store.agregarUsuario('lola', '1357', { nombreCompleto: 'Lola Martínez' });
    let lola = (await verLista(s)).filas.filter((f) => f.nombre === 'lola')[0];
    check('cada fila tiene Editar, Desactivar y Borrar a la vista', lola && lola.completo === 'Lola Martínez'
        && lola.botones.join('|') === 'e lola=Editar|d lola=Desactivar|b lola=Borrar', JSON.stringify(lola));
    resp = pedir('/lista', 'POST', 's=' + s + '&x=d+lola');
    lola = (await verLista(s)).filas.filter((f) => f.nombre === 'lola')[0];
    check('desactivar desde la lista', !store.validarUsuario('lola', '1357').ok && /lola desactivado/.test(resp.body)
        && lola.estado === 'desactivado' && lola.clase === 'inactivo' && lola.botones[1] === 'a lola=Activar');
    check('Editar abre la ficha', /Cambiar PIN/.test(pedir('/lista', 'POST', 's=' + s + '&x=e+lola').body));
    pedir('/lista', 'POST', 's=' + s + '&x=a+lola');
    check('activar desde la lista', store.validarUsuario('lola', '1357').ok);
    pedir('/lista', 'GET', 's=' + s + '&x=b+lola');
    check('por GET la lista no borra', store.usuarios().some((u) => u.nombre === 'lola'));
    resp = pedir('/lista', 'POST', 's=' + s + '&x=b+lola');
    check('borrar desde la lista', !store.usuarios().some((u) => u.nombre === 'lola') && /lola borrado/.test(resp.body));
    check('sobre alguien que no existe lo dice', /No existe/.test(pedir('/lista', 'POST', 's=' + s + '&x=d+nadie').body));
    check('sin sesión la lista no hace nada', (() => {
        store.agregarUsuario('lola', '1357');
        pedir('/lista', 'POST', 'x=b+lola');
        return store.usuarios().some((u) => u.nombre === 'lola');
    })());
    store.quitarUsuario('lola');

    resp = pedir('/alta', 'POST', 's=' + s + '&nombre=' + encodeURIComponent('<script>') + '&pin=1234');
    check('escapa lo que pinta', !/<script>/.test(resp.body), resp.body.slice(0, 200));

    resp = pedir('/salir', 'POST', 's=' + s);
    check('salir cierra la sesión', /Sesión cerrada/.test(resp.body) && /caducó/.test(pedir('/usuarios', 'GET', 's=' + s).body));

    const t0 = Date.now();
    const p = (pin) => web.atenderRuta({ ruta: '/entrar', metodo: 'POST', datos: { pin } }, t0);
    for (let i = 0; i < config.INTENTOS_MAX; i++) p('0000');
    check('frena tras varios PIN malos, aunque luego acierte', /Demasiados intentos/.test(p(config.PIN_ADMIN_FABRICA).cuerpo));
    store.olvidarFallos('#web-admin');

    const s2 = token(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body);
    const tarde = Date.now() + config.WEB_SESION_MS + 1000;
    check('la sesión caduca sin uso',
        /caducó/.test(web.atenderRuta({ ruta: '/usuarios', metodo: 'GET', datos: { s: s2 } }, tarde).cuerpo));

    // El firmware se cuelga con respuestas grandes: con mucha gente, nada puede pasar del tope.
    const s3 = token(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body);
    for (let i = 0; i < 60; i++) store.agregarUsuario('persona.larga.' + String(i).padStart(3, '0'), '1234');
    const vista = await verLista(s3);
    check('con 60 usuarios la página y los datos caben en el tope', vista.mayor <= config.WEB_MAX_BYTES
        && web.bytesUtf8(pedir('/usuarios', 'GET', 's=' + s3).body) <= config.WEB_MAX_BYTES, vista.mayor);
    check('y salen TODOS en una sola página', vista.filas.length === store.usuarios().length,
        vista.filas.length + ' de ' + store.usuarios().length);
    const topeReal = config.WEB_MAX_BYTES;
    config.WEB_MAX_BYTES = 400;
    const troceada = await verLista(s3);
    config.WEB_MAX_BYTES = topeReal;
    check('si los datos no caben de una vez, se piden por partes y no se pierde nadie',
        troceada.partes > 3 && troceada.filas.length === store.usuarios().length, troceada.partes + ' partes, ' + troceada.filas.length);
    check('sin sesión la lista no enseña a nadie', /caducó/.test((await verLista('inventado')).texto));
    const ficha = pedir('/usuario', 'GET', 's=' + s3 + '&n=persona.larga.007').body;
    check('la ficha de un usuario trae sus acciones y cabe',
        /Cambiar PIN/.test(ficha) && /Desactivar/.test(ficha) && /Borrar/.test(ficha)
        && web.bytesUtf8(ficha) <= config.WEB_MAX_BYTES, web.bytesUtf8(ficha));
    check('el estilo va aparte', /text\/css/.test(pedir('/estilo.css').headers.v));
    check('cuenta bytes UTF-8, no caracteres', web.bytesUtf8('añ€') === 6);
    check('una respuesta que no cabe se sustituye por un aviso corto',
        /no cabe/.test(pedir('/eco', 'GET', 'x=' + 'a'.repeat(0)).body) === false
        && (() => { const o = config.WEB_MAX_BYTES; config.WEB_MAX_BYTES = 100;
            const b = pedir('/entrar', 'POST', 'pin=0').body; config.WEB_MAX_BYTES = o; return /no cabe/.test(b); })());
    check('/tam mide el tope a propósito', pedir('/tam', 'GET', 'n=5000').body.length === 5000);

    // Contadores: 60 personas con trabajos, más lo que se imprimió sin identificarse.
    store.usuarios().forEach((u, i) => store.contar(u.nombre, { tipo: i % 3 ? 'PRINT' : 'COPY', paginas: i + 1 }));
    store.contar(store.SIN_SESION, { tipo: 'PRINT', paginas: 7 });
    const vc = await verContadores(s3);
    check('contadores: la página y los datos caben en el tope', vc.mayor <= config.WEB_MAX_BYTES
        && web.bytesUtf8(pedir('/contadores', 'GET', 's=' + s3).body) <= config.WEB_MAX_BYTES, vc.mayor);
    check('contadores: salen TODOS en una sola página', vc.filas.length === store.contadoresDeTodos().length,
        vc.filas.length + ' de ' + store.contadoresDeTodos().length);
    check('quien no se identificó sale como "Sin identificar"', vc.filas.some((f) => f.nombre === 'Sin identificar' && f.celdas[0] === '7' && f.celdas[3] === '7'));
    check('la tabla enseña sólo hojas: impresas, copiadas, escaneadas y papel', vc.cabecera === 'Persona|Impresas|Copiadas|Escaneadas|Papel', vc.cabecera);
    const conCopia = vc.filas.filter((f) => f.celdas[1] !== '0')[0];
    check('las copias salen en hojas, no en veces', conCopia && conCopia.celdas[0] === '0' && conCopia.celdas[3] === conCopia.celdas[1],
        JSON.stringify(conCopia));

    // El CSV lo junta el navegador: se ejecuta el script de verdad con fetch simulado.
    const js = pedir('/csv.js').body;
    let bajado = null;
    let partes = 0;
    let mayorP = 0;
    const entorno = {
        fetch: (url) => {
            partes++;
            const [ruta, q] = url.split('?');
            const b = pedir('/' + ruta, 'GET', q).body;
            mayorP = Math.max(mayorP, web.bytesUtf8(b));
            return Promise.resolve({ text: () => Promise.resolve(b) });
        },
        Blob: function (trozos) { this.texto = trozos.join(''); },
        URL: { createObjectURL: (b) => b },
        document: { createElement: () => ({ click() { bajado = this; }, remove() {} }), body: { appendChild() {} } },
        alert: (m) => { bajado = { error: m }; },
    };
    new Function(...Object.keys(entorno), js + ';bajarCsv({getAttribute:()=>"' + s3 + '",disabled:false});')(...Object.values(entorno));
    await esperar(50);
    const csv = bajado && bajado.href && bajado.href.texto;
    const lineas = csv ? csv.split('\n').filter(Boolean) : [];
    check('el CSV se descarga en varias partes y cada una cabe', partes > 1 && mayorP <= config.WEB_MAX_BYTES, partes + ' partes, ' + mayorP + ' bytes');
    check('el CSV lleva BOM, cabecera, a todos y el TOTAL',
        !!csv && csv.charCodeAt(0) === 0xfeff && lineas.some((l) => /^Usuario;Nombre completo;Estado;Impresiones/.test(l))
        && lineas.length - lineas.findIndex((l) => /^Usuario;/.test(l)) - 2 === store.contadoresDeTodos().length
        && /^TOTAL;/.test(lineas[lineas.length - 1]), bajado && (bajado.error || lineas.length));
    const tot = store.totales();
    check('el TOTAL del CSV cuadra', lineas.length && lineas[lineas.length - 1] === 'TOTAL;;;' + tot.impresiones + ';'
        + tot.paginas + ';' + tot.copias + ';' + tot.paginasCopia + ';' + tot.escaneos + ';' + tot.paginasEscaneo
        + ';' + (tot.paginas + tot.paginasCopia), lineas[lineas.length - 1]);
    check('el CSV pide sesión', !/^SIGUIENTE/.test(pedir('/csv', 'GET', 'desde=0').body));

    pedir('/cero', 'GET', 's=' + s3);
    check('poner a cero por GET no hace nada', store.contadores().length > 0);
    resp = pedir('/cero', 'POST', 's=' + s3);
    check('poner a cero por POST', /Contadores a cero/.test(resp.body) && store.contadores().length === 0);

    // Nombre completo (la cédula se quitó el 23-09-2026: el cliente no la necesita).
    store.usuarios().forEach((u) => store.quitarUsuario(u.nombre));
    store.reiniciarContadores();
    const enc = encodeURIComponent;
    resp = pedir('/alta', 'POST', 's=' + s3 + '&nombre=jperez&pin=1234&nombreCompleto=' + enc('  José   Pérez Núñez '));
    const jp = store.usuarios().filter((u) => u.nombre === 'jperez')[0];
    check('alta con nombre completo (acentos y espacios de más)',
        jp && jp.nombreCompleto === 'José Pérez Núñez' && jp.cedula === undefined, JSON.stringify(jp));
    check('la lista enseña el nombre completo', (await verLista(s3)).filas.some((f) => f.nombre === 'jperez' && f.completo === 'José Pérez Núñez'));
    pedir('/alta', 'POST', 's=' + s3 + '&nombre=otro&pin=1234&nombreCompleto=Otra+Persona&cedula=1712345678');
    check('un campo cédula que llegue se ignora', store.usuarios().some((u) => u.nombre === 'otro')
        && store.usuarios().filter((u) => u.nombre === 'otro')[0].cedula === undefined);
    store.quitarUsuario('otro');
    check('el nombre completo es opcional', pedir('/alta', 'POST', 's=' + s3 + '&nombre=anon&pin=1234') && store.usuarios().some((u) => u.nombre === 'anon'));
    check('el nombre no puede meter HTML', !/<x>/.test(pedir('/usuario', 'GET', 's=' + s3 + '&n=anon').body)
        && store.cambiarDatosUsuario('anon', { nombreCompleto: 'a<x>b' }).ok && !/<x>/.test(pedir('/usuario', 'GET', 's=' + s3 + '&n=anon').body));

    resp = pedir('/cambiar', 'POST', 's=' + s3 + '&nombre=jperez&a=datos&nombreCompleto=' + enc('José Pérez'));
    const jp2 = store.usuarios().filter((u) => u.nombre === 'jperez')[0];
    check('la ficha guarda el nombre', /Datos guardados/.test(resp.body) && jp2.nombreCompleto === 'José Pérez', JSON.stringify(jp2));
    check('la ficha cabe con un nombre largo con acentos', (() => {
        store.cambiarDatosUsuario('jperez', { nombreCompleto: 'Ñ'.repeat(config.NOMBRE_COMPLETO_MAX) });
        return web.bytesUtf8(pedir('/usuario', 'GET', 's=' + s3 + '&n=jperez').body) <= config.WEB_MAX_BYTES;
    })());
    check('más largo que el máximo no se guarda', !store.cambiarDatosUsuario('jperez', { nombreCompleto: 'a'.repeat(config.NOMBRE_COMPLETO_MAX + 1) }).ok);
    store.cambiarDatosUsuario('jperez', { nombreCompleto: 'José Pérez' });

    // Los contadores enseñan a todos, también a quien no imprimió.
    store.contar('jperez', { tipo: 'PRINT', paginas: 3 });
    store.contar('fantasma', { tipo: 'PRINT', paginas: 2 });
    const todos = store.contadoresDeTodos();
    check('contadores de todos: los que no imprimieron salen con cero',
        todos.some((c) => c.quien === 'anon' && c.paginas === 0) && todos[0].quien === 'jperez', JSON.stringify(todos.map((c) => c.quien)));
    check('y quien ya no existe pero imprimió sale como borrado', todos.some((c) => c.quien === 'fantasma' && !c.existe));
    const vc2 = await verContadores(s3);
    check('la página de contadores enseña al que tiene cero, en gris', vc2.filas.some((f) => f.nombre === 'anon' && f.clase === 'inactivo')
        && vc2.filas.some((f) => f.nombre === 'fantasma' && f.detalle === 'usuario borrado'), JSON.stringify(vc2.filas.slice(0, 4)));
    const p0 = pedir('/csv', 'GET', 's=' + s3 + '&desde=0').body;
    check('el CSV lleva nombre completo y estado', /\njperez;José Pérez;activo;1;3;0;0;0;0;3\n/.test(p0)
        && /\nanon;a x b;activo;0;0;0;0;0;0;0\n/.test(p0) && /\nfantasma;;borrado;1;2/.test(p0), p0);

    // Viajan en la copia de seguridad y vuelven al restaurar.
    const copia = JSON.parse(JSON.stringify(store.respaldo()));
    store.quitarUsuario('jperez');
    store.restaurarUsuarios(copia);
    const vuelto = store.usuarios().filter((u) => u.nombre === 'jperez')[0];
    check('el nombre completo sobrevive a respaldar y restaurar', vuelto && vuelto.nombreCompleto === 'José Pérez');
    store.restaurarUsuarios([{ nombre: 'jperez', pin: '1234' }]);
    check('un fichero sin ese dato no lo borra', store.usuarios().filter((u) => u.nombre === 'jperez')[0].nombreCompleto === 'José Pérez');

    // Ajustes desde la web: la MISMA lógica que el panel (acciones.js).
    const acciones = await import('./.build/acciones.mjs');
    // Un equipo que SÍ retiene (el simulado por defecto no), con una persona dada de alta.
    equipo({ retencion: { KuboC: [] } });
    web._reiniciar();
    web.instalar();
    store.agregarUsuario('jperez', '1234');
    const sA = token(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body);
    let avisos = 0;
    acciones.alCambiar(() => { avisos++; });
    const aj = pedir('/ajustes', 'GET', 's=' + sA).body;
    check('la página de ajustes cabe y enseña modo y bloqueo', web.bytesUtf8(aj) <= config.WEB_MAX_BYTES
        && /Modo<td><b>sesión/.test(aj) && /Bloqueo<td><b>apagado/.test(aj), web.bytesUtf8(aj));
    pedir('/ajuste', 'GET', 's=' + sA + '&a=bloqueo');
    check('por GET no cambia ningún ajuste', !store.ajustes().bloqueoActivo);
    resp = pedir('/ajuste', 'POST', 's=' + sA + '&a=bloqueo');
    check('encender el bloqueo desde la web bloquea el equipo de verdad',
        store.ajustes().bloqueoActivo && cerradura.impresionBloqueada() === true && /Bloqueo<td><b>ENCENDIDO/.test(resp.body), resp.body.slice(-300));
    check('y avisa al panel para que repinte', avisos > 0);
    resp = pedir('/ajuste', 'POST', 's=' + sA + '&a=entrada');
    check('la entrada con sólo PIN se enciende desde la web', store.ajustes().soloPin && /Entrada<td><b>sólo PIN/.test(resp.body), resp.body.slice(-400));
    check('y la página de alta enseña la regla del PIN', /distinto para cada persona/.test(pedir('/nuevo', 'GET', 's=' + sA).body));
    pedir('/ajuste', 'POST', 's=' + sA + '&a=entrada');
    check('y se apaga igual', !store.ajustes().soloPin);
    resp = pedir('/ajuste', 'POST', 's=' + sA + '&a=modo');
    check('pasar a retención reabre la impresión desde PC (si no, no llegan los documentos)',
        store.ajustes().modo === 'retencion' && cerradura.impresionBloqueada() === false, resp.body.slice(-300));
    pedir('/ajuste', 'POST', 's=' + sA + '&a=modo');
    check('y volver a sesión la cierra', store.ajustes().modo === 'sesion' && cerradura.impresionBloqueada() === true);
    sesion.abrir('jperez', '1234');
    resp = pedir('/ajuste', 'POST', 's=' + sA + '&a=modo');
    check('con alguien usando la impresora no cambia el modo', store.ajustes().modo === 'sesion' && /usando la impresora/.test(resp.body));
    sesion.cerrar('prueba');
    resp = pedir('/ajuste', 'POST', 's=' + sA + '&a=minutos&minutos=7');
    check('minutos fuera de las opciones no valen', /no válida/.test(resp.body));
    pedir('/ajuste', 'POST', 's=' + sA + '&a=minutos&minutos=' + config.MINUTOS_SESION_OPCIONES[0]);
    check('minutos válidos se guardan', store.ajustes().minutosSesion === config.MINUTOS_SESION_OPCIONES[0]);
    pedir('/ajuste', 'POST', 's=' + sA + '&a=desbloquear');
    check('desbloquear apaga el bloqueo y abre el equipo', !store.ajustes().bloqueoActivo && cerradura.impresionBloqueada() === false);

    // PIN de administrador.
    const otraSesion = token(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body);
    check('la página del PIN cabe', web.bytesUtf8(pedir('/pinadmin', 'GET', 's=' + sA).body) <= config.WEB_MAX_BYTES);
    resp = pedir('/pinadmin', 'POST', 's=' + sA + '&actual=0000&nuevo=13579&repetir=13579');
    check('sin el PIN actual no se cambia', /no es correcto/.test(resp.body) && store.pinAdminDeFabrica());
    resp = pedir('/pinadmin', 'POST', 's=' + sA + '&actual=' + config.PIN_ADMIN_FABRICA + '&nuevo=13579&repetir=13570');
    check('si los dos nuevos no coinciden no se cambia', /no coinciden/.test(resp.body) && store.pinAdminDeFabrica());
    resp = pedir('/pinadmin', 'POST', 's=' + sA + '&actual=' + config.PIN_ADMIN_FABRICA + '&nuevo=13579&repetir=13579');
    check('cambia el PIN de administrador (el mismo del panel)', /cambiado/.test(resp.body) && store.esPinAdmin('13579') && !store.pinAdminDeFabrica());
    check('y cierra las otras sesiones, no la propia', /caducó/.test(pedir('/usuarios', 'GET', 's=' + otraSesion).body)
        && /Usuarios \(/.test(pedir('/usuarios', 'GET', 's=' + sA).body));
    check('el PIN de fábrica ya no entra', /incorrecto/.test(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body));
    store.olvidarFallos('#web-admin');

    // Copia de seguridad desde el navegador: descargar de una impresora y subir a otra vacía.
    const navegador = (sesionTok, archivo, comprimir = true) => {
        const env = { bajado: null, estado: { textContent: '', className: '' }, posts: [] };
        env.ctx = {
            fetch: (url, o) => {
                const [ruta, q] = url.split('?');
                if (o && o.method === 'POST') env.posts.push(o.body);
                const b = o && o.method === 'POST' ? pedir('/' + ruta, 'POST', o.body).body : pedir('/' + ruta, 'GET', q).body;
                return Promise.resolve({ text: () => Promise.resolve(b) });
            },
            // Un Blob de verdad (la subida lo comprime con stream()) que además recuerda su texto.
            Blob: function (trozos, o) { const b = new globalThis.Blob(trozos, o); b.texto = trozos.join(''); return b; },
            URL: { createObjectURL: (b) => b },
            Response: globalThis.Response,
            CompressionStream: comprimir ? globalThis.CompressionStream : undefined,
            btoa: globalThis.btoa,
            document: {
                createElement: () => ({ click() { env.bajado = this.href.texto; }, remove() {} }),
                body: { appendChild() {} },
                getElementById: (id) => (id === 'f' ? { files: archivo ? [archivo] : [] } : env.estado),
            },
            alert: (m) => { env.estado.textContent = 'ALERTA ' + m; },
            confirm: () => true,
        };
        const js = pedir('/copia-bajar.js').body + ';' + pedir('/subir.js').body + ';' + pedir('/copia-subir.js').body;
        env.correr = (llamada) => new Function(...Object.keys(env.ctx), js + ';' + llamada)(...Object.values(env.ctx));
        env.boton = '{getAttribute:()=>"' + sesionTok + '",disabled:false}';
        return env;
    };
    check('los scripts de la copia caben', ['/copia-bajar.js', '/copia-subir.js'].every((r) =>
        /^function/.test(pedir(r).body) && web.bytesUtf8(pedir(r).body) <= config.WEB_MAX_BYTES));

    // Impresora "de antes": configurada y con datos, con acentos y bastante registro.
    store.agregarUsuario('nono', '2468', { nombreCompleto: 'Íñigo Núñez 😀', correo: 'nono@ejemplo.com' });
    // Lo del escaneo también tiene que sobrevivir a reinstalar: es lo que se pierde al
    // instalar una versión nueva, y sin ello la persona se queda sin sus destinos.
    (await import('./.build/acciones.mjs')).fijarCarpetaEscaneo({
        servidor: '192.168.0.50', ruta: '/escaneos', usuario: 'escaner', clave: 'x1', puerto: 445,
    });
    for (let i = 0; i < 40; i++) store.contar('jperez', { tipo: 'PRINT', paginas: 2, doc: 'Informe año ' + i + '.pdf' });
    store.contar('nono', { tipo: 'COPY', paginas: 5 });
    pedir('/ajuste', 'POST', 's=' + sA + '&a=modo');
    pedir('/ajuste', 'POST', 's=' + sA + '&a=bloqueo');
    pedir('/ajuste', 'POST', 's=' + sA + '&a=copia');
    const antes = JSON.parse(JSON.stringify(store.respaldo()));
    check('la impresora de antes está en retención con bloqueo', antes.ajustes.modo === 'retencion' && antes.ajustes.bloqueoActivo);
    check('la página de copia cabe', web.bytesUtf8(pedir('/copia', 'GET', 's=' + sA).body) <= config.WEB_MAX_BYTES);

    const nav1 = navegador(sA);
    let partesCopia = 0;
    const fetchOriginal = nav1.ctx.fetch;
    nav1.ctx.fetch = (url, o) => { partesCopia++; return fetchOriginal(url, o); };
    nav1.correr('bajarCopia(' + nav1.boton + ')');
    await esperar(50);
    const fichero = nav1.bajado;
    check('descarga la copia completa en varias partes', !!fichero && partesCopia > 1
        && JSON.stringify(JSON.parse(fichero).usuarios) === JSON.stringify(antes.usuarios)
        && JSON.stringify(JSON.parse(fichero).contadores) === JSON.stringify(antes.contadores), partesCopia + ' partes');
    check('y cada parte cabe en lo que la impresora puede enviar', (() => {
        let d = 0; let mayorParte = 0;
        for (;;) {
            const b = pedir('/copia.json', 'GET', 's=' + sA + '&desde=' + d).body;
            mayorParte = Math.max(mayorParte, web.bytesUtf8(b));
            const m = /^SIGUIENTE;(-?\d+)\n/.exec(b);
            if (!m || +m[1] < 0) break;
            d = +m[1];
        }
        return mayorParte <= config.WEB_MAX_BYTES;
    })());
    check('la copia pide sesión', !/^SIGUIENTE/.test(pedir('/copia.json', 'GET', 'desde=0').body));
    // 03-12-2026: la impresora corta a los ~5 s ("app response time out!!!") si la app
    // está ocupada. Antes salía "La sesión caducó" al primer fallo; ahora se reintenta.
    {
        let cortes = 2;
        nav1.bajado = null;
        nav1.estado.textContent = '';
        nav1.ctx.fetch = (url, o) => (/copia\.json/.test(url) && cortes-- > 0
            ? Promise.resolve({ text: () => Promise.resolve('app response time out!!!') }) : fetchOriginal(url, o));
        nav1.correr('bajarCopia(' + nav1.boton + ')');
        await esperar(2 * 3000 + 300);
        check('si la impresora no contesta a tiempo, la copia se vuelve a pedir y baja entera',
            !!nav1.bajado && JSON.parse(nav1.bajado).usuarios.length === antes.usuarios.length && !/ALERTA/.test(nav1.estado.textContent),
            nav1.estado.textContent);
        nav1.ctx.fetch = (url, o) => (/copia\.json/.test(url)
            ? Promise.resolve({ text: () => Promise.resolve('<!DOCTYPE html><html>login</html>') }) : fetchOriginal(url, o));
        nav1.correr('bajarCopia(' + nav1.boton + ')');
        await esperar(50);
        check('y sólo dice que la sesión caducó si vuelve la página de entrada', /ALERTA La sesión caducó/.test(nav1.estado.textContent), nav1.estado.textContent);
        nav1.ctx.fetch = fetchOriginal;
        // Partes más cortas (WEB_PARTE_COPIA) y la copia preparada se reutiliza en los reintentos.
        const p0 = web.parteCopia('tokprueba', 0, 1000);
        const p0b = web.parteCopia('tokprueba', 0, 2000);   // reintento de la primera parte
        const cab = /^SIGUIENTE;(-?\d+)\n/.exec(p0);
        check('cada parte de la copia es corta y un reintento devuelve lo mismo',
            !!cab && web.bytesUtf8(p0) <= config.WEB_PARTE_COPIA + 20 && p0 === p0b, web.bytesUtf8(p0) + ' bytes');
    }

    // Impresora "reinstalada": vacía, PIN de fábrica.
    equipo({ retencion: { KuboC: [] } });
    web._reiniciar();
    web.instalar();
    const sN = token(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body);
    const nav2 = navegador(sN, { name: 'copia.json', text: () => Promise.resolve(fichero) });
    nav2.correr('subirCopia(' + nav2.boton + ')');
    await esperar(100);
    check('sube la copia y dice que fue bien', nav2.estado.className === 'ok' && /Copia restaurada/.test(nav2.estado.textContent), nav2.estado.textContent);
    const mayorPost = Math.max(...nav2.posts.map((b) => b.length));
    check('en varios envíos, todos muy por debajo de lo que cuelga la impresora (502 medido bueno)',
        nav2.posts.length > 3 && mayorPost <= 320, nav2.posts.length + ' envíos, el mayor ' + mayorPost);
    const despues = store.respaldo();
    check('vuelven los usuarios con su PIN, nombre y cédula (con acentos y emoji)',
        store.validarUsuario('nono', '2468').ok && store.validarUsuario('jperez', '1234').ok
        && store.usuarios().filter((u) => u.nombre === 'nono')[0].nombreCompleto === 'Íñigo Núñez 😀');
    check('vuelven los contadores y el registro', JSON.stringify(despues.contadores) === JSON.stringify(antes.contadores)
        && despues.registro.length === antes.registro.length);
    check('vuelve lo del escaneo: el correo de cada uno y la carpeta compartida',
        (store.usuario('nono') || {}).correo === 'nono@ejemplo.com'
        && (store.carpetaEscaneo() || {}).servidor === '192.168.0.50'
        && (store.carpetaEscaneo() || {}).clave === 'x1', JSON.stringify(store.carpetaEscaneo()));
    check('vuelven los ajustes y el PIN de administrador', despues.ajustes.bloquearCopia === true
        && despues.ajustes.bloquearEscaneo === antes.ajustes.bloquearEscaneo
        && despues.ajustes.huellaAdmin === antes.ajustes.huellaAdmin);
    check('modo y bloqueo se aplican de verdad, como en el panel',
        store.ajustes().modo === 'retencion' && store.ajustes().bloqueoActivo && cerradura.impresionBloqueada() === false);

    // Lo que no debe pasar.
    store.contar('jperez', { tipo: 'PRINT', paginas: 100 });
    const conCifras = JSON.stringify(store.contadores());
    const nav3 = navegador(sN, { name: 'copia.json', text: () => Promise.resolve(fichero) });
    nav3.correr('subirCopia(' + nav3.boton + ')');
    await esperar(100);
    check('con contadores ya en marcha no los pisa', JSON.stringify(store.contadores()) === conCifras
        && /se conservan los actuales/.test(nav3.estado.textContent), nav3.estado.textContent);
    const nav4 = navegador(sN, { name: 'x.json', text: () => Promise.resolve('no soy json') });
    nav4.correr('subirCopia(' + nav4.boton + ')');
    await esperar(20);
    check('un fichero que no es JSON se rechaza sin enviar nada', nav4.posts.length === 0 && /no es una copia/.test(nav4.estado.textContent));
    const nav5 = navegador(sN, { name: 'x.json', text: () => Promise.resolve('{"app":"otra","usuarios":[]}') });
    nav5.correr('subirCopia(' + nav5.boton + ')');
    await esperar(150);   // 50 ms se quedaba corto de vez en cuando: la prueba daba falsos fallos
    check('una copia de otra app se rechaza', nav5.estado.className === 'error' && /otra app/.test(nav5.estado.textContent), nav5.estado.textContent);
    const vieja = JSON.stringify({ formato: 1, app: 'impresion-pin-BM5220ADW', usuarios: [{ nombre: 'vieja', huella: store.huella('vieja', '5555'), activo: true }] });
    const nav6 = navegador(sN, { name: 'ultimo.json', text: () => Promise.resolve(vieja) });
    nav6.correr('subirCopia(' + nav6.boton + ')');
    await esperar(50);
    check('vale una copia de antes del cambio de nombre (la del servidor del PC)', store.validarUsuario('vieja', '5555').ok, nav6.estado.textContent);
    check('un trozo desordenado se rechaza', /^ERROR;/.test(pedir('/subir', 'POST', 's=' + sN + '&u=x&i=3&t=5&d=abc').body));
    check('un trozo demasiado grande se rechaza', /^ERROR;/.test(pedir('/subir', 'POST', 's=' + sN + '&u=x&i=0&t=1&d=' + 'a'.repeat(config.WEB_TROZO_SUBIDA + 1)).body));
    check('subir pide sesión', !/^(SIGUE|OK|ERROR)/.test(pedir('/subir', 'POST', 'u=x&i=0&t=1&d=e30').body));
    check('base64url con acentos y emoji', web.desdeBase64url(Buffer.from('añ€😀', 'utf8').toString('base64url')) === 'añ€😀');

    // ---- Importar usuarios desde Excel (ficheros guardados por Excel de verdad) ----
    const { DOMParser } = await import('@xmldom/xmldom');
    const { readFileSync: leerF } = await import('fs');
    const fx = (n) => leerF(join(aqui, 'fixtures', n));
    const archivoDe = (nombre, buf) => ({
        name: nombre,
        arrayBuffer: () => Promise.resolve(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length)),
        text: () => Promise.resolve(buf.toString('utf8')),
    });
    /** Lo que hace la página /importar: cargar los scripts por partes y dar los botones. */
    const paginaImportarEn = async (tok, archivo) => {
        const els = { f: { files: archivo ? [archivo] : [] }, e: { textContent: '', className: '' }, v: { innerHTML: '' },
            b: { disabled: true, getAttribute: () => tok } };
        let codigo = '';
        let mayorParte = 0;
        for (const n of ['tabla', 'subir', 'importar']) {
            for (let d = 0; ;) {
                const b = pedir('/js', 'GET', 'n=' + n + '&desde=' + d).body;
                mayorParte = Math.max(mayorParte, web.bytesUtf8(b));
                const m = /^SIGUIENTE;(-?\d+)\n/.exec(b);
                codigo += b.slice(m[0].length);
                if (+m[1] < 0) break;
                d = +m[1];
            }
            codigo += '\n';
        }
        const env = { bajado: null, mayorParte };
        const ctx = {
            document: { getElementById: (id) => els[id], body: { appendChild() {} },
                createElement: () => ({ click() { env.bajado = this.href; }, remove() {} }) },
            fetch: (url, o) => {
                const [ruta, q] = url.split('?');
                const b = o && o.method === 'POST' ? pedir('/' + ruta, 'POST', o.body).body : pedir('/' + ruta, 'GET', q).body;
                return Promise.resolve({ text: () => Promise.resolve(b) });
            },
            DOMParser, URL: { createObjectURL: (b) => b }, alert: (m) => { els.e.textContent = 'ALERTA ' + m; }, confirm: () => true,
            Blob: globalThis.Blob, Response: globalThis.Response, TextDecoder: globalThis.TextDecoder, atob: globalThis.atob, btoa: globalThis.btoa,
            CompressionStream: globalThis.CompressionStream, DecompressionStream: globalThis.DecompressionStream,
        };
        env.fn = new Function(...Object.keys(ctx), codigo + ';return {revisar,importar,bajarPlantilla}')(...Object.values(ctx));
        env.els = els;
        return env;
    };
    const filasVista = (html) => (html.match(/<tr[^>]*><td>\d+<\/td>.*?<\/tr>/g) || [])
        .map((tr) => tr.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/^\||\|$/g, ''));

    for (const [nombreFx, tipo] of [['importar-excel.xlsx', 'xlsx'], ['importar-excel.csv', 'csv']]) {
        equipo();
        web._reiniciar();
        web.instalar();
        store.agregarUsuario('ana', '4321', { nombreCompleto: 'Ana Original' });
        const tI = token(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body);
        const pagI = pedir('/importar', 'GET', 's=' + tI).body;
        check(tipo + ': la página de importar cabe y carga sus scripts', web.bytesUtf8(pagI) <= config.WEB_MAX_BYTES && /js\?v=[0-9a-f]+&n=/.test(pagI));
        const nav = await paginaImportarEn(tI, archivoDe(nombreFx, fx(nombreFx)));
        check(tipo + ': los scripts llegan por partes que caben', nav.mayorParte <= config.WEB_MAX_BYTES, nav.mayorParte);
        nav.fn.revisar();
        await esperar(150);
        const vista = filasVista(nav.els.v.innerHTML);
        check(tipo + ': la vista previa marca cada fila', vista.join(' / ') === [
            '2|lperez|Lucía Pérez Núñez|nuevo',
            '3|mgomez|Mario Gómez|nuevo',
            '4|ana|Ana ya existe|ya existe: se salta',
            '5|lperez|Duplicado en el fichero|repetido en la fila 2',
            '6|corto|PIN demasiado corto|PIN de 4 a 8 números',
            '8|sincedula|nuevo',
            '9|mala cedula|Usuario con espacio|usuario no válido',
        ].join(' / '), vista.join(' / ') + ' · ' + nav.els.e.textContent);
        check(tipo + ': resume y deja importar', /^3 nuevos, 1 ya existen, 3 con errores/.test(nav.els.e.textContent) && nav.els.b.disabled === false,
            nav.els.e.textContent);
        check(tipo + ': la vista previa no enseña los PIN', !/0123|4567|24680/.test(nav.els.v.innerHTML));
        nav.fn.importar(nav.els.b);
        await esperar(150);
        const lp = store.usuarios().filter((u) => u.nombre === 'lperez')[0];
        check(tipo + ': importa los válidos con su PIN (con cero inicial)', /3 usuario\(s\) creados/.test(nav.els.e.textContent)
            && store.validarUsuario('lperez', '0123').ok && store.validarUsuario('mgomez', '4567').ok && store.validarUsuario('sincedula', '24680').ok,
            nav.els.e.textContent);
        check(tipo + ': conserva los acentos del nombre', lp && lp.nombreCompleto === 'Lucía Pérez Núñez', JSON.stringify(lp));
        check(tipo + ': a quien ya existía no lo toca', store.validarUsuario('ana', '4321').ok
            && store.usuarios().filter((u) => u.nombre === 'ana')[0].nombreCompleto === 'Ana Original');
        check(tipo + ': los inválidos no entran', !store.usuarios().some((u) => /corto|mala/.test(u.nombre)) && store.usuarios().length === 4);
    }

    // La plantilla que se descarga es la de herramientas/.
    const navP = await paginaImportarEn(token(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body));
    navP.fn.bajarPlantilla({ getAttribute: () => token(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body) });
    await esperar(50);
    const plantillaBajada = navP.bajado ? Buffer.from(await navP.bajado.arrayBuffer()) : null;
    check('la plantilla descargada es la de herramientas/', plantillaBajada && plantillaBajada.equals(fx('../../herramientas/plantilla-usuarios.xlsx')));

    // La impresora vuelve a validar aunque alguien se salte el navegador.
    const directo = (tok, obj) => pedir('/subir', 'POST', 's=' + tok + '&k=importar&z=0&u=x&i=0&t=1&d='
        + Buffer.from(JSON.stringify(obj)).toString('base64url')).body;
    const tD = token(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body);
    resp = directo(tD, { filas: [[2, 'x y', '1'], [3, 'valido2', '1']] });
    check('la impresora revalida cada fila importada', /^ERROR;0 usuario\(s\) creados; 2 con errores: fila 2 \(x y: Usuario no válido/.test(resp)
        && !store.usuarios().some((u) => u.nombre === 'valido2'), resp);
    const maxReal = config.USUARIOS_MAX;
    config.USUARIOS_MAX = store.usuarios().length + 1;
    resp = directo(tD, { filas: [[2, 'uno', '1111'], [3, 'dos', '2222']] });
    config.USUARIOS_MAX = maxReal;
    check('respeta el máximo de usuarios al importar', /1 usuario\(s\) creados; 1 con errores: fila 3 \(dos: Máximo/.test(resp), resp);

    // La PC de cada persona (impresión contada por PC), en el alta, la ficha y el Excel.
    {
        let r = pedir('/alta', 'POST', 's=' + tD + '&nombre=pc.uno&pin=1357&pcs=ptDESKTOP-AAA1, laptop-bbb2').body;
        check('al dar de alta se le ponen sus PCs', store.pcsDeUsuario('pc.uno').join() === 'DESKTOP-AAA1,LAPTOP-BBB2', r.slice(-300));
        check('el alta trae el campo PC', /name="pcs"/.test(pedir('/nuevo', 'GET', 's=' + tD).body));
        r = pedir('/pcs', 'POST', 's=' + tD + '&a=asignar&pc=PC-M1, ptPC-M2&u=pc.uno').body;
        check('en la página de PCs se asignan varias de una vez',
            store.pcsDeUsuario('pc.uno').join() === 'DESKTOP-AAA1,LAPTOP-BBB2,PC-M1,PC-M2' && /PC PC-M1, PC-M2 asignadas a pc.uno/.test(r), r.slice(-400));
        store.asignarPc('PC-M1', '');
        store.asignarPc('PC-M2', '');
        store.agregarUsuario('pc.dos', '2468');
        r = pedir('/cambiar', 'POST', 's=' + tD + '&nombre=pc.dos&a=datos&nombreCompleto=&correo=&pcs=DESKTOP-AAA1').body;
        check('una PC que era de otro cambia de dueño y se avisa',
            store.usuarioDePc('DESKTOP-AAA1') === 'pc.dos' && store.pcsDeUsuario('pc.uno').join() === 'LAPTOP-BBB2'
            && /La PC DESKTOP-AAA1 era de pc.uno/.test(r), r.slice(-400));
        pedir('/cambiar', 'POST', 's=' + tD + '&nombre=pc.dos&a=datos&nombreCompleto=&correo=');
        check('un formulario sin el campo PC no borra sus PCs', store.usuarioDePc('DESKTOP-AAA1') === 'pc.dos');
        pedir('/cambiar', 'POST', 's=' + tD + '&nombre=pc.dos&a=datos&nombreCompleto=&correo=&pcs=');
        check('dejar el campo vacío le quita las PCs', store.pcsDeUsuario('pc.dos').length === 0);
        check('más PCs de la cuenta no valen', !store.fijarPcsDeUsuario('pc.dos', 'A1,A2,A3,A4,A5').ok);
        store.quitarUsuario('pc.uno');
        check('al borrar a alguien sus PCs quedan sin asignar', store.usuarioDePc('LAPTOP-BBB2') === null);
        // Excel: un usuario que ya existe sólo recibe la PC (PIN vacío vale); uno nuevo, todo.
        resp = directo(tD, { filas: [[2, 'pc.dos', '', '', 'DESKTOP-XLS1'], [3, 'pc.tres', '9753', 'Tres', 'DESKTOP-XLS2']] });
        check('el Excel pone la PC a quien ya existe y da de alta al nuevo con la suya',
            store.usuarioDePc('DESKTOP-XLS1') === 'pc.dos' && store.usuarioDePc('DESKTOP-XLS2') === 'pc.tres'
            && /1 usuario\(s\) creados; 1 ya existían y se dejaron igual; PC puesta a 2/.test(resp), resp);
        check('y a quien ya existía no se le toca el PIN', store.validarUsuario('pc.dos', '2468').ok);
    }

    // Máximo de usuarios en el alta manual y en el aviso de la lista.
    config.USUARIOS_MAX = store.usuarios().length;
    check('en el máximo el alta manual se niega', !store.agregarUsuario('otro.mas', '1234').ok
        && /borre alguno/.test(pedir('/nuevo', 'GET', 's=' + tD).body));
    config.USUARIOS_MAX = maxReal;
    const avisoReal = config.USUARIOS_AVISO;
    config.USUARIOS_AVISO = 2;
    check('pasado el aviso, la lista lo dice', /tarda más en guardar/.test(pedir('/usuarios', 'GET', 's=' + tD).body));
    config.USUARIOS_AVISO = avisoReal;

    // Una copia de 1000 usuarios se sube: comprimida en pocos trozos, y sin comprimir también.
    for (const comprimir of [true, false]) {
        equipo({ retencion: { KuboC: [] } });   // la copia trae modo retención: el equipo tiene que poder retener
        web._reiniciar();
        web.instalar();
        const tM = token(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body);
        const grande = JSON.stringify(copiaDe(1000));
        const navG = navegador(tM, { name: 'grande.json', text: () => Promise.resolve(grande) }, comprimir);
        navG.correr('subirCopia(' + navG.boton + ')');
        for (let i = 0; i < 300 && !navG.estado.className; i++) await esperar(20);
        check('copia de 1000 usuarios ' + (comprimir ? 'comprimida' : 'sin comprimir') + ': se restaura entera',
            store.usuarios().length === 1000 && navG.estado.className === 'ok', navG.estado.textContent);
        check('  y en ' + (comprimir ? 'menos de 200' : 'menos de ' + config.WEB_SUBIDA_MAX_TROZOS) + ' envíos',
            navG.posts.length < (comprimir ? 200 : config.WEB_SUBIDA_MAX_TROZOS), navG.posts.length);
    }

    // VELOCIDAD: cada petición cuesta ~1,15 s en el equipo y van de una en una (medido).
    {
        equipo();
        web._reiniciar();
        web.instalar();
        [['ana', 'Ana Ruiz'], ['beto', 'Beto Gil'], ['caro', 'Carolina Paz']].forEach(([n, c]) => store.agregarUsuario(n, '1234', { nombreCompleto: c }));
        store.contar('ana', { tipo: 'PRINT', paginas: 3 });
        const tV = token(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body);
        const recibir = (r, m, b) => mock.pedk.net.http.receiveData({ url: '/pedk/app_notify/' + config.WEB_APP + r, method: m || 'GET', body: b || '' });
        const pag = recibir('/usuarios', 'GET', 's=' + tV);
        const refs = pag.body.match(/(estilo\.css|lista\.js)\?v=[0-9a-f]{8}/g) || [];
        check('estilos y scripts se piden con su versión', refs.length === 2, refs.join(' '));
        const css = recibir('/estilo.css');
        check('y se sirven con caché de larga duración', /max-age=31536000/.test(css.headers.extra['Cache-Control'] || '')
            && /max-age/.test(recibir('/lista.js').headers.extra['Cache-Control'] || '')
            && /^\*\{box-sizing/.test(css.body) && !/@import/.test(css.body));   // una sola hoja: sin @import
        check('las páginas con datos NO se guardan en caché', !pag.headers.extra['Cache-Control']);
        // La impresora atiende de una en una y descarta lo que espera más de ~5 s: con más
        // de dos ficheros por página, la última petición se perdía y la página salía sin
        // estilo y sin la lista (visto el 23-09-2026).
        const cuantos = (r) => {
            const b = recibir(r, 'GET', 's=' + tV).body;
            const lista = /\[(?:"[^"]+\.js\?v=[^"]*",?)+\]/.exec(b);
            return (b.match(/<link rel="stylesheet"/g) || []).length     // la hoja de estilos
                + (lista ? JSON.parse(lista[0]).length : 0)              // scripts del cargador
                + (/fetch\("js\?v=/.test(b) ? 1 : 0);                    // el cargador por partes (Importar)
        };
        const exceso = ['/usuarios', '/contadores', '/ajustes', '/nuevo', '/copia', '/importar']
            .map((r) => [r, cuantos(r)]).filter(([, n]) => n > 2);
        check('ninguna página pide más de dos ficheros (estilo y un script)', exceso.length === 0,
            exceso.map(([r, n]) => r + '=' + n).join(', '));
        // Los scripts escritos DENTRO de las páginas (cargador, carga diferida) también tienen
        // que ser JavaScript válido: no los ejecuta ninguna otra prueba.
        const enLinea = ['/usuarios', '/contadores', '/copia', '/importar'].flatMap((r) =>
            (recibir(r, 'GET', 's=' + tV).body.match(/<script>([\s\S]*?)<\/script>/g) || []).map((x) => [r, x.slice(8, -9)]));
        const malos = enLinea.filter(([, codigo]) => { try { new Function(codigo); return false; } catch (e) { return true; } });
        check('los scripts dentro de las páginas son válidos', enLinea.length >= 4 && malos.length === 0,
            enLinea.length + ' scripts; malos: ' + malos.map(([r]) => r).join(','));
        check('y los que cargan ficheros esperan a que carguen los estilos',
            enLinea.filter(([, c]) => /\.js\?v=|js\?v=/.test(c)).every(([, c]) => /addEventListener\("load"/.test(c)));
        // Los datos de la lista vienen dentro de la página: el script no pide nada más.
        const dd = (/data-d="([^"]*)"/.exec(pag.body) || [])[1];
        check('la lista de usuarios viene dentro de la página si cabe', !!dd && /SIGUIENTE;-1/.test(dd));
        const des = (t) => t.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        const el = (tag) => ({ tag, children: [], textContent: '', className: '', attrs: {},
            appendChild(c) { this.children.push(c); return c; }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; } });
        for (const [js, pagina] of [['/lista.js', pag.body], ['/contadores.js', recibir('/contadores', 'GET', 's=' + tV).body]]) {
            const T = el('table');
            T.attrs['data-s'] = tV;
            const dentro = (/data-d="([^"]*)"/.exec(pagina) || [])[1];
            if (dentro !== undefined) T.attrs['data-d'] = des(dentro);
            let pedidas = 0;
            const ctx = { document: { getElementById: () => T, createElement: el },
                fetch: (url) => {
                    pedidas++;
                    const [ruta, q] = url.split('?');
                    return Promise.resolve({ text: () => Promise.resolve(recibir('/' + ruta, 'GET', q).body) });
                } };
            new Function(...Object.keys(ctx), recibir(js).body)(...Object.values(ctx));
            await esperar(20);
            const esperadas = store.contadoresDeTodos().filter((c) => js === '/contadores.js' || c.existe).length;
            check(js + ': pinta todas las filas', T.children.filter((r) => r.tag === 'tr' && r.children[0] && r.children[0].tag === 'td').length === esperadas,
                T.children.length + ' de ' + esperadas);
            check(js + ': con los datos en la página no pide nada', dentro === undefined || pedidas === 0, pedidas);
        }
        const topeV = config.WEB_MAX_BYTES;
        config.WEB_MAX_BYTES = web.bytesUtf8(pag.body) - 1;   // la página con datos ya no cabe
        const sinDatos = recibir('/usuarios', 'GET', 's=' + tV).body;
        config.WEB_MAX_BYTES = topeV;
        check('si los datos no caben, la página va sin ellos (y el script los pide)', !/data-d=/.test(sinDatos) && /lista\.js/.test(sinDatos));
    }

    // El respaldo al PC y la prueba de capacidad se quitaron (22-09-2026): los respaldos
    // los hace el administrador con la copia de seguridad.
    {
        const tQ = token(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body);
        const aj = pedir('/ajustes', 'GET', 's=' + tQ).body;
        check('Mantenimiento ofrece sólo copia de seguridad y PIN de administrador',
            /formaction="copia"/.test(aj) && /formaction="pinadmin"/.test(aj) && !/respaldo|capacidad/.test(aj));
        check('las direcciones del respaldo y la capacidad ya no hacen nada',
            /Usuarios \(/.test(pedir('/respaldo', 'POST', 's=' + tQ + '&a=subir').body)
            && /Usuarios \(/.test(pedir('/capacidad', 'POST', 's=' + tQ).body));
        // PCs: el interruptor y la asignación, desde la web.
        check('Contadores lleva a la página de PCs', /href="pcs\?s=/.test(pedir('/contadores', 'GET', 's=' + tQ).body));
        store.agregarUsuario('pcweb', '2468');
        const on = pedir('/pcs', 'POST', 's=' + tQ + '&a=porpc').body;
        check('desde la web se enciende "imprimir desde PC: por PC"', store.ajustes().impresionPorPc && /Libre, contado por PC/.test(on), on.slice(-400));
        const asig = pedir('/pcs', 'POST', 's=' + tQ + '&a=asignar&pc=ptPC-WEB1&u=pcweb').body;
        check('desde la web se asigna una PC', store.usuarioDePc('PC-WEB1') === 'pcweb' && /PC-WEB1 asignada a pcweb/.test(asig), asig.slice(-500));
        const mal = pedir('/pcs', 'POST', 's=' + tQ + '&a=asignar&pc=PC-WEB2&u=nadie').body;
        check('una asignación mala avisa y conserva lo escrito', /No existe el usuario/.test(mal) && /value="PC-WEB2"/.test(mal));
        const quitada = pedir('/pcs', 'POST', 's=' + tQ + '&a=qPC-WEB1').body;
        check('desde la web se quita una PC', store.usuarioDePc('PC-WEB1') === null && /PC-WEB1 quitada/.test(quitada));
        pedir('/pcs', 'POST', 's=' + tQ + '&a=porpc');
        check('y se apaga otra vez', !store.ajustes().impresionPorPc);
        // La página de PCs llena no puede pasarse del tope de bytes.
        for (let i = 0; i < config.PCS_MAX; i++) {
            store.anotarPcVista('ptDESKTOP-' + String(i).padStart(7, 'X') + 'ABCDEFGHIJ', '2026-12-02 22:00:00');
        }
        const llena = pedir('/pcs', 'POST', 's=' + tQ + '&a=asignar&pc=' + 'Z'.repeat(30) + '&u=' + 'y'.repeat(20)).body;
        check('la página de PCs llena cabe', web.bytesUtf8(llena) <= config.WEB_MAX_BYTES && !/no cabe en lo que/.test(llena), String(web.bytesUtf8(llena)));
        // Y la tabla, por partes, trae todas.
        const lineas = [];
        let desde = 0;
        for (let k = 0; k < 20 && desde >= 0; k++) {
            const x = pedir('/pcs.txt', 'GET', 's=' + tQ + '&desde=' + desde).body;
            const m = /^SIGUIENTE;(-?\d+)\n/.exec(x);
            x.slice(m[0].length).split('\n').filter(Boolean).forEach((l) => lineas.push(l));
            desde = +m[1];
        }
        check('la lista de PCs llega entera por partes', lineas.length === store.pcs().length && lineas.length >= config.PCS_MAX,
            lineas.length + ' de ' + store.pcs().length);
    }

    // Ninguna página, en su peor caso, puede caer en el aviso de "no cabe".
    {
        equipo({ retencion: { KuboC: [] } });
        web._reiniciar();
        web.instalar();
        const largo = 'usuario.largo.x20';
        store.agregarUsuario(largo, '1234', { nombreCompleto: 'Ñ'.repeat(config.NOMBRE_COMPLETO_MAX), cedula: '123456789012345' });
        (await import('./.build/acciones.mjs')).fijarBloqueo(true);
        store.cambiarAjuste('bloquearCopia', true);
        store.cambiarAjuste('soloPin', true);   // sus textos de la regla del PIN son los más largos
        const tP = token(pedir('/entrar', 'POST', 'pin=' + config.PIN_ADMIN_FABRICA).body);
        sesion.abrir(largo, '1234');   // para los mensajes largos de "persona usando la impresora"
        const peores = [
            ['/', 'GET', ''], ['/entrar', 'POST', 'pin=0'], ['/usuarios', 'GET', 's=' + tP], ['/nuevo', 'GET', 's=' + tP],
            ['/alta', 'POST', 's=' + tP + '&nombre=' + largo + '&pin=1234&cedula=123456789012345&pcs=' + 'Ñ'.repeat(config.PCS_TEXTO_MAX)],
            ['/usuario', 'GET', 's=' + tP + '&n=' + largo], ['/cambiar', 'POST', 's=' + tP + '&nombre=' + largo + '&a=pin&pin=1'],
            ['/contadores', 'GET', 's=' + tP], ['/ajustes', 'GET', 's=' + tP], ['/ajuste', 'POST', 's=' + tP + '&a=modo'],
            ['/ajuste', 'POST', 's=' + tP + '&a=minutos&minutos=7'], ['/pinadmin', 'POST', 's=' + tP + '&actual=1'],
            ['/copia', 'GET', 's=' + tP],
            ['/importar', 'GET', 's=' + tP], ['/estilo.css', 'GET', ''],
            ['/lista.js', 'GET', ''], ['/contadores.js', 'GET', ''], ['/csv.js', 'GET', ''], ['/copia-bajar.js', 'GET', ''], ['/copia-subir.js', 'GET', ''], ['/subir.js', 'GET', ''],
        ];
        const nocaben = peores.map(([r, m, b]) => [r + ' ' + m, pedir(r, m, b).body])
            .filter(([, cuerpo]) => /no cabe en lo que la impresora/.test(cuerpo) || web.bytesUtf8(cuerpo) > config.WEB_MAX_BYTES)
            .map(([r]) => r);
        sesion.cerrar('prueba');
        check('todas las páginas caben en su peor caso', nocaben.length === 0, nocaben.join(', '));
    }

    check('la ruta /eco describe la petición', /campos=/.test(pedir('/eco', 'GET').body));
    check('anota la petición en el diagnóstico', web.informe().join(' ').includes('app_notify'), web.informe().join(' | '));
    delete mock.pedk.net.http.Response;
    check('sin Response en el firmware no se engancha y lo dice', !web.instalar().ok);
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Copiar desde la app'); silenciar();
{
    const copia = await import('./.build/copia.mjs');

    equipo();
    hablar();
    check('sin pedk.jobs.copy no se ofrece copiar', copia.disponible() === false);
    silenciar();

    equipo({ trabajos: true });
    let volvio = 0;
    hablar();
    check('con pedk.jobs.copy sí se ofrece', copia.disponible() === true);
    silenciar();
    copia.abrirCopia(() => { volvio++; });
    hablar();
    check('la pantalla trae copias, origen y el botón', /Copias/.test(mock.textos())
        && /Automático/.test(mock.textos()) && /COPIAR/.test(mock.textos()), mock.textos());
    silenciar();

    mock.pulsar('mas');
    mock.pulsar('mas');
    mock.pulsar('origen');
    hablar();
    check('se eligen las copias y el origen', / 3 /.test(' ' + mock.textos() + ' ')
        && /Platina/.test(mock.textos()), mock.textos());
    silenciar();

    mock.pulsar('copiar');
    const t = mock.arrancados[mock.arrancados.length - 1];
    hablar();
    check('arranca el trabajo con lo que se eligió', !!t && t.tipo === 'COPY_NORMAL'
        && t.param.COPY_PARAM_COPIES === 3 && t.param.COPY_SCAN_SOURCE === 3, JSON.stringify(t));
    check('la cuota va como objeto (el firmware exige typeof object)', !!t && t.cuota === null);
    check('y la pantalla pasa a Copiando con Cancelar', /Copiando/.test(mock.textos())
        && /Cancelar/.test(mock.textos()), mock.textos());
    silenciar();

    mock.copiaAvisa('JBSts_Running');
    mock.copiaAvisa('JBSts_Finish');
    hablar();
    check('al acabar lo dice y vuelve a dejar copiar', /Copia hecha/.test(mock.textos())
        && /COPIAR/.test(mock.textos()), mock.textos());
    silenciar();

    mock.pulsar('copiar');
    mock.pulsar('cancelar');
    hablar();
    check('Cancelar se lo pide al equipo y lo cuenta', /cancelada/.test(mock.textos()), mock.textos());
    silenciar();

    // Volver no cancela: la copia sigue sola y el historial la contará igual.
    mock.pulsar('copiar');
    mock.pulsar('volver');
    hablar();
    check('Volver sale de la pantalla sin cancelar', volvio === 1, String(volvio));
    silenciar();
    mock.copiaAvisa('JBSts_Finish');

    // La impresora es de todos: al volver a abrir no se heredan las copias del anterior.
    mock.pulsar('mas');
    copia.abrirCopia(() => {});
    hablar();
    check('al abrir de nuevo vuelve a 1 copia', / 1 /.test(' ' + mock.textos() + ' ')
        && !/ 2 /.test(' ' + mock.textos() + ' '), mock.textos());
    silenciar();

    // El equipo de verdad NO deja elegir el origen: no se enseña un botón que miente.
    equipo({ trabajos: true, sinOrigenCopia: true });
    copia.abrirCopia(() => {});
    hablar();
    check('sin soporte de origen, no sale el botón y se explica', !/Platina|Automático/.test(mock.textos())
        && /alimentador si hay hojas/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('copiar');
    const t2 = mock.arrancados[mock.arrancados.length - 1];
    hablar();
    check('y el trabajo sale igual, sin ese parámetro', !!t2 && t2.param.COPY_PARAM_COPIES === 1
        && t2.param.COPY_SCAN_SOURCE === undefined, JSON.stringify(t2));
    silenciar();
    mock.copiaAvisa('JBSts_Finish');

    // DOBLE CARA: botón que recorre los cuatro modos de CopyMode y viaja en el trabajo.
    equipo({ trabajos: true, sinOrigenCopia: true });
    copia.abrirCopia(() => {});
    hablar();
    check('la pantalla trae el botón de caras, empezando en una cara', /1 cara/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('caras');
    hablar();
    check('un toque: de una cara a doble cara', /1 a 2 caras/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('copiar');
    const t3 = mock.arrancados[mock.arrancados.length - 1];
    hablar();
    check('el trabajo lleva COPY_PARAM_COPYMODE = 2', !!t3 && t3.param.COPY_PARAM_COPYMODE === 2, JSON.stringify(t3));
    silenciar();
    mock.pulsar('caras');
    hablar();
    check('con la copia en marcha no se cambian las caras', /1 a 2 caras/.test(mock.textos()), mock.textos());
    silenciar();
    mock.copiaAvisa('JBSts_Finish');
    mock.pulsar('caras');
    hablar();
    check('original a doble cara: pide el alimentador', /2 a 2 caras/.test(mock.textos())
        && /alimentador de arriba/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('caras');
    mock.pulsar('caras');
    hablar();
    check('da la vuelta a los cuatro modos', /1 cara/.test(mock.textos()) && !/ a [12] cara/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('caras');
    copia.abrirCopia(() => {});
    hablar();
    check('al abrir de nuevo vuelve a una cara', /1 cara/.test(mock.textos()) && !/ a [12] cara/.test(mock.textos()), mock.textos());
    silenciar();
    equipo({ trabajos: true, sinOrigenCopia: true, sinCarasCopia: true });
    copia.abrirCopia(() => {});
    mock.pulsar('copiar');
    const t4 = mock.arrancados[mock.arrancados.length - 1];
    hablar();
    check('sin soporte de caras no sale el botón y la copia sale igual', !/1 cara/.test(mock.textos())
        && !!t4 && t4.param.COPY_PARAM_COPYMODE === undefined, mock.textos());
    silenciar();
    mock.copiaAvisa('JBSts_Finish');

    // Equipo ocupado (start devuelve 4): se dice y no se queda colgada en Copiando.
    equipo({ trabajos: true, copiaDevuelve: 4 });
    copia.abrirCopia(() => {});
    mock.pulsar('copiar');
    hablar();
    check('si el equipo está ocupado lo dice y deja reintentar', /ocupado/.test(mock.textos())
        && /COPIAR/.test(mock.textos()), mock.textos());
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Escanear desde la app'); silenciar();
{
    const escaneo = await import('./.build/escaneo.mjs');

    equipo();
    hablar();
    check('sin pedk.jobs.scan no se ofrece escanear', escaneo.disponible() === false);
    silenciar();

    equipo({ trabajos: true });
    store.agregarUsuario('ana', '1234', { nombreCompleto: 'Ana Ruiz' });
    store.agregarUsuario('beto', '1234', { nombreCompleto: 'Beto Gil', correo: 'beto@empresa.com' });
    hablar();
    check('el correo de la ficha se guarda validado', store.usuario('beto').correo === 'beto@empresa.com'
        && store.cambiarDatosUsuario('ana', { correo: 'esto no es un correo' }).ok === false,
        JSON.stringify(store.usuario('beto')));
    check('quien no tiene correo ni carpeta sólo ve la memoria USB',
        escaneo.destinosDe('ana').map((x) => x.id).join() === 'usb', JSON.stringify(escaneo.destinosDe('ana')));
    check('quien tiene correo ve su correo', escaneo.destinosDe('beto').map((x) => x.id).join() === 'usb,correo');
    silenciar();

    // Escanear a la memoria USB.
    escaneo.abrirEscaneo('ana', () => {});
    hablar();
    check('la pantalla trae destino, formato y el botón', /Memoria USB/.test(mock.textos())
        && /PDF/.test(mock.textos()) && /ESCANEAR/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('escanear');
    const e1 = mock.arrancados[mock.arrancados.length - 1];
    hablar();
    check('arranca el escaneo a USB en PDF y blanco y negro', !!e1 && e1.tipo === 'SCAN_TO_USB'
        && e1.param.SCAN_PARAM_FILEFMTTYPE === 1 && e1.param.SCAN_PARAM_COLORTYPE === 1, JSON.stringify(e1));
    check('y la pantalla lo dice', /Escaneando/.test(mock.textos()), mock.textos());
    silenciar();
    mock.copiaAvisa('JBSts_Finish');
    hablar();
    check('al acabar dice a dónde fue', /Listo: memoria usb/.test(mock.textos()), mock.textos());
    silenciar();

    // A su correo: el destino viaja DENTRO del trabajo, no en la libreta del equipo.
    escaneo.abrirEscaneo('beto', () => {});
    mock.pulsar('destino');
    mock.pulsar('formato');
    mock.pulsar('escanear');
    const e2 = mock.arrancados[mock.arrancados.length - 1];
    const lib = mock.libretas[mock.libretas.length - 1];
    hablar();
    check('escanea al correo de la persona en JPEG', !!e2 && e2.tipo === 'SCAN_TO_EMAIL'
        && e2.param.SCAN_PARAM_FILEFMTTYPE === 0 && lib.correos.join() === 'beto@empresa.com',
        JSON.stringify(e2) + ' · ' + JSON.stringify(lib.correos));
    silenciar();
    mock.copiaAvisa('JBSts_Finish');

    // A la carpeta compartida: cada persona en su subcarpeta, sin dar de alta a nadie.
    (await import('./.build/acciones.mjs')).fijarCarpetaEscaneo({
        servidor: '192.168.0.50', ruta: '/escaneos/', usuario: 'escaner', clave: 'x1', puerto: '445',
    });
    hablar();
    check('la carpeta se guarda normalizada', JSON.stringify(store.carpetaEscaneo())
        === JSON.stringify({ servidor: '192.168.0.50', ruta: '/escaneos/', usuario: 'escaner', clave: 'x1', puerto: 445 }),
        JSON.stringify(store.carpetaEscaneo()));
    check('y ahora todos ven "Mi carpeta"', escaneo.destinosDe('ana').map((x) => x.id).join() === 'usb,carpeta');
    silenciar();
    escaneo.abrirEscaneo('ana', () => {});
    mock.pulsar('destino');
    mock.pulsar('escanear');
    const e3 = mock.arrancados[mock.arrancados.length - 1];
    const lib3 = mock.libretas[mock.libretas.length - 1];
    hablar();
    check('escanea a la subcarpeta de esa persona', !!e3 && e3.tipo === 'SCAN_TO_SMB'
        && lib3.smb[0].host === '192.168.0.50' && lib3.smb[0].ruta === '/escaneos/ana'
        && lib3.smb[0].login === 'escaner' && lib3.smb[0].puerto === 445, JSON.stringify(lib3.smb));
    silenciar();
    mock.copiaAvisa('JBSts_Finish');

    // Sin servidor no hay carpeta: media configuración es peor que ninguna.
    (await import('./.build/acciones.mjs')).fijarCarpetaEscaneo({ ruta: '/x', usuario: 'y' });
    hablar();
    check('una carpeta sin servidor no se guarda', store.carpetaEscaneo() === null);
    silenciar();

    // Varias páginas desde el cristal: el equipo se queda esperando y hay que
    // contestarle. Sin esto el trabajo se quedaba abierto para siempre (medido: 62 s).
    escaneo.abrirEscaneo('ana', () => {});
    mock.pulsar('escanear');
    mock.copiaAvisa('JBSts_Running');
    hablar();
    check('mientras escanea ofrece otra página o terminar', /Otra página/.test(mock.textos())
        && /TERMINAR/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('otra');
    hablar();
    check('"Otra página" se lo pide al equipo', mock.seguidos.join() === 'continue', mock.seguidos.join());
    silenciar();
    mock.pulsar('terminar');
    mock.copiaAvisa('JBSts_Finish');
    hablar();
    check('TERMINAR cierra el trabajo y avisa de dónde quedó',
        mock.seguidos.join() === 'continue,finish' && /Listo: memoria usb/.test(mock.textos()), mock.textos());
    silenciar();

    /*
     * El escáner LEE EN COLOR aunque la impresora sólo imprima en negro: el
     * `Color: false` de las capacidades es de la impresión. Hasta el 25-09-2026 esta
     * pantalla escaneaba todo en blanco y negro por creer lo contrario.
     */
    escaneo.abrirEscaneo('ana', () => {});
    mock.pulsar('color');
    mock.pulsar('color');
    hablar();
    check('se puede elegir color', /Color/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('escanear');
    const eColor = mock.arrancados[mock.arrancados.length - 1];
    hablar();
    check('y el escaneo sale en color (ColorType 3)', eColor.param.SCAN_PARAM_COLORTYPE === 3,
        JSON.stringify(eColor.param));
    silenciar();
    mock.pulsar('terminar');
    mock.copiaAvisa('JBSts_Finish');
    escaneo.abrirEscaneo('ana', () => {});
    mock.pulsar('escanear');
    const eBn = mock.arrancados[mock.arrancados.length - 1];
    hablar();
    check('al abrir de nuevo vuelve a blanco y negro (ficheros pequeños)',
        eBn.param.SCAN_PARAM_COLORTYPE === 1, JSON.stringify(eBn.param));
    silenciar();
    mock.pulsar('terminar');
    mock.copiaAvisa('JBSts_Finish');

    // Doble cara: apagada de fábrica; se elige en cada escaneo y no se queda puesta.
    hablar();
    check('de fábrica se escanea a una cara, como siempre', eBn.param.SCAN_PARAM_AUTODUPLEX === false
        && /1 cara/.test(mock.textos()), JSON.stringify(eBn.param) + ' ' + mock.textos());
    silenciar();
    escaneo.abrirEscaneo('ana', () => {});
    mock.pulsar('caras');
    hablar();
    check('se puede elegir doble cara, y dice dónde poner las hojas', /2 caras/.test(mock.textos())
        && /alimentador/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('escanear');
    const eDoble = mock.arrancados[mock.arrancados.length - 1];
    mock.pulsar('caras');
    hablar();
    check('el escaneo sale con doble cara (AutoDuplex true)', eDoble.param.SCAN_PARAM_AUTODUPLEX === true,
        JSON.stringify(eDoble.param));
    check('con el escaneo en marcha no se puede cambiar', /2 caras/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('terminar');
    mock.copiaAvisa('JBSts_Finish');
    escaneo.abrirEscaneo('ana', () => {});
    mock.pulsar('escanear');
    const eUna = mock.arrancados[mock.arrancados.length - 1];
    hablar();
    check('al abrir de nuevo vuelve a una cara', eUna.param.SCAN_PARAM_AUTODUPLEX === false && /1 cara/.test(mock.textos()),
        JSON.stringify(eUna.param) + ' ' + mock.textos());
    silenciar();
    mock.pulsar('terminar');
    mock.copiaAvisa('JBSts_Finish');

    // Mientras el equipo guarda no debe haber botones que invitar a pulsar dos veces:
    // el 25-09-2026 `finish()` tardó ~50 s y la persona lo pulsó tres veces.
    mock.pulsar('escanear');
    mock.copiaAvisa('JBSts_Running');
    const antesSeguidos = mock.seguidos.length;
    mock.pulsar('terminar');
    hablar();
    check('mientras guarda no ofrece TERMINAR otra vez', !/TERMINAR/.test(mock.textos())
        && /Guardando el documento/.test(mock.textos()), mock.textos());
    check('y no se le pide dos veces al equipo', mock.seguidos.length === antesSeguidos + 1,
        mock.seguidos.slice(antesSeguidos).join());
    silenciar();
    mock.copiaAvisa('JBSts_Finish');

    // Si el equipo cancela solo (sin que nadie pulse Cancelar) no se dice "cancelado":
    // pasó de verdad el 25-09-2026 y el mensaje despistaba.
    escaneo.abrirEscaneo('ana', () => {});
    mock.pulsar('escanear');
    mock.copiaAvisa('JBSts_Cancelling');
    hablar();
    check('si lo para el equipo, se dice que fue el equipo', /El equipo paró/.test(mock.textos()), mock.textos());
    silenciar();
    mock.pulsar('escanear');
    mock.pulsar('cancelar');
    hablar();
    check('y si lo para la persona, se dice cancelado', /Escaneo cancelado/.test(mock.textos()), mock.textos());
    silenciar();

    // Escáner ocupado.
    equipo({ trabajos: true, copiaDevuelve: 4 });
    escaneo.abrirEscaneo('ana', () => {});
    mock.pulsar('escanear');
    hablar();
    check('si el escáner está ocupado lo dice y deja reintentar', /ocupado/.test(mock.textos())
        && /ESCANEAR/.test(mock.textos()), mock.textos());
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Lo que el equipo cuenta por su cuenta (canal de estados)'); silenciar();
{
    const estados = await import('./.build/estados.mjs');
    const escaneo = await import('./.build/escaneo.mjs');

    hablar();
    check('traduce lo que le sirve a la persona',
        /siguiente/.test(estados.mensajeDe('PEDK_SID_I_SCAN_NEXT_PAGE_WAITING').texto)
        && /Correo enviado/.test(estados.mensajeDe('PEDK_SID_I_SCAN_OUT_TO_EML_SUCCESS').texto),
        JSON.stringify(estados.mensajeDe('PEDK_SID_I_SCAN_NEXT_PAGE_WAITING')));
    check('los atascos y las tapas van por familias, no uno a uno',
        /atascada/.test(estados.mensajeDe('PEDK_SID_E_SCAN_PAPER_JAM_HEAD_NOT_REACH_EXIT').texto)
        && /tapa/.test(estados.mensajeDe('PEDK_SID_E_SCAN_FB_COVER_OPEN').texto));
    check('lo que no le sirve a nadie no se enseña', estados.mensajeDe('PEDK_SID_I_SCAN_IDLE') === null);
    check('un fallo se marca como tal', estados.mensajeDe('PEDK_SID_E_SCAN_ADF_PAPER_OUT').nivel === 'malo');
    // Los que mandó el equipo de verdad el 25-09-2026, incluido el del USB que falta.
    check('traduce los que manda ESTE equipo',
        /No hay memoria USB/.test(estados.mensajeDe('PEDK_SID_E_SCAN_TO_FILE_UDISK_SPACE_OVERSIZE').texto)
        && estados.mensajeDe('PEDK_SID_I_SCAN_SAVE_TO_UDISK').nivel === 'ok'
        && estados.mensajeDe('PEDK_SID_W_INPUT_TRAY2_FEW') !== null);
    silenciar();

    equipo({ trabajos: true });
    estados.iniciar();
    hablar();
    check('se engancha al canal del equipo', estados.disponible() === true);
    silenciar();

    // Lo que de verdad arregla esto: la pantalla dice lo que pasa, no lo que suponemos.
    escaneo.abrirEscaneo('ana', () => {});
    mock.pulsar('escanear');
    mock.estado('PEDK_SID_I_SCAN_NEXT_PAGE_WAITING');
    hablar();
    check('mientras escanea, avisa de que espera la hoja siguiente',
        /hoja siguiente/.test(mock.textos()), mock.textos());
    silenciar();

    // Y lo más importante: el correo que NO salió deja de parecer un "Listo".
    mock.pulsar('terminar');
    mock.estado('PEDK_SID_I_SCAN_OUT_TO_EML_CANCEL');
    hablar();
    check('si el envío falla, se dice y no se queda en "guardando"',
        /NO se pudo enviar el correo/.test(mock.textos()) && !/Guardando el documento/.test(mock.textos()),
        mock.textos());
    silenciar();
    mock.copiaAvisa('JBSts_Finish');

    // El equipo devuelve 'EINVALIDPARAM' en vez de una lista: no se recorre letra a
    // letra (el panel llegó a enseñar "WARNING: E,I,N,V,A,L,I,D,P,A,R,A,M").
    mock.pedk.device.status.getStatusIdList = () => 'EINVALIDPARAM';
    hablar();
    check('un error en vez de lista no se parte en letras',
        !estados.informe().some((l) => /E,I,N/.test(l)), estados.informe().join(' | '));
    silenciar();

    // Un firmware sin canal de estados: ni se engancha ni estorba.
    equipo({ trabajos: true, sinEstados: true });
    hablar();
    check('sin canal de estados no se rompe nada', estados.disponible() === false
        && estados.informe().some((l) => /NO existe/.test(l)), estados.informe().join(' | '));
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Restablecer el PIN de admin (código de Soprint)'); silenciar();
{
    const { createHash, createHmac } = await import('crypto');
    const sha = await import('./.build/sha256.mjs');
    const rescate = await import('./.build/rescate.mjs');
    const { codigo } = await import('../herramientas/codigo-pin-admin.mjs');
    const CLAVE = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    hablar();
    const textos = ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(200)];
    check('el SHA-256 de la app da lo mismo que el de Node',
        textos.every((t) => sha.hex(sha.sha256(sha.bytesDe(t))) === createHash('sha256').update(t, 'latin1').digest('hex')));
    check('y el HMAC también (clave corta y clave de más de 64 bytes)',
        [CLAVE, 'k'.repeat(100)].every((k) => sha.hex(sha.hmacSha256(sha.bytesDe(k), sha.bytesDe('vizo|X|1')))
            === createHmac('sha256', Buffer.from(k, 'latin1')).update('vizo|X|1', 'latin1').digest('hex')));
    const muestras = [['CV3DV0004X', '482173'], ['cv3dv0004x', '100000'], ['AB12', '999999']];
    check('la app y la herramienta de Soprint calculan el mismo código',
        muestras.every(([s, q]) => rescate.respuesta(CLAVE, s, q) === codigo(CLAVE, s, q)),
        muestras.map(([s, q]) => rescate.respuesta(CLAVE, s, q) + '/' + codigo(CLAVE, s, q)).join(' '));
    check('el código tiene 6 cifras', /^\d{6}$/.test(rescate.respuesta(CLAVE, 'CV3DV0004X', '482173')));
    const gen = await import('../herramientas/hacer-generador.mjs');
    const respuestaPagina = new Function(gen.scriptCalculo() + '\nreturn respuesta;')();
    check('la página del generador calcula lo mismo que la app',
        muestras.every(([s, q]) => respuestaPagina(CLAVE, s, q) === codigo(CLAVE, s, q)));
    check('y lleva la clave dentro', gen.construir(CLAVE).indexOf(JSON.stringify(CLAVE)) >= 0);
    check('otra serie u otra solicitud dan otro código',
        rescate.respuesta(CLAVE, 'CV3DV0004X', '482173') !== rescate.respuesta(CLAVE, 'CV3DV0004Y', '482173')
        && rescate.respuesta(CLAVE, 'CV3DV0004X', '482173') !== rescate.respuesta(CLAVE, 'CV3DV0004X', '482174'));
    silenciar();

    delete globalThis.__CLAVE_RESCATE__;
    equipo();
    hablar();
    check('sin clave compilada no se ofrece', rescate.disponible() === false);
    check('y ningún código entra', rescate.comprobar('000000').ok === false);
    silenciar();

    globalThis.__CLAVE_RESCATE__ = CLAVE;
    equipo();
    store.cambiarPinAdmin('7777');
    store.agregarUsuario('ana', '4321');
    store.contar('ana', { tipo: 'PRINT', paginas: 3 });
    const antes = JSON.stringify({ u: store.usuarios(), c: store.contadores() });
    let aviso = 'no volvió';
    rescate.abrirRescate((a) => { aviso = a; });
    const sol = rescate.solicitud();
    hablar();
    check('la pantalla da la serie del equipo y la solicitud', /CV3DV0004X/.test(mock.textos())
        && mock.textos().indexOf(sol.slice(0, 3) + ' ' + sol.slice(3)) >= 0, mock.textos());
    check('la solicitud es de 6 cifras', /^[1-9]\d{5}$/.test(sol), sol);
    silenciar();

    const malo = rescate.respuesta(CLAVE, 'CV3DV0004X', sol) === '123456' ? '654321' : '123456';
    malo.split('').forEach((c) => mock.pulsar(c));
    mock.pulsar('OK');
    hablar();
    check('un código malo no entra y lo dice', /incorrecto/.test(mock.textos()) && store.esPinAdmin('7777'), mock.textos());
    check('la solicitud no cambia por un fallo', rescate.solicitud() === sol);
    silenciar();

    const bueno = codigo(CLAVE, 'CV3DV0004X', sol);
    bueno.split('').forEach((c) => mock.pulsar(c));
    mock.pulsar('OK');
    hablar();
    check('con el código de Soprint el PIN de admin vuelve al de fábrica',
        store.esPinAdmin(config.PIN_ADMIN_FABRICA) && !store.esPinAdmin('7777'));
    check('y vuelve a la pantalla del PIN avisándolo', /restablecido/.test(String(aviso)), aviso);
    check('usuarios y contadores siguen igual', JSON.stringify({ u: store.usuarios(), c: store.contadores() }) === antes);
    check('queda la fecha para Ajustes', /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(String(store.pinRestablecido())), store.pinRestablecido());
    check('el mismo código ya no vale: la solicitud cambió',
        rescate.solicitud() !== sol && rescate.comprobar(bueno).ok === false);
    silenciar();

    // Cinco fallos: la solicitud se anula y hay que esperar, aunque luego se acierte.
    store.cambiarPinAdmin('7777');
    const sol2 = rescate.solicitud();
    const t0 = 1e12;
    for (let i = 0; i < config.INTENTOS_MAX; i++) {
        rescate.comprobar(rescate.respuesta(CLAVE, 'CV3DV0004X', sol2) === '000000' ? '111111' : '000000', t0);
    }
    const tras = rescate.solicitud();
    hablar();
    check('tras cinco fallos la solicitud se anula', tras !== sol2);
    check('y mientras dura la espera ni el código bueno entra',
        rescate.comprobar(codigo(CLAVE, 'CV3DV0004X', tras), t0 + 1000).ok === false && store.esPinAdmin('7777'));
    check('pasada la espera, el código de la nueva solicitud sí',
        rescate.comprobar(codigo(CLAVE, 'CV3DV0004X', tras), t0 + config.BLOQUEO_INTENTOS_MS + 1).ok === true);
    silenciar();

    // Sobrevive a guardar y releer, y a una copia de seguridad.
    store._recargar();
    hablar();
    check('la fecha del restablecimiento se guarda', !!store.pinRestablecido());
    silenciar();

    // Un firmware que no da la serie: se enseña "?" y la cuenta sigue funcionando.
    equipo({ serie: 'EINVALIDPARAM' });
    hablar();
    check('sin serie legible se enseña "?"', rescate.serie() === '?');
    silenciar();
}

/* ------------------------------------------------------------------ */
hablar(); console.log('· Monitoreo remoto: leer consumibles y mandarlos (fase 1)'); silenciar();
{
    const monitoreo = await import('./.build/monitoreo.mjs');
    const estados = await import('./.build/estados.mjs');
    const diagnostico = await import('./.build/diagnostico.mjs');

    equipo({ trabajos: true });
    estados.iniciar();
    mock.estado('PEDK_SID_W_PRINT_TONER_NEAR_EMPTY_K');
    mock.estado('PEDK_SID_W_PRINT_FUSER_NEAR_LIFE_END');
    mock.estado('PEDK_SID_W_PRINT_TONER_NEAR_EMPTY_K', true);
    const l = monitoreo.leer();
    const i = l.informe;
    hablar();
    check('lee la serie y el modelo', i.serie === 'CV3DV0004X' && /BM5220ADW/.test(i.modelo), JSON.stringify(i));
    check('el % llega como texto y se manda como número', i.toner.pct === 62 && i.tambor.pct === 80, JSON.stringify(i.toner));
    check('los estados del tóner y el tambor', i.toner.estado === 0 && i.tambor.estado === 0);
    check('los contadores que da el equipo, y no los que devuelven error',
        i.cont.hojas === 12345 && i.cont.a4 === 9000 && !('carta' in i.cont), JSON.stringify(i.cont));
    check('manda los avisos levantados ahora, no los ya retirados',
        i.estados.join() === 'PEDK_SID_W_PRINT_FUSER_NEAR_LIFE_END', JSON.stringify(i.estados));
    check('lo crudo de cada lectura queda para el log', l.crudo.some(([k, v]) => k === 'carta' && /EINVALIDPARAM/.test(v)));
    check('el informe es pequeño', JSON.stringify(i).length < 900, JSON.stringify(i).length);
    silenciar();

    // Un firmware que no trae nada de esto: no lanza, manda nulls.
    equipo({ sinConsumibles: true, consumibles: { tonerEstado: 'EOPNOTSUPP' } });
    const v = monitoreo.leer().informe;
    hablar();
    check('sin DeviceInfo no lanza y deja los % vacíos',
        v.toner.pct === null && v.toner.estado === null && Object.keys(v.cont).length === 0, JSON.stringify(v));
    // Así está la BM5220ADW (07-10-2026): sin DeviceInfo. El % sale de su web propia;
    // ésta es la respuesta REAL de /shtml/omDB.shtml?DEVICE leída con curl.
    const OMDB = readFileSync(join(aqui, 'fixtures', 'omDB-DEVICE.txt'), 'utf8');
    const om = monitoreo.leerOmDB(OMDB);
    check('lee la página del equipo (valores en base64)',
        om.TonerRemain === '76' && om.drumRemain === '98' && om.CartridgeType === 'TLB5220' && om.expectedPrintNum === '776',
        JSON.stringify(om));
    check('base64 sin atob', monitoreo.base64('VExCNTIyMA==') === 'TLB5220' && monitoreo.base64('My5ILjEuMg==') === '3.H.1.2');
    check('un error no se toma por número',
        monitoreo.numero('EINVALIDPARAM') === null && monitoreo.numero('80') === 80 && monitoreo.numero('75%') === 75);
    silenciar();

    // El envío: POST al servidor con la clave.
    equipo({ red: { respuestas: { '/api/v1/reporte': { code: 200, body: {} } } } });
    let res = null;
    monitoreo.enviar('http://pc:8290/api/v1/reporte', monitoreo.leer().informe, (r) => { res = r; });
    const p = mock.peticiones().slice(-1)[0];
    hablar();
    check('manda el informe por POST', p && p.method === 'POST' && p.cuerpo && p.cuerpo.serie === 'CV3DV0004X', JSON.stringify(p));
    check('y avisa de que llegó', res && res.ok === true, JSON.stringify(res));
    silenciar();

    equipo({ red: { caida: true } });
    res = null;
    monitoreo.enviar('http://pc:8290/api/v1/reporte', {}, (r) => { res = r; });
    hablar();
    check('si el PC no está, lo dice sin lanzar', res && res.ok === false, JSON.stringify(res));
    silenciar();

    // La web del equipo completa el informe: % de tóner y tambor, modelos, hojas.
    equipo({ sinConsumibles: true, red: { respuestas: { '/shtml/omDB.shtml?DEVICE': { code: 200, body: OMDB } } } });
    let w = null;
    const inf = monitoreo.leer().informe;
    monitoreo.leerWebEquipo(inf, (r) => { w = r; });
    hablar();
    check('con la web del equipo llegan el % de tóner y tambor',
        w && w.ok && inf.toner.pct === 76 && inf.tambor.pct === 98, JSON.stringify(w) + ' ' + JSON.stringify(inf.toner));
    check('y el modelo de cartucho y tambor, y las hojas que quedan',
        inf.toner.modelo === 'TLB5220' && inf.tambor.modelo === 'DLB5220' && inf.toner.hojasRestantes === 776
        && inf.tambor.hojas === 480 && inf.cobertura === 8 && inf.fw.dc === '3.H.1.2' && inf.cont.total === 814,
        JSON.stringify(inf));
    check('la pide al propio equipo', mock.peticiones().some((x) => x.url === 'http://127.0.0.1/shtml/omDB.shtml?DEVICE' && x.method === 'GET'));
    silenciar();

    // Si fetchData entrega el cuerpo como objeto (no medido aún), no se inventa nada.
    equipo({ sinConsumibles: true, red: { respuestas: { '/shtml/omDB.shtml?DEVICE': { code: 200, body: {} } } } });
    w = null;
    const inf2 = monitoreo.leer().informe;
    monitoreo.leerWebEquipo(inf2, (r) => { w = r; });
    hablar();
    check('si la web no da texto, falla limpio y el informe sigue sin %', w && w.ok === false && inf2.toner.pct === null, JSON.stringify(w));
    silenciar();

    // MEDIDO 07-10-2026: por 127.0.0.1 el equipo da code -2 sin cuerpo. Se prueba su IP.
    equipo({ sinConsumibles: true, red: { respuestas: {
        'http://127.0.0.1/shtml/omDB.shtml?DEVICE': { code: -2, body: undefined },
        'http://192.168.0.102/shtml/omDB.shtml?DEVICE': { code: 200, body: OMDB },
    } } });
    w = null;
    const inf3 = monitoreo.leer().informe;
    monitoreo.leerWebEquipo(inf3, (r) => { w = r; });
    hablar();
    check('si 127.0.0.1 no contesta, prueba la IP del equipo', w && w.ok && /192\.168\.0\.102/.test(w.detalle) && inf3.toner.pct === 76, JSON.stringify(w));
    check('y manda la IP local del equipo', inf3.ipLocal === '192.168.0.102');
    const antes = mock.peticiones().length;
    monitoreo.leerWebEquipo(monitoreo.leer().informe, () => {});
    check('la próxima vez va directo a la que funcionó',
        mock.peticiones().slice(antes)[0].url === 'http://192.168.0.102/shtml/omDB.shtml?DEVICE', JSON.stringify(mock.peticiones().slice(antes)));
    silenciar();

    // Desde el panel: Diagnóstico > Consumibles lee el SDK, la web, y manda la prueba.
    equipo({ sinConsumibles: true, red: { respuestas: {
        '/api/v1/reporte': { code: 200, body: {} },
        '/shtml/omDB.shtml?DEVICE': { code: 200, body: OMDB },
    } } });
    diagnostico.abrirDiagnostico(() => {});
    mock.pulsar('consumibles');
    hablar();
    check('Consumibles enseña lo del SDK al momento', /Equipo: Pantum BM5220ADW/.test(mock.textos()), mock.textos());
    silenciar();
    await esperar(400);
    hablar();
    check('luego el tóner de la web, y manda UN informe al PC de pruebas',
        /Tóner: 76% · estado 0 · TLB5220/.test(mock.textos())
        && mock.peticiones().filter((x) => x.url === config.MONITOREO_URL_PRUEBA).length === 1
        && /Envío OK/.test(mock.textos()), mock.textos());
    const enviado = mock.peticiones().find((x) => x.url === config.MONITOREO_URL_PRUEBA);
    check('el informe enviado lleva el % de la web', enviado && enviado.cuerpo.toner.pct === 76, JSON.stringify(enviado && enviado.cuerpo));
    silenciar();
}

hablar();
console.log('\n' + ok + ' bien, ' + fallos + ' mal\n');
if (fallos > 0) {
    console.log('--- consola de la app ---\n' + consola.slice(-40).join('\n'));
}
process.exit(fallos > 0 ? 1 : 0);
