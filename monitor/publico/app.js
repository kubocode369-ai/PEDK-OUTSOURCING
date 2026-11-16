// Monitor Vizo — panel. Sin librerías: todo se pinta con plantillas y SVG.

const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtN = (n) => (typeof n === 'number' ? n.toLocaleString('es-EC') : '—');
const NIVEL_TXT = { ok: 'Todo bien', aviso: 'Aviso', error: 'Error', falla: 'Falla', sin: 'Sin conexión', info: 'Info' };
const PESO = { sin: 4, falla: 3, error: 2, aviso: 1, ok: 0, info: 0 };
const CONTADORES = {
    total: 'Páginas totales (impresión + copia)', encendidos: 'Veces que se encendió',
    hojas: 'Hojas impresas (total)', mono: 'Páginas monocromo', a4: 'Páginas A4', carta: 'Páginas carta',
    oficio: 'Páginas oficio', fbCopia: 'Copias desde el cristal', fbPc: 'Escaneos al PC (cristal)',
    adfCopia: 'Copias desde el alimentador', adfPc: 'Escaneos al PC (alimentador)',
};

let datos = null;
let filtro = leerFiltro();
let reloj = null;

/* ---------------- utilidades ---------------- */

async function api(metodo, ruta, cuerpo) {
    const r = await fetch(ruta, {
        method: metodo,
        headers: cuerpo ? { 'Content-Type': 'application/json' } : {},
        body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 && j.error === 'sesion') {
        mostrarAcceso(false);
        throw new Error('sesion');
    }
    if (!r.ok) throw new Error(j.error || 'Error ' + r.status);
    return j;
}

function hace(t) {
    if (!t) return 'nunca';
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return 'hace un momento';
    if (s < 3600) return 'hace ' + Math.round(s / 60) + ' min';
    if (s < 86400) return 'hace ' + Math.round(s / 3600) + ' h';
    return 'hace ' + Math.round(s / 86400) + ' d';
}
const fecha = (t) => new Date(t).toLocaleDateString('es-EC', { day: 'numeric', month: 'short' });
const fechaHora = (t) => new Date(t).toLocaleString('es-EC', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function chip(nivel, texto) {
    return `<span class="chip n-${esc(nivel)}">${esc(texto ?? NIVEL_TXT[nivel] ?? nivel)}</span>`;
}

function leerFiltro() {
    try {
        return Object.assign({ empresa: '', buscar: '', problemas: false }, JSON.parse(localStorage.getItem('monitor.filtro') || '{}'));
    } catch {
        return { empresa: '', buscar: '', problemas: false };
    }
}
function guardarFiltro() {
    try { localStorage.setItem('monitor.filtro', JSON.stringify(filtro)); } catch { /* sin almacenamiento */ }
}

const nombreDe = (i) => i.nombre || i.serie;
const empresaDe = (id) => (datos.empresas.find((e) => e.id === id) || null);
const atender = (i) => i.nivel !== 'ok' || i.llevar.length > 0;

/* ---------------- acceso ---------------- */

function mostrarAcceso(crear) {
    clearInterval(reloj);
    $('#tablero').hidden = true;
    $('#acciones').hidden = true;
    $('#acceso').hidden = false;
    $('#accesoTitulo').textContent = crear ? 'Crear la contraseña' : 'Entrar';
    $('#accesoTexto').textContent = crear
        ? 'Es la primera vez. Elija la contraseña del monitor (mínimo 6 caracteres).'
        : 'Escriba la contraseña del monitor.';
    $('#clave').autocomplete = crear ? 'new-password' : 'current-password';
    $('#clave').focus();
}

$('#fAcceso').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const err = $('#accesoError');
    err.hidden = true;
    try {
        await api('POST', '/api/v1/sesion', { clave: $('#clave').value });
        $('#clave').value = '';
        entrar();
    } catch (e) {
        err.textContent = e.message;
        err.hidden = false;
    }
});

$('#bSalir').addEventListener('click', async () => {
    await api('DELETE', '/api/v1/sesion');
    mostrarAcceso(false);
});

async function entrar() {
    $('#acceso').hidden = true;
    $('#tablero').hidden = false;
    $('#acciones').hidden = false;
    await cargar();
    // Enlace directo a una impresora: ...#imp=SERIE
    const m = /^#imp=([A-Za-z0-9_-]+)$/.exec(location.hash);
    if (m) abrirFicha(m[1]);
    clearInterval(reloj);
    reloj = setInterval(() => cargar().catch(() => {}), 60000);
}

/* ---------------- tablero ---------------- */

async function cargar() {
    datos = await api('GET', '/api/v1/resumen');
    pintar();
}

