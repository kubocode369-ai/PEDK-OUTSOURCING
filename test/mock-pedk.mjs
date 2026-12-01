/**
 * Simulador mínimo de `pedk` para ejecutar la app fuera del equipo.
 *
 * Imita la FORMA de la API medida en la BM5220ADW, no el firmware. Sirve para que
 * cada camino del código corra de verdad y salten los `TypeError` antes de gastar un
 * ciclo de firmar e instalar.
 *
 * Las clases de UI son de módulo (no por instancia): ui.js las toma una sola vez al
 * importarse, y el `instanceof` del ScreenCtrl tiene que reconocerlas en todos los casos.
 */
// Medido en la BM5220ADW (27-11-2026): text_color sólo vale como '0xRRGGBB' en MAYÚSCULAS.
// Con minúsculas la app se cuelga al primer dibujo (no arranca) y con '#RRGGBB' se ignora.
class StyleSheet {
    get text_color() { return this._tc; }
    set text_color(v) {
        if (!/^0x[0-9A-F]{6}$/.test(v)) throw new Error('text_color no válido para el equipo: ' + v);
        this._tc = v;
    }
}
class Screen {}
class Label {}
class Button {}

let pantallaActual = [];
/** Cuántas veces se ha dibujado: en este equipo dibujar trae la app al frente. */
let dibujos = 0;

/**
 * Los listeners que el EQUIPO recuerda, en el orden en que se registraron.
 *
 * Medido en la BM5220ADW (Pedk1.log, 17-09-2026): `draw()` NO olvida los listeners de
 * las pantallas anteriores. El firmware guarda una lista global y, al tocar, la
 * recorre y dispara EL PRIMERO cuyo id coincida; en el log la lista todavía empieza
 * por los widgets del inicio dibujados un minuto antes, y contiene ids repetidos.
 *
 * Lo que el log NO aclara es qué hace al redibujar un id que ya está: si refresca su
 * callback o si deja ganando al viejo. Aquí se refresca, que es lo benigno. Así que
 * esta lista no es la red de seguridad: la red es la comprobación de que ninguna
 * pantalla comparte ids con otra (ver run.mjs). Con ids únicos el fallo no existe
 * bajo ninguna de las dos interpretaciones, y por eso el arreglo va por ahí.
 */
let listeners = [];

function registrar(widgets) {
    for (const w of widgets) {
        if (!(w instanceof Button)) continue;
        const previo = listeners.filter((l) => l.id === w.id)[0];
        if (previo) {
            previo.cb = w.cb_released;
        } else {
            listeners.push({ id: w.id, cb: w.cb_released });
        }
    }
}

class ScreenCtrl {
    draw(widgets) {
        if (!Array.isArray(widgets)) throw new Error('draw() sin lista');
        const ids = new Set();
        for (const w of widgets) {
            if (w === undefined || w === null) throw new Error('widget nulo en draw()');
            if (w instanceof Button || w instanceof Label) {
                for (const k of ['x', 'y', 'w', 'h']) {
                    if (typeof w[k] !== 'number' || Number.isNaN(w[k])) throw new Error('widget ' + w.id + ' sin ' + k);
                }
                if (w.x < 0 || w.y < 0 || w.x + w.w > 480 || w.y + w.h > 320) {
                    throw new Error('widget ' + w.id + ' fuera del panel 480x320');
                }
                if (ids.has(w.id)) throw new Error('id repetido: ' + w.id);
                ids.add(w.id);
            }
        }
        pantallaActual = widgets;
        dibujos++;
        registrar(widgets);
    }
    setScreenBrightness() {}
}
class KeyCtrl { setCallBackFunc() {} }

