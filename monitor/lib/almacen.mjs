/**
 * Dónde guarda el monitor lo que le llega. Sin base de datos para poder arrancarlo
 * con doble clic en cualquier PC con Node:
 *
 *   datos/monitor.json            empresas, impresoras (último estado) y eventos
 *   datos/lecturas/<serie>.jsonl  una línea por informe recibido: la historia
 *                                 para las gráficas y para pronosticar el tóner
 *
 * Cada impresora es INDEPENDIENTE y se identifica por su número de serie: la primera
 * vez que informa aparece en "Sin asignar" y el administrador la pone en su empresa.
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, appendFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_EVENTOS = 5000;
const MAX_ESTADOS = 60;

export class Almacen {
    constructor(dir) {
        this.dir = dir;
        this.dirLecturas = join(dir, 'lecturas');
        mkdirSync(this.dirLecturas, { recursive: true });
        this.fichero = join(dir, 'monitor.json');
        this.d = { version: 1, empresas: {}, impresoras: {}, eventos: [] };
        if (existsSync(this.fichero)) {
            this.d = Object.assign(this.d, JSON.parse(readFileSync(this.fichero, 'utf8')));
        }
        this.pendiente = null;
    }

    /** Escribe a un temporal y lo renombra: un corte de luz no deja el fichero a medias. */
    guardarYa() {
        clearTimeout(this.pendiente);
        this.pendiente = null;
        const tmp = this.fichero + '.tmp';
        writeFileSync(tmp, JSON.stringify(this.d));
        renameSync(tmp, this.fichero);
    }

    /** Agrupa ráfagas de informes en una sola escritura. */
    guardar() {
        if (!this.pendiente) {
            this.pendiente = setTimeout(() => this.guardarYa(), 500);
        }
    }

    /* ---------------- informes de las impresoras ---------------- */

    /**
     * Registra un informe ya validado.
     * @returns {{impresora, nueva: boolean, aparecidos: string[], retirados: string[]}}
     */
    recibir(inf, ip, ahora = Date.now()) {
        let imp = this.d.impresoras[inf.serie];
        const nueva = !imp;
        if (nueva) {
            imp = {
                serie: inf.serie, nombre: '', ubicacion: '', notas: '', empresaId: null,
                primerReporte: ahora, estados: {},
            };
            this.d.impresoras[inf.serie] = imp;
        }
        imp.modelo = inf.modelo || imp.modelo || '';
        imp.fw = inf.fw || imp.fw || null;
        imp.app = inf.app || imp.app || '';
        imp.ip = ip || imp.ip || '';
        imp.ultimoReporte = ahora;
        imp.toner = inf.toner || null;
        imp.tambor = inf.tambor || null;
        imp.cobertura = inf.cobertura ?? null;
        imp.cont = inf.cont || {};
        imp.canal = inf.canal !== false;
        imp.web = inf.web === true;
        imp.ipLocal = inf.ipLocal || imp.ipLocal || '';

        // Lo que se levanta y lo que se retira, con la hora en que se vio por 1ª vez.
        const ahoraIds = new Set((inf.estados || []).slice(0, MAX_ESTADOS));
        const aparecidos = [];
        const retirados = [];
        for (const id of ahoraIds) {
            if (!imp.estados[id]) {
                imp.estados[id] = ahora;
                aparecidos.push(id);
            }
        }
        for (const id of Object.keys(imp.estados)) {
            if (!ahoraIds.has(id)) {
                delete imp.estados[id];
                retirados.push(id);
            }
        }
        for (const id of aparecidos) this.d.eventos.push({ t: ahora, serie: inf.serie, id, tipo: '+' });
        for (const id of retirados) this.d.eventos.push({ t: ahora, serie: inf.serie, id, tipo: '-' });
        if (nueva) this.d.eventos.push({ t: ahora, serie: inf.serie, id: 'NUEVA', tipo: '+' });
        if (this.d.eventos.length > MAX_EVENTOS) {
            this.d.eventos = this.d.eventos.slice(-MAX_EVENTOS);
        }

        const lectura = {
            t: ahora,
            toner: inf.toner ? inf.toner.pct : null,
            tambor: inf.tambor ? inf.tambor.pct : null,
            hojas: inf.cont ? (inf.cont.hojas ?? inf.cont.mono ?? null) : null,
            cobertura: inf.cobertura ?? null,
            n: ahoraIds.size,
        };
        appendFileSync(this.rutaLecturas(inf.serie), JSON.stringify(lectura) + '\n');
        this.guardar();
        return { impresora: imp, nueva, aparecidos, retirados };
    }

    rutaLecturas(serie) {
        return join(this.dirLecturas, serie.replace(/[^A-Za-z0-9_-]/g, '_') + '.jsonl');
    }

    /** Las lecturas de los últimos `dias`, de la más vieja a la más nueva. */
    lecturas(serie, dias = 90, ahora = Date.now()) {
        const ruta = this.rutaLecturas(serie);
        if (!existsSync(ruta)) return [];
        const desde = ahora - dias * 86400000;
        const out = [];
        for (const linea of readFileSync(ruta, 'utf8').split('\n')) {
            if (!linea) continue;
            try {
                const l = JSON.parse(linea);
                if (l.t >= desde) out.push(l);
            } catch { /* línea a medias por un corte: se ignora */ }
        }
        return out;
    }

    /* ---------------- administración ---------------- */

    impresora(serie) {
        return this.d.impresoras[serie] || null;
    }

    editarImpresora(serie, cambios) {
        const imp = this.impresora(serie);
        if (!imp) return null;
        for (const k of ['nombre', 'ubicacion', 'notas']) {
            if (typeof cambios[k] === 'string') imp[k] = cambios[k].trim().slice(0, 120);
        }
        if ('empresaId' in cambios) {
            imp.empresaId = cambios.empresaId && this.d.empresas[cambios.empresaId] ? cambios.empresaId : null;
        }
        this.guardar();
        return imp;
    }

    borrarImpresora(serie) {
        if (!this.d.impresoras[serie]) return false;
        delete this.d.impresoras[serie];
        this.d.eventos = this.d.eventos.filter((e) => e.serie !== serie);
        rmSync(this.rutaLecturas(serie), { force: true });
        this.guardar();
        return true;
    }

    crearEmpresa(datos) {
        const id = randomUUID().slice(0, 8);
        this.d.empresas[id] = { id, nombre: '', contacto: '', telefono: '', direccion: '', creada: Date.now() };
        return this.editarEmpresa(id, datos);
    }

    editarEmpresa(id, datos) {
        const e = this.d.empresas[id];
        if (!e) return null;
        for (const k of ['nombre', 'contacto', 'telefono', 'direccion']) {
            if (typeof datos[k] === 'string') e[k] = datos[k].trim().slice(0, 120);
        }
        this.guardar();
        return e;
    }

    /** Borrar una empresa NO borra sus impresoras: vuelven a "Sin asignar". */
    borrarEmpresa(id) {
        if (!this.d.empresas[id]) return false;
        delete this.d.empresas[id];
        for (const imp of Object.values(this.d.impresoras)) {
            if (imp.empresaId === id) imp.empresaId = null;
        }
        this.guardar();
        return true;
    }
}