function filtradas() {
    const q = filtro.buscar.trim().toLowerCase();
    return datos.impresoras.filter((i) => {
        if (filtro.empresa === '_sin' && i.empresaId) return false;
        if (filtro.empresa && filtro.empresa !== '_sin' && i.empresaId !== filtro.empresa) return false;
        if (filtro.problemas && !atender(i)) return false;
        if (q && ![i.nombre, i.serie, i.ubicacion, i.modelo, (empresaDe(i.empresaId) || {}).nombre]
            .some((x) => String(x || '').toLowerCase().includes(q))) return false;
        return true;
    });
}

function pintar() {
    const todas = datos.impresoras;
    const k = {
        total: todas.length,
        fallas: todas.filter((i) => i.nivel === 'falla' || i.nivel === 'error').length,
        llevar: todas.filter((i) => i.llevar.length).length,
        sin: todas.filter((i) => i.sinConexion).length,
        nuevas: todas.filter((i) => !i.empresaId).length,
    };
    $('#kpis').innerHTML = [
        ['', k.total, 'Impresoras', '', null],
        ['problemas', k.fallas, 'Con errores o fallas', k.fallas ? 'falla' : 'ok', null],
        ['problemas', k.llevar, 'Necesitan insumos o visita', k.llevar ? 'aviso' : 'ok', null],
        ['problemas', k.sin, 'Sin conexión', k.sin ? 'sin' : 'ok', null],
        ['_sin', k.nuevas, 'Sin asignar a empresa', k.nuevas ? 'aviso' : 'ok', null],
    ].map(([f, v, t, n]) => `<button class="tarjeta kpi" data-f="${f}" type="button">
        <div class="v">${v}</div><div class="e">${n ? chip(n, t) : esc(t)}</div></button>`).join('');

    // Selector de empresas
    const sel = $('#fEmpresa');
    sel.innerHTML = `<option value="">Todas las empresas</option><option value="_sin">Sin asignar</option>`
        + datos.empresas.map((e) => `<option value="${esc(e.id)}">${esc(e.nombre)}</option>`).join('');
    sel.value = filtro.empresa;
    if (sel.value !== filtro.empresa) { filtro.empresa = ''; sel.value = ''; }
    $('#fBuscar').value = filtro.buscar;
    $('#fProblemas').checked = filtro.problemas;
    $('#actualizado').textContent = 'Actualizado ' + new Date(datos.ahora).toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit' });

    const lista = filtradas();
    const grupos = $('#grupos');
    if (!todas.length) {
        grupos.innerHTML = `<div class="tarjeta vacio"><h2>Todavía no ha informado ninguna impresora</h2>
            <p>En la impresora: <b>Ajustes → Diagnóstico → Consumibles</b>. Mandará su primer informe a este PC
            y aparecerá aquí en "Sin asignar".</p>
            <p class="peq">Dirección que usa la impresora: <code>http://&lt;IP de este PC&gt;:${location.port || 80}/api/v1/reporte</code></p></div>`;
        return;
    }
    const orden = (a, b) => PESO[b.nivel] - PESO[a.nivel] || nombreDe(a).localeCompare(nombreDe(b));
    const bloques = [];
    const sinEmp = lista.filter((i) => !i.empresaId).sort(orden);
    if (sinEmp.length) bloques.push(grupo(null, sinEmp));
    for (const e of datos.empresas) {
        const suyas = lista.filter((i) => i.empresaId === e.id).sort(orden);
        if (suyas.length) bloques.push(grupo(e, suyas));
    }
    grupos.innerHTML = bloques.join('') || `<div class="tarjeta vacio">Ninguna impresora coincide con el filtro.</div>`;
}

function grupo(emp, lista) {
    const cuenta = (n) => lista.filter((i) => i.nivel === n).length;
    const cuentas = ['falla', 'error', 'aviso', 'sin'].filter((n) => cuenta(n)).map((n) => chip(n, cuenta(n) + ' ' + NIVEL_TXT[n].toLowerCase())).join('');
    return `<section class="grupo ${emp ? '' : 'grupo-sin'}">
      <div class="grupo-cab"><h2>${emp ? esc(emp.nombre) : 'Sin asignar'}</h2>
        <span class="suave peq">${lista.length} impresora${lista.length === 1 ? '' : 's'}${emp && emp.contacto ? ' · ' + esc(emp.contacto) : ''}</span>
        <span class="cuentas">${cuentas}</span></div>
      ${emp ? '' : '<p class="suave peq" style="margin:-4px 2px 10px">Impresoras que acaban de empezar a informar. Ábralas para ponerles nombre y empresa.</p>'}
      <div class="rejilla">${lista.map(tarjeta).join('')}</div></section>`;
}