export function makePedk(opts = {}) {
    // Ni la pantalla ni los listeners se borran al cambiar de equipo simulado: el
    // recorrido del panel cambia el equipo bajo los pies de una app que sigue viva, y
    // es justo lo que pasa en la impresora (la app no se reinicia con cada trabajo).

    /* ---- interruptores ---- */
    const exportados = opts.exportados || ['FUNC_T_NET_PRINT', 'FUNC_T_USBPORT_PRINT', 'FUNC_T_COPY',
        'FUNC_T_IDCOPY', 'FUNC_T_BILL', 'FUNC_T_SECURE_PRINT'];
    const FUNCTION_TYPE = {};
    exportados.forEach((n) => { FUNCTION_TYPE[n] = n; });
    const switches = {};
    exportados.forEach((n) => { switches[n] = 'FUNC_SW_ON'; });
    const ignora = new Set(opts.ignora || []);        // acepta la llamada y no cambia nada
    const rechaza = new Set(opts.rechaza || []);      // lanza EOPNOTSUPP

    /**
     * Consumibles y contadores, con la forma que PROMETE la doc del SDK (sin medir):
     * los % como String, los estados y contadores como Number. Con `sinConsumibles`
     * se imita un firmware que no los trae; `consumibles` sobrescribe valores.
     */
    const cons = Object.assign({
        toner: '62', tambor: '80', tonerEstado: 0, tamborEstado: 0, cobertura: '5',
        hojas: 12345, mono: 13000, a4: 9000, carta: 'EINVALIDPARAM',
    }, opts.consumibles || {});
    const conConsumibles = !opts.sinConsumibles;
    const setting = {
        // Medido el 30-09-2026: devuelve la serie de la etiqueta como string.
        ProductInfo: class {
            getProductName() { return 'Pantum BM5220ADW Series'; }
            getProductSerialNumber() { return opts.serie !== undefined ? opts.serie : 'CV3DV0004X'; }
            getKTonerStatus() { return cons.tonerEstado; }
            getKDrumModuleStatus() { return cons.tamborEstado; }
        },
        ...(conConsumibles ? {
            DeviceInfo: class {
                getKTonerRemainVal() { return cons.toner; }
                getKDrumModuleRemainVal() { return cons.tambor; }
                getDeviceAverageCoverageRate() { return cons.cobertura; }
                getDC_FW_Version() { return 'V1.2.3'; }
            },
            getTotalPrintedSheets: () => cons.hojas,
            getTotalMonoPrintPage: () => cons.mono,
            getTotalPagesByMediaSize: (t) => (t === 'MEDIA_SIZE_A4' ? cons.a4 : cons.carta),
        } : {}),
        // IP del equipo (doc del SDK; medido que existe la clase, no los valores).
        netsetting: class {
            getWiredNetIPv4Addr() { return opts.ip !== undefined ? opts.ip : '192.168.0.102'; }
            getWiFiIpAddrInfo() { return 'EOPNOTSUPP'; }
        },
        FUNCTION_TYPE,
        FUNCTION_SWITCH: { FUNC_SW_ON: 'FUNC_SW_ON', FUNC_SW_OFF: 'FUNC_SW_OFF' },
        getFunctionSwitch: (k) => {
            if (!(k in switches)) return 'EINVALIDPARAM';
            return switches[k];
        },
        setFunctionSwitch: (k, v) => {
            if (rechaza.has(k)) throw new TypeError('EOPNOTSUPP');
            if (!ignora.has(k) && k in switches) switches[k] = v;
            return 'EXIT_SUCCESS';
        },
    };

    /* ---- memoria ---- */
    let store = opts.store ? JSON.parse(JSON.stringify(opts.store)) : {};
    /**
     * `memoriaFalla` imita a un equipo que no deja leer al arrancar, que es lo que
     * borraba a los usuarios: 'lanza' tira una excepción y 'error' devuelve un ERROR_NO
     * (String), que es lo que la doc del SDK dice que devuelven estas funciones cuando
     * fallan. Se desactiva con `mock.memoriaResponde()`, como si despertara.
     */
    let memoriaFalla = opts.memoriaFalla || null;
    const storage = {
        /**
         * Devuelve un STRING, como la BM5220ADW de verdad (medido 17-09-2026: `""` con
         * la memoria vacía, no un objeto como promete la doc). El mock devolvía un
         * objeto y por eso las pruebas no vieron nunca que la app no podía releer sus
         * propios datos. Con `uddObjeto` se imita lo que dice la doc, para que la app
         * aguante las dos formas.
         */
        getUserDefinedData: () => {
            if (memoriaFalla === 'lanza') throw new Error('storage not ready');
            if (memoriaFalla === 'error') return 'ERROR_NO_DEVICE_BUSY';
            if (opts.uddObjeto) return JSON.parse(JSON.stringify(store));
            if (Object.keys(store).length === 0) return '';
            const s = JSON.stringify(store);
            // Tope de tamaño: el equipo devolvió el JSON CORTADO A MEDIAS (medido el
            // 18-09-2026). Con `uddTope` se reproduce, para comprobar que la app no
            // pierde los datos por ello: el fichero de Object.save es quien manda.
            return opts.uddTope && s.length > opts.uddTope ? s.slice(0, opts.uddTope) : s;
        },
        setUserDefinedData: (d) => {
            store = JSON.parse(JSON.stringify(d));
            return 'EXIT_SUCCESS';
        },
    };

    /**
     * `Object.save`/`Object.load`, que en este equipo SÍ funcionan (ida y vuelta
     * comprobada). Devuelven basura igual que el equipo, para que nadie se apoye en
     * el retorno. Los ficheros viven en el mock, no en el disco.
     */
    let ficheros = opts.ficheros ? JSON.parse(JSON.stringify(opts.ficheros)) : {};
    /**
     * `Object.save`/`Object.load` son GLOBALES, así que se los queda el último equipo
     * creado. En una prueba que maneja dos equipos a la vez hay que volver a poner los
     * del que toque: para eso está `mock.activar()`.
     */
    const activar = () => {
        if (opts.sinObjectSave) {
            delete Object.save;
            delete Object.load;
            return;
        }
        Object.save = (nombre, obj) => {
            ficheros[String(nombre)] = JSON.stringify(obj);
            return -4.418332059740763e-95;
        };
        Object.load = (nombre) => {
            const s = ficheros[String(nombre)];
            if (s === undefined) throw new Error('no such file: ' + nombre);
            return JSON.parse(s);
        };
    };
    activar();

    /**
     * `pedk.net.http`, para el respaldo. El callback se llama EN EL ACTO y no en otra
     * vuelta del bucle: así las pruebas leen el resultado sin esperas. `error` llega
     * con "200 OK" también cuando va bien, como dice la doc del SDK — por eso la app
     * mira `resp.code` y no si `error` está vacío.
     *
     * `opts.red` manda: {respuestas: {'/ruta': {code, body}}, caida: true}
     */
    const peticiones = [];
    const red = {
        http: {
            Headers: function (k, v) { this.k = k; this.v = v; this.extra = {}; this.set = (x, y) => { this.extra[x] = y; }; },
            Response: function (code, headers, body) { this.code = code; this.headers = headers; this.body = body; },
            receiveData: function () {},
            RequestBody: function (data) { this.data = data; },
            Request: function (url, method, headers, body) {
                this.url = url; this.method = method; this.headers = headers; this.body = body;
            },
            fetchData: (req, cb) => {
                peticiones.push({ url: req.url, method: req.method, cuerpo: req.body && req.body.data });
                const conf = opts.red || {};
                if (conf.caida) {
                    cb('Connection refused', null);
                    return 'EXIT_SUCCESS';
                }
                const ruta = String(req.url).replace(/^http:\/\/[^/]*/, '');
                // La URL completa manda sobre la ruta: así se distingue 127.0.0.1 de la IP.
                const r = (conf.respuestas && (conf.respuestas[req.url] || conf.respuestas[ruta])) || { code: 200, body: {} };
                cb('200 OK', { code: r.code, body: r.body, headers: null });
                return 'EXIT_SUCCESS';
            },
        },
    };

    /* ---- historial, con la forma leída del equipo ---- */
    let seq = opts.primerId || 110;
    const historial = [];
    const dosDigitos = (n) => String(n).padStart(2, '0');
    const ahoraTexto = () => {
        const d = new Date();
        return d.getFullYear() + '-' + dosDigitos(d.getMonth() + 1) + '-' + dosDigitos(d.getDate())
            + ' ' + dosDigitos(d.getHours()) + ':' + dosDigitos(d.getMinutes()) + ':' + dosDigitos(d.getSeconds());
    };
    const agregar = ({ tipo = 'PRINT', paginas = 1, estado = 'COMPLETED', host = '', hora, id } = {}) => {
        // id explícito (más bajo) imita un trabajo viejo que aflora al activar el registro.
        const jobId = id !== undefined ? id : ++seq;
        historial.push({
            job_id: String(jobId),
            start_time: hora || ahoraTexto(),
            type: 'JOB_HISTORY_TYPE_' + tipo,
            status: 'JOB_HISTORY_STATUS_' + estado,
            user_name: 'Admin',
            host_name: host,
            filename: '-',
            param: { copies: '1', pages: String(paginas), duplex: 'SINGLE', color: 'MONO' },
        });
    };
    (opts.historialPrevio || []).forEach(agregar);
    /* ---- trabajos en curso (forma del SDK: JobInfo con getters) ---- */
    const enCurso = [];
    const oyentes = [];
    const cancelados = [];
    const infoDe = (t) => ({
        getJobId: () => t.id, getWoNum: () => t.wo, getJobType: () => t.tipo,
        getJobState: () => t.estado, getUserName: () => t.usuario || '', getDocumentName: () => t.doc || '',
        getPrintPageNum: () => t.hechas || 0, getPrintPageTotalNum: () => t.paginas || 0,
        getCopyPageNum: () => t.copiadas || 0, getCopyCopies: () => t.copias || 0,
        getCopyDuplex: () => t.caras || '',
    });
    const jobctl = {
        getJobHistoryList: () => historial.map((e) => ({ ...e, param: { ...e.param } })),
        getJobLastHistory: () => historial[historial.length - 1] || null,
        JobListener: class { notify() {} },
        addJobListener: (l) => { oyentes.push(l); return true; },
        getJobList: () => enCurso.map(infoDe),
        cancelJob: (id) => {
            const i = enCurso.findIndex((t) => t.id === id);
            if (i < 0) return false;
            cancelados.push(id);
            enCurso.splice(i, 1);
            return true;
        },
    };
    /** Llega un trabajo (o cambia de estado) y se avisa a los oyentes. */
    const llegaTrabajo = (t) => {
        const previo = enCurso.find((x) => x.id === t.id);
        if (previo) Object.assign(previo, t); else enCurso.push({ wo: t.id + 1000, ...t });
        const actual = enCurso.find((x) => x.id === t.id) || t;
        oyentes.forEach((l) => l.notify(infoDe(actual)));
    };

    /*
     * ---- impresión segura, con la forma leída del firmware (Explorar SDK, 16-09-2026) ----
     * La base nativa devuelve TEXTO con comas; la clase oficial sobrescribe setJobId con
     * una trampa que lanza "not a function", y la parte nativa la pisa al construir.
     */
    const print = { PrintParameterSet: class {} };
    const liberados = [];
    /** Preguntas con un PIN que no abre nada: en el equipo NO VUELVEN (01-12-2026). */
    const colgados = [];
    let llegaSeguro = () => { throw new Error('el equipo no tiene retención'); };
    if (opts.retencion) {
        // {dueño (usuario de Windows): [{doc (Nombre del driver, numerado), pin}]}
        const r = opts.retencion;
        const lista = (s) => '[' + s.map((x) => '"' + x + '"').join(',') + ']';
        let idImpreso = 900;
        const visibles = (dueno, pin) => (r[dueno] || []).filter((t) => t.pin === pin);
        class PesfPrintJob {
            constructor() { this.idNativo = 0; }
            setJobId(id) { this.idNativo = id; }
            getJobId() { return this.idNativo; }
            EncryptJobPrint() {
                if (opts.retencionRota) throw new Error('EXIT_FAILURE');
                this.setJobId(0);
            }
            getUserNameList() { return lista(Object.keys(r).filter((k) => r[k].length > 0)); }
            getEncryptJobList(dueno, pin) {
                // MEDIDO 30-11/01-12-2026: con UN documento de otro PIN en el cajón, no vuelve.
                const v = visibles(dueno, pin);
                if ((r[dueno] || []).some((t) => t.pin !== pin)) {
                    colgados.push(dueno + '/' + pin);
                    throw new Error('COLGADO: el equipo no contesta (PIN que no es)');
                }
                return lista(v.map((t) => t.doc));
            }
            EncryPrint_start(no, param, cuota, dueno, doc) {
                // MEDIDO 01-12-2026: imprime por POSICIÓN, sin PIN y sin listar antes; los de
                // detrás suben un puesto; el trabajo sale con el Nombre sin numerar.
                const t = (r[dueno] || [])[no];
                if (!t) return -1;
                liberados.push(t.doc);
                r[dueno].splice(no, 1);
                const id = idImpreso++;
                const nombre = t.doc.replace(/_\d+$/, '');
                llegaTrabajo({ id, tipo: 'PRINT', estado: 'JBSts_Ready', doc: nombre });
                llegaTrabajo({ id, estado: 'JBSts_Finish' });
                return -4.418743535201624e-95;   // lo que devolvió el equipo el 01-12-2026, e imprimió
            }
        }
        class EncryptJobPrint extends PesfPrintJob {
            constructor() {
                super();
                super.EncryptJobPrint();
            }
            setJobId() { throw TypeError('not a function'); }
            getEncryptJobList(dueno, pin) {
                this.nombreJs = dueno;
                const s = super.getEncryptJobList(dueno, pin);
                this.docsJs = s.split(',').map((x) => x.replace(/[\[\]"]/g, ''));
                return s;
            }
            start(no, param, cuota) {
                if (typeof no !== 'number' || typeof param !== 'object' || typeof cuota !== 'object') return 'PARAM_ERROR';
                return super.EncryPrint_start(no, param, cuota, this.nombreJs, this.docsJs[no]) === -1 ? 'INTERNAL_DEFICIENCY' : 'SUCCESS';
            }
        }
        print.EncryptJobPrint = EncryptJobPrint;
        let idSeguro = 500;
        /** Llega un documento seguro: avisos con el Nombre entre comillas y queda en `dueno`. */
        llegaSeguro = (dueno, nombre, pin, guardadoComo) => {
            const id = idSeguro++;
            llegaTrabajo({ id, tipo: 'PRINT', estado: 'JBSts_Ready', doc: '"' + nombre + '"' });
            llegaTrabajo({ id, estado: 'JBSts_Running' });
            (r[dueno] = r[dueno] || []).push({ doc: guardadoComo || nombre, pin });
            llegaTrabajo({ id, estado: 'JBSts_Finish' });
        };
    }

    /* ---- copia, escaneo y cuotas ---- */
    /**
     * Un equipo que SÍ trae `pedk.jobs.copy`, `pedk.jobs.scan`, `pedk.quota` y las
     * capacidades. Por defecto NO están: en la BM5220ADW no se sabe todavía si existen,
     * y la app tiene que aguantar las dos cosas. Se enciende con `equipo({ trabajos: true })`.
     *
     * Los trabajos se pueden construir pero NO arrancar: aquí `start` lanza a propósito,
     * para que ninguna prueba se acostumbre a lanzar trabajos en el simulador.
     */
    let trabajos = null;
    /** Trabajos de copia/escaneo que alguien arrancó: [{tipo, no, param, cuota}]. */
    const arrancados = [];
    /** El último trabajo arrancado, para avisar de sus cambios de estado. */
    let ultimo = null;
    /** Las libretas de destino creadas para los trabajos de escaneo. */
    const libretas = [];
    /** Las respuestas a la espera del equipo: 'continue' (otra página) o 'finish'. */
    const seguidos = [];

    /**
     * El canal de estados del equipo (`pedk.device.status`): avisa de lo que el trabajo
     * no cuenta (esperando hoja, guardando, correo enviado, atasco…). Con
     * `equipo({ sinEstados: true })` se imita un firmware que no lo trae.
     */
    const oyentesEstado = { push: [], remove: [] };
    const status = {
        addOnPushStatusListener: (cb) => { oyentesEstado.push.push(cb); return true; },
        addOnRemoveStatusListener: (cb) => { oyentesEstado.remove.push(cb); return true; },
        getStatusIdList: () => [],
        STATUS_TYPE: { STATUS_ID_TYPE_ERROR: 'STATUS_ID_TYPE_ERROR', STATUS_ID_TYPE_WARNING: 'STATUS_ID_TYPE_WARNING' },
    };
    if (opts.trabajos) {
        class Trabajo {
            constructor(tipo) { this.tipo = tipo; this.estado = 'JBSts_Init'; this.oyentes = []; }
            getJobType() { return this.tipo; }
            getJobState() { return this.estado; }
            getJobId() { return 1; }
            addListener(l) { this.oyentes.push(l); return true; }
            removeListener(l) { this.oyentes = this.oyentes.filter((x) => x !== l); return true; }
            /**
             * Arrancar sólo ANOTA: aquí no sale papel. Lo que devuelve se puede elegir
             * con `equipo({ copiaDevuelve: 4 })` para probar el equipo ocupado.
             */
            start(no, param, cuota) {
                arrancados.push({ tipo: this.tipo, no, param: param && param.puestos, cuota });
                ultimo = this;
                return opts.copiaDevuelve === undefined ? 0 : opts.copiaDevuelve;
            }
            cancel() { this.avisar('JBSts_Cancelling'); return true; }
            /** Otra página: el equipo vuelve a escanear y sigue esperando. */
            continue() { seguidos.push('continue'); this.avisar('JBSts_Running'); return 0; }
            /**
             * Se acabó. Como el equipo de verdad: NO contesta en el acto (medido, tardó
             * ~50 s en dar el trabajo por terminado). La prueba avisa cuando quiere con
             * `mock.copiaAvisa('JBSts_Finish')`.
             */
            finish() { seguidos.push('finish'); return undefined; }
            /** El equipo avisa del cambio de estado, como hace el firmware de verdad. */
            avisar(e) {
                this.estado = e;
                this.oyentes.slice().forEach((o) => { if (o && typeof o.notify === 'function') o.notify(e); });
            }
        }
        /** Guarda lo que se le pide, para que las pruebas vean qué parámetros se mandaron. */
        class Parametros {
            constructor() { this.puestos = {}; }
            addParameter(k, v) {
                // La BM5220ADW lanza EOPNOTSUPP con COPY_SCAN_SOURCE (medido 25-09-2026):
                // con `equipo({ sinOrigenCopia: true })` se imita ese firmware.
                if (opts.sinOrigenCopia && String(k) === 'COPY_SCAN_SOURCE') throw new TypeError('EOPNOTSUPP');
                if (opts.sinCarasCopia && String(k) === 'COPY_PARAM_COPYMODE') throw new TypeError('EOPNOTSUPP');
                this.puestos[String(k)] = v && v.valor !== undefined ? v.valor : v;
                return true;
            }
        }
        /**
         * La libreta que viaja DENTRO del trabajo de escaneo: guarda a dónde se manda,
         * para que las pruebas comprueben el destino de cada persona.
         */
        class LibretaTrabajo {
            constructor() { this.correos = []; this.smb = []; libretas.push(this); }
            addMailAddr(a) { this.correos.push(String(a)); return this.correos.length; }
            addSmbAddr(nombre, host, login, ruta, clave, puerto, anonimo) {
                this.smb.push({ nombre, host, login, ruta, clave, puerto, anonimo });
                return this.smb.length;
            }
        }
        /** Las clases de valor del SDK: guardan el número o el texto que se les pasa. */
        const Valor = (nombre) => ({ [nombre]: class { constructor(v) { this.valor = v; } } })[nombre];
        trabajos = {
            copy: { CopyJob: class CopyJob extends Trabajo {}, CopyParameterSet: Parametros,
                Copies: Valor('Copies'), CopyMode: Valor('CopyMode'), CopyScanSource: Valor('CopyScanSource'),
                JobStateListener: class JobStateListener {} },
            scan: { ScanJob: class ScanJob extends Trabajo {}, ScanParameterSet: Parametros,
                Resolution: Valor('Resolution'), ColorType: Valor('ColorType'),
                FileFmtType: Valor('FileFmtType'), ScanMode: Valor('ScanMode'),
                AutoDuplex: Valor('AutoDuplex'),
                AddressBookParam: LibretaTrabajo, JobStateListener: class JobStateListener {} },
            addressbook: {
                getEmailAddrNum: () => 2, getSMBAddrNum: () => 1, getFTPAddrNum: () => 0,
                getEmailAddrList: () => [{ index: 0, mail_name: 'Ana', mail_addr: 'ana@ejemplo.com' }],
            },
            quota: {
                QuotaParam: class QuotaParam {},
                getLocalQuotaData: () => ({ quota_switch: false, quota_mode: 'QUOTA_MODE_PAGE', user_quota: '0' }),
                getUserQuotaData: () => 'EINVALIDPARAM',
            },
            capabilities: {
                getSystemCapabilitiesList: () => new Map([
                    ['Scan_Type', 'ADF'], ['Scan_Enable', true], ['Copy_Enable', true],
                    ['Color', false], ['Duplex_Enable', true], ['Max_Print_Copies', 99],
                ]),
            },
        };
    }

    const pedk = {
        ui: { widget: { Screen, Label, Button, StyleSheet }, ScreenCtrl, KeyCtrl },
        device: Object.assign({ setting, storage, powersave: { getCurrentState: () => 0 } },
            opts.sinEstados ? {} : { status },
            trabajos ? { capabilities: trabajos.capabilities } : {}),
        net: red,
        jobctl,
        jobs: Object.assign({ print }, trabajos ? { copy: trabajos.copy, scan: trabajos.scan } : {}),
    };
    if (trabajos) {
        pedk.quota = trabajos.quota;
        pedk.addressbook = trabajos.addressbook;
    }

    return {
        dibujos: () => dibujos,
        pedk,
        switches,
        arrancados,
        libretas,
        seguidos,
        /** El equipo levanta (o retira) un estado, como el firmware de verdad. */
        estado: (id, quitado) => {
            const lista = quitado ? oyentesEstado.remove : oyentesEstado.push;
            lista.slice().forEach((cb) => cb({ id }));
        },
        /** El equipo avisa de un cambio de estado del último trabajo (JBSts_Running…). */
        copiaAvisa: (estado) => { if (ultimo) ultimo.avisar(estado); },
        liberados,
        colgados,
        llegaSeguro: (...a) => llegaSeguro(...a),
        cancelados,
        llegaTrabajo,
        getStore: () => store,
        /** Los ficheros de Object.save, tal como quedaron. */
        getFicheros: () => ficheros,
        /** Las peticiones HTTP que hizo la app: [{url, method, cuerpo}]. */
        peticiones: () => peticiones,
        /** Vuelve a poner los Object.save/load de ESTE equipo (son globales). */
        activar,
        /** El equipo vuelve a dejar leer la memoria (como si hubiera despertado). */
        memoriaResponde: () => { memoriaFalla = null; },
        /** Borra sólo los ficheros: imita una reinstalación si no sobreviven. */
        borrarFicheros: () => { ficheros = {}; },
        imprimir: agregar,
        pantalla: () => pantallaActual,
        textos: () => pantallaActual.filter((w) => w instanceof Label || w instanceof Button).map((w) => w.text).join(' | '),
        /** Ids de los botones visibles ahora mismo. */
        botones: () => pantallaActual.filter((w) => w instanceof Button).map((w) => w.id),
        /**
         * Toca un botón como lo haría una persona: se elige entre los VISIBLES (por id
         * completo, por id sin el prefijo de ámbito, o por texto exacto) y luego se
         * dispara a quien llamaría el equipo: el primer listener con ese id.
         *
         * Si el id del botón visible está pisado por otra pantalla, aquí se ejecuta el
         * callback de la otra: exactamente el fallo del equipo.
         */
        pulsar: (sel) => {
            const visibles = pantallaActual.filter((w) => w instanceof Button);
            const porId = visibles.filter((w) => w.id === sel);
            const porSufijo = visibles.filter((w) => w.id.endsWith('_' + sel));
            const porTexto = visibles.filter((w) => w.text === sel);
            const cand = porId.length ? porId : porSufijo.length ? porSufijo : porTexto;
            if (cand.length === 0) {
                throw new Error('no hay botón "' + sel + '" en: ' + visibles.map((w) => w.id).join(','));
            }
            if (cand.length > 1) {
                throw new Error('botón "' + sel + '" ambiguo: ' + cand.map((w) => w.id).join(','));
            }
            const l = listeners.filter((x) => x.id === cand[0].id)[0];
            (l ? l.cb : cand[0].cb_released)();
        },
    };
}
