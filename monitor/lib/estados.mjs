/**
 * Traduce los estados que manda la impresora (`PEDK_SID_*`) a lo que el técnico
 * necesita saber: QUÉ pieza, QUÉ tan grave y QUÉ hacer.
 *
 * `catalogo-pantum.json` sale de la doc del SDK (statusid) con la descripción en
 * inglés de Pantum, para que ningún estado llegue sin explicar. Las reglas de abajo
 * ponen el texto en español a los que importan para el servicio.
 */
import { readFileSync } from 'node:fs';

const CATALOGO = JSON.parse(readFileSync(new URL('./catalogo-pantum.json', import.meta.url), 'utf8'));

/** Las piezas que se vigilan, en el orden en que se enseñan. */
export const PIEZAS = {
    toner: 'Tóner',
    tambor: 'Tambor',
    fusor: 'Fusor',
    residual: 'Tóner residual',
    rodillo: 'Rodillo / transferencia',
    papel: 'Papel',
    atasco: 'Atasco',
    tapa: 'Tapas',
    escaner: 'Escáner',
    hardware: 'Hardware',
    red: 'Red',
    otro: 'Otros',
};

/**
 * [regex, texto, pieza, accion]. Gana la PRIMERA que encaja, así que lo concreto va
 * antes que lo general.
 */
const REGLAS = [
    // Tóner
    [/TONER_NEAR_EMPTY/, 'Tóner casi agotado', 'toner', 'Llevar tóner en la próxima visita'],
    [/TONER_REMAIN_INSUFFICIENT/, 'Tóner insuficiente', 'toner', 'Llevar tóner'],
    [/DRUM_UNIT_AND_TONER_WARNING/, 'Tambor y tóner por agotarse', 'tambor', 'Llevar tambor y tóner'],
    [/TONER_EMPTY/, 'Tóner agotado', 'toner', 'Cambiar el tóner'],
    [/TONER_MISSING/, 'Falta el cartucho de tóner', 'toner', 'Revisar el cartucho'],
    [/TONER_MISMATCH/, 'Tóner no compatible', 'toner', 'Poner un tóner original'],
    [/TONER_SUPPLY|TONER_CONSUM/, 'Problema de suministro de tóner', 'toner', 'Revisión técnica'],
    // Tambor
    [/DRUM_(UNIT_LIFE_WARNING|NEAR_LIFE_END)/, 'Tambor cerca del fin de vida', 'tambor', 'Llevar tambor en la próxima visita'],
    [/DRUM_LIFE_INSUFFICIENT/, 'Vida del tambor insuficiente', 'tambor', 'Llevar tambor'],
    [/DRUM_LIFE_END/, 'Tambor al fin de su vida', 'tambor', 'Cambiar el tambor'],
    [/DRUM_MISSING/, 'Falta el tambor', 'tambor', 'Revisar el tambor'],
    [/DRUM_MISMATCH/, 'Tambor no compatible', 'tambor', 'Poner un tambor original'],
    [/DRUM_CARRIER_LOW/, 'Revelador del tambor bajo', 'tambor', 'Llevar tambor'],
    [/DRUM_CARRIER_EMPTY/, 'Revelador del tambor agotado', 'tambor', 'Cambiar el tambor'],
    [/NEW_DRUM_EXCHANGE/, 'Error al cambiar el tambor', 'tambor', 'Revisión técnica'],
    [/PHOTORECEPTOR|PHOTORECEPTRO|CHARGEING|DEVELOP/, 'Falla en la unidad de imagen', 'tambor', 'Revisión técnica'],
    // Fusor
    [/FUSER_NEAR_LIFE_END/, 'Fusor cerca del fin de vida', 'fusor', 'Llevar fusor en la próxima visita'],
    [/FUSER_LIFE_END/, 'Fusor al fin de su vida', 'fusor', 'Cambiar el fusor'],
    [/FUSER_MISSING/, 'Falta el fusor', 'fusor', 'Revisar el fusor'],
    [/FUSER.*OVER_HEAT/, 'Fusor sobrecalentado', 'fusor', 'Apagar y revisar el fusor'],
    [/FUSER_(TEMPERATURE_LOW|TEMP_RAISED_SLOW)/, 'El fusor no alcanza la temperatura', 'fusor', 'Revisar fusor y lámpara'],
    [/FUSER.*THERMISTOR/, 'Falla del termistor del fusor', 'fusor', 'Revisar el termistor'],
    [/FUSER_MOTOR/, 'Falla del motor del fusor', 'fusor', 'Revisión técnica'],
    [/FUSER.*FAN/, 'Falla del ventilador del fusor', 'fusor', 'Revisar el ventilador'],
    [/FUSER/, 'Problema en el fusor', 'fusor', 'Revisión técnica'],
    [/THERMISTOR|TEMPERATURE_UNSTABLE/, 'Falla de temperatura interna', 'fusor', 'Revisión técnica'],
    // Residual y transferencia
    [/WASTE_TONER_NEAR_FULL/, 'Depósito de tóner residual casi lleno', 'residual', 'Llevar depósito residual'],
    [/WASTE_TONER_FULL/, 'Depósito de tóner residual lleno', 'residual', 'Cambiar el depósito residual'],
    [/WASTE_TONER_MISSING/, 'Falta el depósito de tóner residual', 'residual', 'Revisar el depósito'],
    [/REALAY_ROLLER_NEAR_LIFE_END|RELAY_ROLLER_NEAR/, 'Rodillo de transferencia cerca del fin de vida', 'rodillo', 'Llevar rodillo'],
    [/REALAY_ROLLER_LIFE_END|RELAY_ROLLER_LIFE/, 'Rodillo de transferencia al fin de su vida', 'rodillo', 'Cambiar el rodillo'],
    [/ITU_NEAR_LIFE_END/, 'Unidad de transferencia cerca del fin de vida', 'rodillo', 'Llevar unidad de transferencia'],
    [/TRANS.*(HIGH_VOL|MOTOR)|TRANS_SEPARATION/, 'Falla en la transferencia', 'rodillo', 'Revisión técnica'],
    // Papel
    [/ALL_TRAYS_EMPTY/, 'Todas las bandejas sin papel', 'papel', 'Cargar papel'],
    [/TRAY_EMPTY_STANDARD_TRAY/, 'Bandeja 1 sin papel', 'papel', 'Cargar papel'],
    [/TRAY_EMPTY_OPTIONAL_TRAY_1|INPUT_TRAY2_FEW|INPUT_OPTION1_FEW/, 'Bandeja 2: poco o sin papel', 'papel', 'Cargar papel'],
    [/TRAY_EMPTY_OPTIONAL_TRAY_2|INPUT_OPTION2_FEW/, 'Bandeja 3: poco o sin papel', 'papel', 'Cargar papel'],
    [/TRAY_EMPTY_MULTI_FUNCTION_TRAY/, 'Bandeja manual sin papel', 'papel', 'Cargar papel'],
    [/PAPER.*MISMATCH|SIZE_MISMATCH|PAPER_SETTING/, 'El papel no coincide con lo configurado', 'papel', 'Revisar el tamaño del papel'],
    [/TRAY\d?_MOTOR|INPUT_OPTION\d_(ERROR|FEED|NOT_INSTALL)/, 'Problema en la bandeja opcional', 'papel', 'Revisar la bandeja'],
    // Atascos, tapas, escáner
    [/SCAN.*JAM|ADF.*JAM/, 'Atasco en el alimentador del escáner', 'atasco', 'Retirar la hoja'],
    [/JAM/, 'Atasco de papel', 'atasco', 'Retirar el papel atascado'],
    [/SCAN.*COVER_OPEN/, 'Tapa del escáner abierta', 'tapa', 'Cerrar la tapa'],
    [/COVER_OPEN|DOOR_OPEN/, 'Tapa abierta', 'tapa', 'Cerrar la tapa'],
    [/SCAN.*(MOTOR|COMMUNICATION)/, 'Falla del escáner', 'escaner', 'Revisión técnica'],
    [/SCAN_ADF_PAPER_OUT/, 'Alimentador sin hojas', 'escaner', ''],
    [/SCAN/, 'Aviso del escáner', 'escaner', ''],
    // Hardware
    [/LSU/, 'Falla de la unidad láser (LSU)', 'hardware', 'Revisión técnica'],
    [/FAN/, 'Falla de un ventilador', 'hardware', 'Revisión técnica'],
    [/MOTOR/, 'Falla de un motor', 'hardware', 'Revisión técnica'],
    [/HIGH_VOL|HIGH_PRESSURE/, 'Falla de alto voltaje', 'hardware', 'Revisión técnica'],
    [/ENV_TEMP|LOW_TEMPERATURE/, 'Temperatura ambiente fuera de rango', 'hardware', 'Revisar el lugar del equipo'],
    [/ENGINE|INTERIOR_FAULT|FE\d{4}|PANEL_COMMUNICATION|VIDEO|EC_/, 'Falla interna del equipo', 'hardware', 'Revisión técnica'],
    [/NET_|WIFI|SMTP/, 'Problema de red', 'red', 'Revisar la red'],
];