function medidor(nombre, c) {
    const pct = c.pct;
    const n = c.nivel === 'info' ? 'ok' : c.nivel;
    let pron = '';
    const quedan = c.hojasRestantes != null ? `~${fmtN(c.hojasRestantes)} hojas` : '';
    if (c.pronostico) pron = `<span class="pron">${c.pronostico.dias > 365 ? 'Dura más de un año al ritmo actual' : 'Se acaba en ~' + c.pronostico.dias + ' días · ' + fecha(c.pronostico.fecha)}${quedan ? ' · ' + quedan : ''}</span>`;
    else if (quedan) pron = `<span class="pron">Quedan ${quedan}${c.modelo ? ' · ' + esc(c.modelo) : ''}</span>`;
    else if (c.estado !== null && c.estado !== 0) pron = `<span class="pron">${esc(c.texto)}</span>`;
    return `<div class="medidor"><span class="et">${nombre}</span>
      <span class="barra n-${n} ${pct === null ? 'vacia' : ''}" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct ?? ''}" aria-label="${nombre}"><i style="width:${pct ?? 0}%"></i></span>
      <span class="pct">${pct === null ? '—' : pct + '%'}</span>${pron}</div>`;
}

function tarjeta(i) {
    const alertas = i.alertas.slice(0, 4).map((a) => chip(a.nivel, a.texto)).join('')
        + (i.alertas.length > 4 ? `<span class="suave peq">+${i.alertas.length - 4} más</span>` : '');
    return `<button class="tarjeta imp n-${i.nivel}" data-serie="${esc(i.serie)}" type="button">
      <div class="imp-cab"><div><div class="imp-nombre">${esc(nombreDe(i))}</div>
        <div class="imp-sub">${esc([i.ubicacion, i.nombre ? i.serie : i.modelo].filter(Boolean).join(' · '))}</div></div>
        ${chip(i.nivel)}</div>
      ${medidor('Tóner', i.toner)}
      ${medidor('Tambor', i.tambor)}
      ${alertas ? `<div class="alertas">${alertas}</div>` : ''}
      ${i.llevar.length ? `<div class="llevar"><b>Llevar:</b> ${esc(i.llevar.join(', '))}</div>` : ''}
      <div class="imp-pie"><span>${i.sinConexion ? 'Último informe ' : 'Informó '}${hace(i.ultimoReporte)}</span>
        <span class="num">${typeof i.cont.hojas === 'number' ? fmtN(i.cont.hojas) + ' hojas' : ''}${i.hojasDia !== null ? ' · ' + fmtN(i.hojasDia) + '/día' : ''}</span></div>
    </button>`;
}

$('#kpis').addEventListener('click', (ev) => {
    const b = ev.target.closest('.kpi');
    if (!b) return;
    const f = b.dataset.f;
    filtro = { empresa: f === '_sin' ? '_sin' : '', buscar: '', problemas: f === 'problemas' };
    guardarFiltro();
    pintar();
});
$('#fEmpresa').addEventListener('change', (e) => { filtro.empresa = e.target.value; guardarFiltro(); pintar(); });
$('#fBuscar').addEventListener('input', (e) => { filtro.buscar = e.target.value; guardarFiltro(); pintar(); });
$('#fProblemas').addEventListener('change', (e) => { filtro.problemas = e.target.checked; guardarFiltro(); pintar(); });
$('#grupos').addEventListener('click', (ev) => {
    const t = ev.target.closest('.imp');
    if (t) abrirFicha(t.dataset.serie);
});

/* ---------------- ficha de una impresora ---------------- */

const PIEZAS_FICHA = [
    ['fusor', 'Fusor', 'No da porcentaje: avisa cuando está cerca del fin de vida o falla.'],
    ['residual', 'Depósito de tóner residual', 'Avisa cuando está casi lleno o lleno.'],
    ['rodillo', 'Rodillo / transferencia', 'Avisa cuando está cerca del fin de vida.'],
    ['papel', 'Papel y bandejas', ''],
    ['atasco', 'Atascos', ''],
    ['tapa', 'Tapas', ''],
    ['escaner', 'Escáner', ''],
    ['hardware', 'Hardware (motores, ventiladores, láser)', ''],
    ['red', 'Red', ''],
    ['otro', 'Otros', ''],
];

