/**
 * Cambios de ajustes que tocan el EQUIPO, compartidos por el panel (ajustes.js) y la
 * web (web.js). Cambiar el modo o el bloqueo no es sólo guardar un valor: hay que
 * dejar los interruptores de la impresora como corresponde, y si no se puede, deshacer
 * (un bloqueo a medias es peor que ninguno: da falsa seguridad). Esa lógica vive aquí
 * una sola vez para que el panel y la web no puedan acabar haciendo cosas distintas.
 *
 * Cada acción devuelve {ok, texto, nivel} — nivel: 'ok' | 'aviso' | 'error' — y quien
 * la llama decide cómo enseñarlo.
 */
import { config } from './config.js';
import * as store from './store.js';
import * as cerradura from './cerradura.js';
import * as sesion from './sesion.js';
import * as retencion from './retencion.js';

const oyentes = [];

/** Para que la pantalla de inicio se entere de un cambio hecho desde la web. */
export function alCambiar(fn) {
    oyentes.push(fn);
}

function avisar() {
    oyentes.forEach((fn) => {
        try { fn(); } catch (e) { console.log('[acciones] oyente: ' + (e && e.message)); }
    });
}

function res(ok, texto, nivel) {
    return { ok, texto, nivel: nivel || (ok ? 'ok' : 'error') };
}

/**
 * Con alguien usando la impresora, cambiar modo o bloqueo le cerraría la puerta a
 * mitad de su trabajo (reposo() bloquea como si no hubiera nadie). En el panel no pasa
 * porque para entrar en Ajustes no puede haber una sesión abierta; en la web sí.
 */
function ocupada() {
    return sesion.activa()
        ? res(false, 'Hay una persona usando la impresora (' + sesion.usuario() + '). Inténtelo en unos minutos.')
        : null;
}

export function fijarBloqueo(encender) {
    const a = store.ajustes();
    if (!!encender === !!a.bloqueoActivo) {
        return res(true, encender ? 'El bloqueo ya estaba encendido' : 'El bloqueo ya estaba apagado', 'aviso');
    }
    if (!encender) {
        store.cambiarAjuste('bloqueoActivo', false);
        const r = cerradura.abrir();
        avisar();
        return r.ok ? res(true, 'Bloqueo apagado: cualquiera imprime', 'aviso') : res(false, r.resumen);
    }
    // Apagar con alguien dentro no le hace daño (sólo abre); encender, sí.
    const o = ocupada();
    if (o) return o;
    if (store.usuarios().filter((u) => u.activo !== false).length === 0) {
        return res(false, 'Dé de alta al menos un usuario antes');
    }
    store.cambiarAjuste('bloqueoActivo', true);
    const r = sesion.reposo();
    if (!r.ok) {
        store.cambiarAjuste('bloqueoActivo', false);
        cerradura.abrir();
        avisar();
        return res(false, 'No se pudo bloquear: ' + r.resumen);
    }
    avisar();
    return a.modo === 'retencion'
        ? res(true, 'Activo: sólo se imprime con usuario y PIN')
        : res(true, 'Bloqueado. Compruébelo con Diagnóstico > Probar');
}

export function fijarModo(modo) {
    if (modo !== 'sesion' && modo !== 'retencion') {
        return res(false, 'Modo desconocido');
    }
    if (store.ajustes().modo === modo) {
        return res(true, 'Ya estaba en modo ' + (modo === 'sesion' ? 'sesión' : 'retención'), 'aviso');
    }
    const o = ocupada();
    if (o) return o;
    let r;
    if (modo === 'sesion') {
        store.cambiarAjuste('modo', 'sesion');
        r = res(true, 'Modo sesión: se desbloquea al entrar');
    } else {
        let d = retencion.disponible();
        if (!d.ok) {
            retencion.encenderFuncion();
            d = retencion.disponible();
        }
        if (!d.ok) {
            return res(false, 'Este equipo no retiene: ' + d.detalle);
        }
        store.cambiarAjuste('modo', 'retencion');
        // Saber qué cajones hay YA, antes de que lleguen documentos (ver retencion.ponerAlDia).
        try { retencion.ponerAlDia('al pasar a retención'); } catch (e) { /* se intentará al consultar */ }
        r = res(true, 'Modo retención: el PC envía como confidencial');
    }
    sesion.reposo();
    avisar();
    return r;
}