/**
 * @param {string} id con o sin el prefijo PEDK_SID_
 * @returns {{id, texto, pieza, nivel, accion, pantum}}
 *   nivel: 'falla' (F_: técnico), 'error' (E_: el equipo se para), 'aviso' (W_).
 */
export function traducir(id) {
    const corto = String(id || '').replace(/^PEDK_SID_/, '');
    const nivel = corto.startsWith('F_') ? 'falla' : corto.startsWith('E_') ? 'error'
        : corto.startsWith('W_') ? 'aviso' : 'info';
    const pantum = CATALOGO[corto] || null;
    for (const [re, texto, pieza, accion] of REGLAS) {
        if (re.test(corto)) {
            return { id: corto, texto, pieza, nivel, accion, pantum };
        }
    }
    return { id: corto, texto: pantum || corto.replace(/^[EWFI]_/, '').replace(/_/g, ' ').toLowerCase(), pieza: 'otro', nivel, accion: '', pantum };
}

const PESO = { falla: 3, error: 2, aviso: 1, info: 0, ok: 0 };

/** El más grave de una lista de nivel, para pintar la tarjeta. */
export function peor(niveles) {
    return niveles.reduce((a, b) => (PESO[b] > PESO[a] ? b : a), 'ok');
}

export function pesoDe(nivel) {
    return PESO[nivel] || 0;
}

/** Estado del cartucho según ProductInfo.get*Status(): 0..4 (doc del SDK). */
export const ESTADO_CARTUCHO = {
    0: { texto: 'Normal', nivel: 'ok' },
    1: { texto: 'No instalado', nivel: 'error' },
    2: { texto: 'No compatible', nivel: 'error' },
    3: { texto: 'Fin de vida', nivel: 'error' },
    4: { texto: 'Pronto fin de vida', nivel: 'aviso' },
};
