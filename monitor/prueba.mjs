/**
 * Pruebas del monitor:   node monitor/prueba.mjs   (también corre con `npm test`)
 * Levanta el servidor de verdad en un puerto libre con una carpeta de datos temporal.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { traducir } from './lib/estados.mjs';
import { validarInforme } from './lib/informe.mjs';
import { pronosticar, recambios, hojasDiarias, vista } from './lib/analisis.mjs';

const AQUI = dirname(fileURLToPath(import.meta.url));
let ok = 0, mal = 0;
function check(nombre, cond, detalle) {
    if (cond) { ok++; console.log('  OK    ' + nombre); } else { mal++; console.log('  FALLA ' + nombre + (detalle !== undefined ? ' -> ' + detalle : '')); }
}
const DIA = 86400000;

console.log('· Monitor: traducción de estados');
check('el fusor cerca del fin de vida es un aviso del fusor',
    traducir('PEDK_SID_W_PRINT_FUSER_NEAR_LIFE_END').pieza === 'fusor' && traducir('PEDK_SID_W_PRINT_FUSER_NEAR_LIFE_END').nivel === 'aviso');
check('un fallo del termistor es una FALLA del fusor', traducir('F_PRINT_FUSER_THERMISTOR_ERROR').nivel === 'falla' && traducir('F_PRINT_FUSER_THERMISTOR_ERROR').pieza === 'fusor');
check('tóner casi agotado no se confunde con agotado', traducir('W_PRINT_TONER_NEAR_EMPTY_K').texto === 'Tóner casi agotado' && traducir('E_PRINT_TONER_EMPTY_K').texto === 'Tóner agotado');
check('residual y rodillo', traducir('W_PRINT_WASTE_TONER_NEAR_FULL').pieza === 'residual' && traducir('W_PRINT_REALAY_ROLLER_NEAR_LIFE_END').pieza === 'rodillo');
check('un estado desconocido usa el texto de Pantum', traducir('E_PRINT_VIDEO_BANDING').texto !== '' && traducir('W_ALGO_NUEVO').texto === 'algo nuevo');

console.log('· Monitor: validar lo que llega');
check('sin serie no entra', validarInforme({ toner: { pct: 5 } }) === null);
check('una serie con caracteres raros no entra', validarInforme({ serie: '../../x' }) === null);
const v = validarInforme({ serie: 'AB123', toner: { pct: 150, estado: 0 }, cont: { hojas: 9, a4: 7, '__proto__': 1, x: 'y' }, estados: ['PEDK_SID_W_X', '<script>'] });
check('un % imposible se descarta', v.toner.pct === null);
check('sólo contadores numéricos con nombre limpio', JSON.stringify(v.cont) === '{"hojas":9,"a4":7}', JSON.stringify(v.cont));
check('los estados se limpian y pierden el prefijo', v.estados.join() === 'W_X', v.estados.join());

console.log('· Monitor: pronósticos');
const t0 = Date.UTC(2026, 9, 1);
const lect = [];
for (let d = 0; d <= 10; d++) lect.push({ t: t0 + d * DIA, toner: 100 - d * 5, hojas: 1000 + d * 100 });
const p = pronosticar(lect, 'toner', t0 + 10 * DIA);
check('5 %/día con 50 % = 10 días', p && p.dias === 10 && p.porDia === 5, JSON.stringify(p));
check('hojas que le quedan: 20 hojas por 1 % x 50 %', p && p.hojasRestantes === 1000, JSON.stringify(p));
const conCambio = lect.concat([{ t: t0 + 11 * DIA, toner: 100, hojas: 2100 }, { t: t0 + 13 * DIA, toner: 90, hojas: 2300 }]);
const p2 = pronosticar(conCambio, 'toner', t0 + 13 * DIA);
check('tras un cartucho nuevo sólo cuenta el tramo nuevo', p2 && p2.dias === 18, JSON.stringify(p2));
check('se detecta el cambio de cartucho', recambios(conCambio, 'toner').length === 1);
check('sin un día de historia no se pronostica', pronosticar(lect.slice(0, 1), 'toner') === null);
check('hojas por día', hojasDiarias(lect, 30, t0 + 10 * DIA).slice(1).every((x) => x.hojas === 100));

console.log('· Monitor: datos de la web del equipo');
{
    const inf = validarInforme({ serie: 'CV3DV0004X', toner: { pct: 12, estado: 0, modelo: 'TLB5220', hojasRestantes: 300, hojas: 2700 }, tambor: { pct: 98, estado: 0, modelo: 'DLB5220', hojas: 480 } });
    check('pasan el modelo y las hojas del cartucho', inf.toner.modelo === 'TLB5220' && inf.toner.hojasRestantes === 300 && inf.tambor.hojas === 480, JSON.stringify(inf.toner));
    check('un modelo con caracteres raros no pasa', validarInforme({ serie: 'AB123', toner: { modelo: '<b>x</b>' } }).toner.modelo === null);
    const imp = { serie: 'CV3DV0004X', estados: {}, ultimoReporte: t0 + 10 * DIA, toner: inf.toner, tambor: inf.tambor, cont: {} };
    const vi = vista(imp, lect, { umbralToner: 15, umbralTambor: 10, sinConexionMin: 150, diasAnticipo: 14 }, t0 + 10 * DIA);
    check('con las hojas que calcula el equipo y 100 hojas/día: 3 días', vi.toner.pronostico && vi.toner.pronostico.dias === 3 && vi.toner.pronostico.fuente === 'equipo', JSON.stringify(vi.toner.pronostico));
    check('"Llevar" dice el modelo del cartucho', vi.llevar.includes('Tóner TLB5220') && !vi.llevar.some((x) => /Tambor/.test(x)), JSON.stringify(vi.llevar));
}

console.log('· Monitor: servidor de verdad');
const datos = mkdtempSync(join(tmpdir(), 'monitor-'));
const PUERTO = 18000 + Math.floor(Math.random() * 1000);
const srv = spawn(process.execPath, [join(AQUI, 'servidor.mjs')], { env: Object.assign({}, process.env, { MONITOR_DATOS: datos, MONITOR_PUERTO: String(PUERTO) }), stdio: 'pipe' });
const base = 'http://127.0.0.1:' + PUERTO;
try {
    for (let k = 0; k < 50; k++) {
        try { await fetch(base + '/api/v1/sesion'); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    const informe = { v: 1, serie: 'CV3DV0004X', modelo: 'Pantum BM5220ADW Series', toner: { pct: 62, estado: 0 }, tambor: { pct: 80, estado: 0 }, cont: { hojas: 100 }, estados: ['PEDK_SID_W_PRINT_FUSER_NEAR_LIFE_END'] };
    const mandar = (clave, cuerpo) => fetch(base + '/api/v1/reporte', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Vizo-Clave': clave }, body: JSON.stringify(cuerpo) });
    check('sin la clave buena se rechaza', (await mandar('otra', informe)).status === 401);
    const r = await mandar('vizo-pruebas', informe);
    const j = await r.json();
    check('con la clave se acepta y dice cada cuánto informar', r.status === 200 && j.ok === true && j.intervalo === 3600, JSON.stringify(j));
    check('el panel pide contraseña', (await fetch(base + '/api/v1/resumen')).status === 401);
    check('una contraseña corta no vale', (await fetch(base + '/api/v1/sesion', { method: 'POST', body: JSON.stringify({ clave: '123' }) })).status === 400);
    const s = await fetch(base + '/api/v1/sesion', { method: 'POST', body: JSON.stringify({ clave: 'secreta1' }) });
    const cookie = (s.headers.get('set-cookie') || '').split(';')[0];
    const conS = (ruta, opc = {}) => fetch(base + ruta, Object.assign({}, opc, { headers: Object.assign({ cookie, 'Content-Type': 'application/json' }, opc.headers || {}) }));
    check('la primera vez se crea la contraseña y se entra', s.status === 200 && /monitor=/.test(cookie));
    const res = await (await conS('/api/v1/resumen')).json();
    const imp = res.impresoras[0];
    check('la impresora nueva aparece sin empresa', res.impresoras.length === 1 && imp.empresaId === null);
    check('con su tóner y el aviso del fusor traducido', imp.toner.pct === 62 && imp.alertas[0].pieza === 'fusor' && imp.llevar.includes('Fusor'), JSON.stringify(imp));
    const emp = await (await conS('/api/v1/empresas', { method: 'POST', body: JSON.stringify({ nombre: 'Clínica' }) })).json();
    await conS('/api/v1/impresoras/CV3DV0004X', { method: 'PUT', body: JSON.stringify({ empresaId: emp.id, nombre: 'Recepción' }) });
    // Se retira el aviso del fusor: queda en el historial como resuelto.
    await mandar('vizo-pruebas', Object.assign({}, informe, { estados: [] }));
    const det = await (await conS('/api/v1/impresoras/CV3DV0004X')).json();
    check('se asigna a su empresa y se le pone nombre', det.impresora.empresaId === emp.id && det.impresora.nombre === 'Recepción');
    check('el aviso retirado queda en el historial', det.impresora.alertas.length === 0 && det.eventos.some((e) => e.tipo === '-' && e.pieza === 'fusor'));
    await conS('/api/v1/empresas/' + emp.id, { method: 'DELETE' });
    const tras = await (await conS('/api/v1/resumen')).json();
    check('borrar la empresa deja la impresora en "Sin asignar"', tras.impresoras[0].empresaId === null && tras.empresas.length === 0);
    check('un informe enorme se rechaza', (await mandar('vizo-pruebas', { serie: 'X1234', basura: 'x'.repeat(40000) })).status === 413);
    check('no se sirven ficheros fuera de publico/', (await fetch(base + '/..%2fdatos/config.json')).status === 404);
} finally {
    srv.kill();
    await new Promise((r) => setTimeout(r, 200));
    rmSync(datos, { recursive: true, force: true });
}

console.log('\n' + ok + ' bien, ' + mal + ' mal (monitor)\n');
process.exit(mal ? 1 : 0);