async function abrirFicha(serie) {
    const d = $('#dFicha');
    d.innerHTML = `<div class="d-cab"><h2>Cargando…</h2><button class="b cerrar" type="button" aria-label="Cerrar">×</button></div>`;
    if (!d.open) d.showModal();
    history.replaceState(null, '', '#imp=' + serie);
    try {
        pintarFicha(await api('GET', '/api/v1/impresoras/' + encodeURIComponent(serie)));
    } catch (e) {
        d.querySelector('h2').textContent = e.message;
    }
}

function pieza(nombre, nivel, texto, detalle) {
    return `<div class="pieza"><div class="t">${esc(nombre)} ${chip(nivel, NIVEL_TXT[nivel])}</div>
      <div class="d">${texto}</div>${detalle ? `<div class="d peq">${detalle}</div>` : ''}</div>`;
}

function piezaCartucho(nombre, c, recambios) {
    const n = c.nivel === 'info' ? 'ok' : c.nivel;
    let t = c.pct === null ? 'El equipo no dio el porcentaje.' : `<b class="num" style="font-size:22px">${c.pct}%</b> restante · ${esc(c.texto)}`;
    if (c.modelo) t += `<br>Modelo: <b>${esc(c.modelo)}</b>`;
    if (c.hojasRestantes != null) t += ` · el equipo calcula <b>~${fmtN(c.hojasRestantes)} hojas</b> más`;
    if (c.hojas != null) t += ` · lleva ${fmtN(c.hojas)} hojas`;
    let det = '';
    if (c.pronostico) det = `Al ritmo actual se acaba en <b>~${c.pronostico.dias} días</b> (${fecha(c.pronostico.fecha)})`
        + (c.pronostico.porDia != null ? `, ${c.pronostico.porDia}%/día` : '')
        + (c.pronostico.fuente === 'equipo' ? ', según las hojas que calcula el equipo y lo que se imprime al día.' : '.');
    else if (c.pct !== null) det = 'El pronóstico de días aparece cuando haya al menos un día de datos.';
    if (recambios.length) det += `<br>Último cambio: ${fecha(recambios[recambios.length - 1].t)}.`;
    return pieza(nombre, n, t, det);
}

