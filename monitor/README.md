# Monitor Vizo

Recibe lo que manda cada impresora con Vizo (tóner, tambor, contadores y avisos del
fusor, depósito residual, rodillo, atascos, fallas…) y lo enseña agrupado por empresa,
con lo que hay que **llevar en la próxima visita** y cuándo se acaba cada cartucho.

## Usarlo en el PC (pruebas)

- **`Iniciar monitor.bat`** (doble clic): arranca el monitor y abre `http://localhost:8290`.
  La primera vez pide crear la contraseña. No cierre la ventana negra mientras quiera
  recibir informes.
- **`Ver demo.bat`**: 3 empresas y 8 impresoras de ejemplo con 60 días de historia, en
  `http://localhost:8091` y sin contraseña. No toca los datos reales.

Las impresoras mandan a `http://<IP del PC>:8290/api/v1/reporte` con la cabecera
`X-Vizo-Clave` (la de `datos/config.json`, `claveDispositivos`; la misma que
`MONITOREO_CLAVE` en `src/config.js`). Cada impresora se identifica por su **número de
serie**: la primera vez aparece en "Sin asignar" y se le pone nombre, ubicación y empresa.

## Ajustes (`datos/config.json`, se crea solo)

| Clave | Para qué | Por defecto |
|---|---|---|
| `claveDispositivos` | la que tienen que mandar las impresoras | `vizo-pruebas` |
| `intervaloS` | cada cuánto se le pide a la impresora que informe | 3600 |
| `sinConexionMin` | sin noticias en este tiempo = "Sin conexión" | 150 |
| `umbralToner` / `umbralTambor` | % por debajo del cual se avisa | 15 / 10 |
| `diasAnticipo` | si el pronóstico dice que se acaba antes, "Llevar" | 14 |

## Qué da cada pieza

- **Tóner y tambor**: % restante, estado del cartucho, pronóstico (días, fecha y hojas
  que quedan, a partir del ritmo desde el último cambio) y los cambios detectados.
- **Fusor, depósito residual, rodillo de transferencia**: el equipo NO da % de vida;
  sólo avisa cuando están cerca del fin de vida, al fin, o si fallan (temperatura,
  termistor, motor…). Se enseña así, sin inventar un porcentaje.
- **Contadores**: hojas impresas, por tamaño, copias y escaneos (cristal / alimentador).

Todo esto es lo que **promete el SDK**: está pendiente de medir en la BM5220ADW
(Diagnóstico → Consumibles).

## Pasarlo a la nube (más adelante)

Es Node sin dependencias: copiar la carpeta `monitor/` al servidor, `node servidor.mjs`
como servicio (systemd/pm2) y delante un proxy con HTTPS (Caddy o nginx). Variables:
`MONITOR_PUERTO`, `MONITOR_DATOS`. Cambiar `claveDispositivos` por una larga y nueva.

## Pruebas

`node monitor/prueba.mjs` (también corre con `npm test`).
