/**
 * Impresoras de mentira para probar el monitor sin tocar las de verdad.
 *
 *   node monitor/simular.mjs --demo     llena monitor/datos-demo con 3 empresas, 8
 *                                       impresoras y 60 días de historia (para ver
 *                                       gráficas y pronósticos). Ábralo con "Ver demo.bat".
 *   node monitor/simular.mjs [url]      manda UN informe por impresora al servidor que
 *                                       esté corriendo, por HTTP, como lo haría Vizo.
 */
import { rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Almacen } from './lib/almacen.mjs';

const AQUI = dirname(fileURLToPath(import.meta.url));
const DIA = 86400000;

const EMPRESAS = [
    { nombre: 'Clínica San Rafael', contacto: 'Ana Torres', telefono: '099 123 4567' },
    { nombre: 'Colegio Los Andes', contacto: 'Luis Mena', telefono: '098 765 4321' },
    { nombre: 'Ferretería El Tornillo', contacto: 'Rosa Vera' },
];

/** [serie, empresa, nombre, ubicación, hojas/día, tóner inicial, tambor inicial, avisos] */
const IMPRESORAS = [
    ['CV3DV0004X', 0, 'Recepción', 'Planta baja', 120, 38, 72, []],
    ['CV3DV0011A', 0, 'Laboratorio', 'Piso 2', 260, 22, 15, ['W_PRINT_TONER_NEAR_EMPTY_K', 'W_PRINT_DRUM_NEAR_LIFE_END_K']],
    ['CV3DV0012B', 0, 'Facturación', 'Caja', 60, 81, 64, []],
    ['CV3DV0020C', 1, 'Secretaría', 'Edificio A', 340, 55, 30, ['W_PRINT_FUSER_NEAR_LIFE_END']],
    ['CV3DV0021D', 1, 'Sala de profesores', 'Edificio B', 410, 9, 48, ['W_PRINT_TONER_NEAR_EMPTY_K', 'E_PRINT_JAM_RESIDUAL_STANDARD_TRAY']],
    ['CV3DV0030E', 2, 'Mostrador', '', 45, 66, 88, ['F_PRINT_FUSER_THERMISTOR_ERROR']],
    ['CV3DV0031F', 2, 'Bodega', 'Galpón', 20, 92, 95, [], 'sin'],
    ['CV3DV0099Z', null, '', '', 90, 70, 70, ['W_PRINT_WASTE_TONER_NEAR_FULL']],
];

function informe(serie, toner, tambor, hojas, estados) {
    return {
        v: 1, serie, modelo: 'Pantum BM5220ADW Series', fw: { dc: 'V1.24.000', ec: null }, app: 'vizo',
        toner: { pct: Math.round(toner), estado: toner <= 0 ? 3 : toner < 10 ? 4 : 0, modelo: 'TLB5220', hojasRestantes: Math.round(toner * 30) },
        tambor: { pct: Math.round(tambor), estado: tambor < 10 ? 4 : 0, modelo: 'DLB5220', hojas: Math.round((100 - tambor) * 120) },
        cobertura: 5, cont: { hojas: Math.round(hojas), mono: Math.round(hojas * 1.04), a4: Math.round(hojas * 0.8) },
        estados: estados.map((x) => 'PEDK_SID_' + x), canal: true,
    };
}

async function demo() {
    const dir = join(AQUI, 'datos-demo');
    rmSync(dir, { recursive: true, force: true });
    const a = new Almacen(dir);
    const ids = EMPRESAS.map((e) => a.crearEmpresa(e).id);
    const ahora = Date.now();
    for (const [serie, emp, nombre, ubic, porDia, tonerFin, tamborFin, avisos, sin] of IMPRESORAS) {
        // Hacia atrás: el tóner baja ~1 % cada (porDia*0,03) hojas... aproximado y con ruido.
        const consumoToner = porDia / 30;  // %/día con cartucho de ~3000 hojas
        const consumoTambor = porDia / 120;
        const fin = sin ? ahora - 2 * DIA : ahora;
        let hojas = 20000 + Math.random() * 30000;
        const pasos = 60 * 6;  // un informe cada 4 h durante 60 días
        for (let k = 0; k <= pasos; k++) {
            const t = fin - (pasos - k) * 4 * 3600 * 1000;
            const diasQueFaltan = (pasos - k) / 6;
            const dia = new Date(t).getDay();
            const factor = dia === 0 ? 0.05 : dia === 6 ? 0.4 : 1;
            hojas += (porDia / 6) * factor * (0.6 + Math.random() * 0.8);
            // Diente de sierra: lo que pasa de 100 es un cartucho anterior ya cambiado.
            let toner = tonerFin + consumoToner * diasQueFaltan;
            while (toner > 100) toner -= 100;
            const tambor = Math.min(100, tamborFin + consumoTambor * diasQueFaltan);
            const est = k === pasos ? avisos : [];
            a.recibir(informe(serie, toner, tambor, hojas, est), '192.168.1.' + (20 + IMPRESORAS.findIndex((x) => x[0] === serie)), t);
        }
        a.editarImpresora(serie, { nombre, ubicacion: ubic, empresaId: emp === null ? null : ids[emp] });
    }
    a.guardarYa();
    console.log('Demo creada en ' + dir + ' con ' + IMPRESORAS.length + ' impresoras.');
}

async function enVivo(url) {
    for (const [serie, , , , porDia, toner, tambor, avisos] of IMPRESORAS) {
        const r = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Vizo-Clave': process.env.CLAVE || 'vizo-pruebas' },
            body: JSON.stringify(informe(serie, toner, tambor, 30000 + porDia * 100, avisos)),
        });
        console.log(serie + ' -> ' + r.status + ' ' + await r.text());
    }
}

const arg = process.argv[2];
if (arg === '--demo') await demo();
else await enVivo(arg || 'http://localhost:8290/api/v1/reporte');