function pintarFicha(f) {
    const i = f.impresora;
    const emp = empresaDe(i.empresaId);
    const porPieza = (p) => i.alertas.filter((a) => a.pieza === p);
    const piezas = [piezaCartucho('Tóner', i.toner, f.recambios.toner), piezaCartucho('Tambor', i.tambor, f.recambios.tambor)];
    for (const [p, nombre, nota] of PIEZAS_FICHA) {
        const al = porPieza(p);
        if (!al.length && !['fusor', 'residual', 'rodillo'].includes(p)) continue;
        const nivel = al.reduce((a, b) => (PESO[b.nivel] > PESO[a] ? b.nivel : a), 'ok');
        const texto = al.length
            ? al.map((a) => `<b>${esc(a.texto)}</b>${a.accion ? ' — ' + esc(a.accion) : ''} <span class="suave">(desde ${fechaHora(a.desde)})</span>`).join('<br>')
            : 'Sin avisos.';
        piezas.push(pieza(nombre, nivel, texto, al.length ? '' : esc(nota)));
    }
    const cont = Object.entries(i.cont).map(([k, v]) => `<tr><td>${esc(CONTADORES[k] || k)}</td><td class="n">${fmtN(v)}</td></tr>`).join('');
    const ev = f.eventos.slice(0, 60).map((e) => `<tr><td class="num">${fechaHora(e.t)}</td>
        <td>${e.tipo === '+' ? chip(e.nivel === 'info' ? 'info' : e.nivel, 'Aparece') : chip('ok', 'Resuelto')}</td>
        <td>${esc(e.texto)}<div class="suave peq">${esc(e.id)}</div></td></tr>`).join('');

    $('#dFicha').innerHTML = `
      <div class="d-cab"><h2>${esc(nombreDe(i))}</h2>${chip(i.nivel)}<button class="b cerrar" type="button" aria-label="Cerrar">×</button></div>
      <div class="d-cuerpo">
        <div class="datos">
          <div><span>Empresa</span>${emp ? esc(emp.nombre) : '<b class="error">Sin asignar</b>'}</div>
          <div><span>Ubicación</span>${esc(i.ubicacion || '—')}</div>
          <div><span>Serie</span>${esc(i.serie)}</div>
          <div><span>Modelo</span>${esc(i.modelo || '—')}</div>
          <div><span>Último informe</span>${i.ultimoReporte ? fechaHora(i.ultimoReporte) + ' (' + hace(i.ultimoReporte) + ')' : '—'}</div>
          <div><span>Informa desde</span>${i.primerReporte ? fecha(i.primerReporte) : '—'}</div>
          <div><span>IP en su red</span>${esc(i.ipLocal || '—')}</div>
          <div><span>IP de origen</span>${esc(i.ip || '—')}</div>
          <div><span>Firmware</span>${esc((i.fw && (i.fw.dc || i.fw.ec)) || '—')}</div>
          <div><span>Cobertura media</span>${i.cobertura === null ? '—' : i.cobertura + ' %'}</div>
          <div><span>Hojas al día (30 d)</span>${i.hojasDia === null ? '—' : fmtN(i.hojasDia)}</div>
        </div>
        ${i.sinConexion ? `<div class="llevar">${chip('sin')} No informa desde ${fechaHora(i.ultimoReporte)}. Puede estar apagada, sin red o con la app cerrada.</div>` : ''}
        ${!i.canal ? `<div class="llevar">${chip('aviso', 'Aviso')} La app no está escuchando el canal de estados: los avisos del fusor y otros no llegarán.</div>` : ''}
        ${i.llevar.length ? `<div class="llevar"><b>Llevar en la próxima visita:</b> ${esc(i.llevar.join(', '))}</div>` : ''}
        <section><h3>Consumibles y piezas</h3><div class="piezas">${piezas.join('')}</div></section>
        <section><h3>Tóner y tambor en el tiempo</h3>${graficaLineas(f.grafica)}</section>
        <section><h3>Hojas impresas por día</h3>${graficaBarras(f.diarias)}</section>
        ${cont ? `<section><h3>Contadores del equipo</h3><table class="tabla">${cont}</table></section>` : ''}
        <section><h3>Historial de avisos</h3>${ev ? `<div class="desliza"><table class="tabla"><tr><th>Cuándo</th><th></th><th>Qué</th></tr>${ev}</table></div>` : '<p class="suave">Sin avisos registrados.</p>'}</section>
        <section><h3>Datos de la impresora</h3>
          <form class="formu" id="fImp">
            <div class="fila">
              <div><label class="campo" for="iNombre">Nombre</label><input id="iNombre" name="nombre" maxlength="120" value="${esc(i.nombre)}" placeholder="p. ej. Recepción"></div>
              <div><label class="campo" for="iEmpresa">Empresa</label><select id="iEmpresa" name="empresaId"><option value="">Sin asignar</option>
                ${datos.empresas.map((e) => `<option value="${esc(e.id)}" ${e.id === i.empresaId ? 'selected' : ''}>${esc(e.nombre)}</option>`).join('')}</select></div>
            </div>
            <label class="campo" for="iUbic">Ubicación</label><input id="iUbic" name="ubicacion" maxlength="120" value="${esc(i.ubicacion)}" placeholder="p. ej. Piso 2, contabilidad">
            <label class="campo" for="iNotas">Notas</label><textarea id="iNotas" name="notas" rows="2" maxlength="120">${esc(i.notas)}</textarea>
            <div class="acc"><button class="b b-pri" type="submit">Guardar</button>
              ${datos.empresas.length ? '' : '<span class="suave peq">Cree primero una empresa en el botón "Empresas".</span>'}
              <button class="b b-peligro" type="button" id="bBorrarImp">Quitar del monitor</button></div>
            <p class="peq" id="impMsg"></p>
          </form></section>
      </div>`;
    activarGraficas($('#dFicha'));
    $('#fImp').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        try {
            await api('PUT', '/api/v1/impresoras/' + encodeURIComponent(i.serie), Object.fromEntries(fd));
            $('#impMsg').textContent = 'Guardado.';
            await cargar();
            pintarFicha(await api('GET', '/api/v1/impresoras/' + encodeURIComponent(i.serie)));
        } catch (e) {
            $('#impMsg').textContent = e.message;
        }
    });
    $('#bBorrarImp').addEventListener('click', async () => {
        if (!confirm('¿Quitar ' + nombreDe(i) + ' del monitor? Se borra su historia. Si la impresora vuelve a informar, aparecerá otra vez en "Sin asignar".')) return;
        await api('DELETE', '/api/v1/impresoras/' + encodeURIComponent(i.serie));
        $('#dFicha').close();
        cargar();
    });
}

document.addEventListener('click', (ev) => {
    const b = ev.target.closest('.cerrar');
    if (b) b.closest('dialog').close();
});
$('#dFicha').addEventListener('close', () => history.replaceState(null, '', location.pathname));
for (const d of document.querySelectorAll('dialog')) {
    d.addEventListener('click', (ev) => { if (ev.target === d) d.close(); });
}

/* ---------------- gráficas (SVG a mano) ---------------- */

const G = { w: 680, h: 220, izq: 36, der: 12, arr: 10, aba: 26 };

