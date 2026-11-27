// pedk-build borra build/ entero. Esto aparta build/versiones/ antes de compilar
// y lo devuelve despues, para no perder los paquetes ya firmados.
//   node herramientas/versiones.mjs apartar | devolver
import fs from 'fs';
import path from 'path';

const cwd = process.cwd();
const versiones = path.join(cwd, 'build', 'versiones');
const aparte = path.join(cwd, '.versiones-apartadas');
const modo = process.argv[2];

if (modo === 'apartar') {
  if (fs.existsSync(aparte)) {
    // Quedo de un build que fallo a medias: no pisarlo, juntar.
    if (fs.existsSync(versiones)) fs.cpSync(versiones, aparte, { recursive: true });
  } else if (fs.existsSync(versiones)) {
    fs.cpSync(versiones, aparte, { recursive: true });
  }
} else if (modo === 'devolver') {
  if (fs.existsSync(aparte)) {
    fs.mkdirSync(versiones, { recursive: true });
    fs.cpSync(aparte, versiones, { recursive: true });
    fs.rmSync(aparte, { recursive: true, force: true });
  }
} else {
  console.error('uso: node herramientas/versiones.mjs apartar|devolver');
  process.exit(1);
}