/**
 * Impresión desde PC libre y contada por PC (sólo modo sesión). Cambia lo que se
 * bloquea fuera de sesión: la red se abre o se cierra; USB, copia y escaneo, igual.
 */
export function fijarImpresionPorPc(activa) {
    const a = store.ajustes();
    if (!!activa === !!a.impresionPorPc) {
        return res(true, activa ? 'Ya estaba contando por PC' : 'Ya pedía PIN para imprimir', 'aviso');
    }
    const o = ocupada();
    if (o) return o;
    store.cambiarAjuste('impresionPorPc', !!activa);
    const r = sesion.reposo();
    avisar();
    if (!r.ok) {
        return res(false, 'Guardado, pero el equipo no confirmó: ' + r.resumen);
    }
    if (!activa) {
        return res(true, 'Imprimir desde PC vuelve a pedir PIN');
    }
    return a.modo === 'sesion'
        ? res(true, 'Imprimir desde PC: libre, contado por PC. Asigne cada PC a su usuario.')
        : res(true, 'Guardado: se aplicará en modo sesión', 'aviso');
}

export function fijarMinutosSesion(minutos) {
    const n = Number(minutos);
    if (config.MINUTOS_SESION_OPCIONES.indexOf(n) < 0) {
        return res(false, 'Duración no válida');
    }
    store.cambiarAjuste('minutosSesion', n);
    return res(true, 'Sesión de ' + n + ' min');
}

export function fijarBloqueoCopia(bloquear) {
    const a = store.ajustes();
    store.cambiarAjuste('bloquearCopia', !!bloquear);
    if (!a.bloqueoActivo) {
        return res(true, bloquear ? 'Copia con PIN: se aplicará al encender el bloqueo' : 'Copia libre', 'aviso');
    }
    const r = bloquear ? cerradura.cerrar({ impresion: false, copia: true }) : cerradura.abrir({ impresion: false, copia: true });
    avisar();
    return res(r.ok, r.resumen);
}

/**
 * El escaneo, igual que la copia. Sus interruptores existen en este equipo
 * (medido 24-09-2026), pero que se lean apagados no prueba que el equipo se niegue a
 * escanear: hay que probarlo con una hoja.
 */
export function fijarBloqueoEscaneo(bloquear) {
    const a = store.ajustes();
    store.cambiarAjuste('bloquearEscaneo', !!bloquear);
    if (!a.bloqueoActivo) {
        return res(true, bloquear ? 'Escaneo con PIN: se aplicará al encender el bloqueo' : 'Escaneo libre', 'aviso');
    }
    const que = { impresion: false, copia: false, escaneo: true };
    const r = bloquear ? cerradura.cerrar(que) : cerradura.abrir(que);
    avisar();
    return res(r.ok, r.resumen);
}

/**
 * Entrar sólo con el PIN, sin escribir el usuario. No toca el equipo: sólo cambia la
 * pantalla de entrada. Los PIN que ya existen no se pueden comprobar (se guardan
 * mezclados con el nombre), así que se recuerda la regla: si dos coinciden, el panel
 * no deja entrar a ninguno de los dos.
 */
export function fijarSoloPin(activo) {
    store.cambiarAjuste('soloPin', !!activo);
    avisar();
    return activo ? res(true, 'Sólo PIN: cada PIN de ' + config.PIN_SOLO + ' dígitos y distinto', 'aviso')
        : res(true, 'Entrada con usuario y PIN');
}

/**
 * La carpeta compartida a donde van los escaneos. Pasar algo sin servidor la quita,
 * y entonces nadie ve "Mi carpeta".
 */
export function fijarCarpetaEscaneo(datos) {
    const c = store.normalizarCarpeta(datos);
    store.cambiarAjuste('carpetaEscaneo', c);
    avisar();
    return c ? res(true, 'Carpeta guardada: ' + c.servidor) : res(true, 'Carpeta quitada', 'aviso');
}

export function desbloquearTodo() {
    store.cambiarAjuste('bloqueoActivo', false);
    const r = cerradura.abrir();
    avisar();
    return r.ok ? res(true, 'Equipo desbloqueado y bloqueo apagado') : res(false, r.resumen);
}