function graficaLineas(puntos) {
    const util = puntos.filter((p) => p.toner !== null || p.tambor !== null);
    if (util.length < 2) return '<p class="suave">Hace falta más de un informe para dibujar la evolución.</p>';
    const t0 = util[0].t, t1 = util[util.length - 1].t;
    const x = (t) => G.izq + (t1 === t0 ? 0 : (t - t0) / (t1 - t0)) * (G.w - G.izq - G.der);
    const y = (v) => G.arr + (1 - v / 100) * (G.h - G.arr - G.aba);
    const camino = (k) => {
        let d = '', abierto = false;
        for (const p of util) {
            if (p[k] === null) { abierto = false; continue; }
            d += (abierto ? 'L' : 'M') + x(p.t).toFixed(1) + ' ' + y(p[k]).toFixed(1);
            abierto = true;
        }
        return d;
    };
    const rej = [0, 25, 50, 75, 100].map((v) => `<line class="${v ? 'rej' : 'base'}" x1="${G.izq}" x2="${G.w - G.der}" y1="${y(v)}" y2="${y(v)}"/>
        <text class="eje" x="${G.izq - 6}" y="${y(v) + 4}" text-anchor="end">${v}%</text>`).join('');
    const marcas = [];
    for (let k = 0; k <= 4; k++) {
        const t = t0 + (t1 - t0) * k / 4;
        marcas.push(`<text class="eje" x="${x(t)}" y="${G.h - 6}" text-anchor="${k === 0 ? 'start' : k === 4 ? 'end' : 'middle'}">${fecha(t)}</text>`);
    }
    const tabla = util.slice(-40).reverse().map((p) => `<tr><td>${fechaHora(p.t)}</td><td class="n">${p.toner ?? '—'}</td><td class="n">${p.tambor ?? '—'}</td></tr>`).join('');
    return `<div class="leyenda"><span><i style="background:var(--serie-1)"></i>Tóner</span><span><i style="background:var(--serie-2)"></i>Tambor</span></div>
      <div class="grafica" data-tipo="lineas" data-puntos='${esc(JSON.stringify(util.map((p) => [p.t, p.toner, p.tambor])))}' data-t0="${t0}" data-t1="${t1}">
      <svg viewBox="0 0 ${G.w} ${G.h}" role="img" aria-label="Porcentaje de tóner y tambor en el tiempo">
        ${rej}${marcas.join('')}
        <path d="${camino('toner')}" fill="none" stroke="var(--serie-1)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
        <path d="${camino('tambor')}" fill="none" stroke="var(--serie-2)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
        <g class="cruz" visibility="hidden"><line class="base" y1="${G.arr}" y2="${G.h - G.aba}"/>
          <circle r="4.5" fill="var(--serie-1)" stroke="var(--sup)" stroke-width="2" data-k="1"/>
          <circle r="4.5" fill="var(--serie-2)" stroke="var(--sup)" stroke-width="2" data-k="2"/></g>
        <rect class="zona" x="${G.izq}" y="0" width="${G.w - G.izq - G.der}" height="${G.h}" fill="transparent"/>
      </svg><div class="tip" hidden></div></div>
      <details class="peq"><summary class="suave">Ver como tabla</summary><table class="tabla"><tr><th>Cuándo</th><th class="n">Tóner %</th><th class="n">Tambor %</th></tr>${tabla}</table></details>`;
}

function graficaBarras(dias) {
    if (!dias.length) return '<p class="suave">Aparecerá cuando el equipo dé el contador de hojas durante al menos dos días.</p>';
    const max = Math.max(10, ...dias.map((d) => d.hojas));
    const tope = Math.ceil(max / 10) * 10;
    const ancho = (G.w - G.izq - G.der) / dias.length;
    const y = (v) => G.arr + (1 - v / tope) * (G.h - G.arr - G.aba);
    const base = y(0);
    const barras = dias.map((d, k) => {
        const bx = G.izq + k * ancho + 1, bw = Math.max(2, ancho - 2), by = y(d.hojas), bh = base - by;
        const r = Math.min(4, bw / 2, bh);
        const forma = bh <= 0 ? '' : `<path d="M${bx} ${base}V${by + r}q0 -${r} ${r} -${r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${base}z" fill="var(--serie-1)"/>`;
        return `<g class="barra-d" data-txt="${esc(new Date(d.dia + 'T12:00').toLocaleDateString('es-EC', { weekday: 'short', day: 'numeric', month: 'short' }) + ': ' + fmtN(d.hojas) + ' hojas')}">
          <rect x="${G.izq + k * ancho}" y="${G.arr}" width="${ancho}" height="${base - G.arr}" fill="transparent"/>${forma}</g>`;
    }).join('');
    const rej = [0, tope / 2, tope].map((v) => `<line class="${v ? 'rej' : 'base'}" x1="${G.izq}" x2="${G.w - G.der}" y1="${y(v)}" y2="${y(v)}"/>
        <text class="eje" x="${G.izq - 6}" y="${y(v) + 4}" text-anchor="end">${fmtN(v)}</text>`).join('');
    const ini = new Date(dias[0].dia + 'T12:00'), fin = new Date(dias[dias.length - 1].dia + 'T12:00');
    return `<div class="grafica" data-tipo="barras"><svg viewBox="0 0 ${G.w} ${G.h}" role="img" aria-label="Hojas impresas por día">
        ${rej}${barras}
        <text class="eje" x="${G.izq}" y="${G.h - 6}">${fecha(ini)}</text>
        <text class="eje" x="${G.w - G.der}" y="${G.h - 6}" text-anchor="end">${fecha(fin)}</text>
      </svg><div class="tip" hidden></div></div>`;
}

function activarGraficas(raiz) {
    for (const g of raiz.querySelectorAll('.grafica')) {
        const svg = g.querySelector('svg');
        const tip = g.querySelector('.tip');
        const aPantalla = (sx, sy) => {
            const r = svg.getBoundingClientRect(), gr = g.getBoundingClientRect();
            return [sx / G.w * r.width + r.left - gr.left, sy / G.h * r.height + r.top - gr.top];
        };
        if (g.dataset.tipo === 'lineas') {
            const pts = JSON.parse(g.dataset.puntos);
            const t0 = +g.dataset.t0, t1 = +g.dataset.t1;
            const x = (t) => G.izq + (t1 === t0 ? 0 : (t - t0) / (t1 - t0)) * (G.w - G.izq - G.der);
            const y = (v) => G.arr + (1 - v / 100) * (G.h - G.arr - G.aba);
            const cruz = svg.querySelector('.cruz');
            svg.querySelector('.zona').addEventListener('pointermove', (ev) => {
                const r = svg.getBoundingClientRect();
                const sx = (ev.clientX - r.left) / r.width * G.w;
                let mejor = pts[0];
                for (const p of pts) if (Math.abs(x(p[0]) - sx) < Math.abs(x(mejor[0]) - sx)) mejor = p;
                const px = x(mejor[0]);
                cruz.setAttribute('visibility', 'visible');
                cruz.querySelector('line').setAttribute('x1', px);
                cruz.querySelector('line').setAttribute('x2', px);
                for (const c of cruz.querySelectorAll('circle')) {
                    const v = mejor[+c.dataset.k];
                    c.setAttribute('visibility', v === null ? 'hidden' : 'visible');
                    if (v !== null) { c.setAttribute('cx', px); c.setAttribute('cy', y(v)); }
                }
                tip.innerHTML = `<b>${fechaHora(mejor[0])}</b><br>Tóner ${mejor[1] ?? '—'}% · Tambor ${mejor[2] ?? '—'}%`;
                const [lx, ly] = aPantalla(px, Math.min(y(mejor[1] ?? 100), y(mejor[2] ?? 100)));
                tip.style.left = lx + 'px'; tip.style.top = ly + 'px';
                tip.hidden = false;
            });
            svg.querySelector('.zona').addEventListener('pointerleave', () => { cruz.setAttribute('visibility', 'hidden'); tip.hidden = true; });
        } else {
            for (const b of svg.querySelectorAll('.barra-d')) {
                b.addEventListener('pointerenter', () => {
                    const r = b.querySelector('rect');
                    const [lx, ly] = aPantalla(+r.getAttribute('x') + +r.getAttribute('width') / 2, +r.getAttribute('y') + 20);
                    tip.textContent = b.dataset.txt;
                    tip.style.left = lx + 'px'; tip.style.top = ly + 'px';
                    tip.hidden = false;
                    b.querySelector('path')?.setAttribute('fill-opacity', '.75');
                });
                b.addEventListener('pointerleave', () => { tip.hidden = true; b.querySelector('path')?.removeAttribute('fill-opacity'); });
            }
        }
    }
}

/* ---------------- empresas ---------------- */

$('#bEmpresas').addEventListener('click', () => { pintarEmpresas(); $('#dEmpresas').showModal(); });

function pintarEmpresas(editando) {
    const e = editando ? empresaDe(editando) : null;
    const cuantas = (id) => datos.impresoras.filter((i) => i.empresaId === id).length;
    $('#dEmpresas').innerHTML = `
      <div class="d-cab"><h2>Empresas</h2><button class="b cerrar" type="button" aria-label="Cerrar">×</button></div>
      <div class="d-cuerpo">
        <div class="lista-emp">${datos.empresas.map((x) => `<div class="fila-emp"><div><b>${esc(x.nombre)}</b>
            <div class="suave peq">${cuantas(x.id)} impresora(s)${x.contacto ? ' · ' + esc(x.contacto) : ''}${x.telefono ? ' · ' + esc(x.telefono) : ''}</div></div>
            <button class="b b-mini" data-ed="${esc(x.id)}" type="button">Editar</button>
            <button class="b b-mini b-peligro" data-bo="${esc(x.id)}" type="button">Borrar</button></div>`).join('')
            || '<p class="suave">Todavía no hay empresas.</p>'}</div>
        <form class="formu" id="fEmp">
          <h3>${e ? 'Editar ' + esc(e.nombre) : 'Nueva empresa'}</h3>
          <label class="campo" for="eNombre">Nombre</label><input id="eNombre" name="nombre" required maxlength="120" value="${esc(e ? e.nombre : '')}">
          <div class="fila">
            <div><label class="campo" for="eContacto">Contacto</label><input id="eContacto" name="contacto" maxlength="120" value="${esc(e ? e.contacto : '')}"></div>
            <div><label class="campo" for="eTel">Teléfono</label><input id="eTel" name="telefono" maxlength="120" value="${esc(e ? e.telefono : '')}"></div>
          </div>
          <label class="campo" for="eDir">Dirección</label><input id="eDir" name="direccion" maxlength="120" value="${esc(e ? e.direccion : '')}">
          <div class="acc"><button class="b b-pri" type="submit">${e ? 'Guardar' : 'Crear empresa'}</button>
            ${e ? '<button class="b" type="button" id="eCancelar">Cancelar</button>' : ''}</div>
          <p class="peq error" id="empMsg"></p>
        </form>
      </div>`;
    const d = $('#dEmpresas');
    d.querySelectorAll('[data-ed]').forEach((b) => b.addEventListener('click', () => pintarEmpresas(b.dataset.ed)));
    d.querySelectorAll('[data-bo]').forEach((b) => b.addEventListener('click', async () => {
        const x = empresaDe(b.dataset.bo);
        if (!confirm('¿Borrar la empresa ' + x.nombre + '? Sus impresoras pasan a "Sin asignar"; no se borra su historia.')) return;
        await api('DELETE', '/api/v1/empresas/' + x.id);
        await cargar();
        pintarEmpresas();
    }));
    $('#eCancelar')?.addEventListener('click', () => pintarEmpresas());
    $('#fEmp').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const cuerpo = Object.fromEntries(new FormData(ev.target));
        try {
            await api(e ? 'PUT' : 'POST', '/api/v1/empresas' + (e ? '/' + e.id : ''), cuerpo);
            await cargar();
            pintarEmpresas();
        } catch (er) {
            $('#empMsg').textContent = er.message;
        }
    });
}

/* ---------------- actividad ---------------- */

$('#bEventos').addEventListener('click', async () => {
    const d = $('#dEventos');
    d.innerHTML = `<div class="d-cab"><h2>Actividad reciente</h2><button class="b cerrar" type="button" aria-label="Cerrar">×</button></div><div class="d-cuerpo">Cargando…</div>`;
    d.showModal();
    const ev = await api('GET', '/api/v1/eventos');
    const imp = (s) => datos.impresoras.find((i) => i.serie === s);
    d.querySelector('.d-cuerpo').innerHTML = ev.length ? `<div class="desliza"><table class="tabla"><tr><th>Cuándo</th><th>Impresora</th><th></th><th>Qué</th></tr>
      ${ev.map((e) => {
          const i = imp(e.serie);
          const emp = i && empresaDe(i.empresaId);
          return `<tr><td class="num">${fechaHora(e.t)}</td><td><b>${esc(i ? nombreDe(i) : e.serie)}</b><div class="suave peq">${esc(emp ? emp.nombre : 'Sin asignar')}</div></td>
            <td>${e.tipo === '+' ? chip(e.nivel === 'info' ? 'info' : e.nivel, 'Aparece') : chip('ok', 'Resuelto')}</td><td>${esc(e.texto)}</td></tr>`;
      }).join('')}</table></div>` : '<p class="suave">Sin actividad todavía.</p>';
});

/* ---------------- arranque ---------------- */

(async () => {
    const s = await api('GET', '/api/v1/sesion');
    if (s.dentro) entrar();
    else mostrarAcceso(s.crear);
})();
