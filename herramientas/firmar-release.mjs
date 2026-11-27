// Firma RELEASE segun "PEDK SDK Signing Method" (Pantum, SDK 1.24.000):
//   npm run sign:dev      -> build/vizo_signed.tar          (vizo.tar + sign.dat + dev.crt)
//   npm run sign:release  -> build/vizo_signed_official.tar (vizo_signed.tar + sign.dat + prod.crt)
// La capa release se firma con "prod": { cert, key } de package.json.
// Nuestro pedk-sign (1.00.012) no sabe hacerlo: su modo prod espera un sign.dat externo.
// Firma igual que pedk-sign: SHA1 sobre el fichero entero (clave EC -> ECDSA, DER).
//
// Ademas guarda una copia con nombre de version en build/versiones/.
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { execSync } from 'child_process';
import tar from 'tar';

const cwd = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json')));
const build = path.join(cwd, 'build');
const signed = path.join(build, pkg.name + '_signed.tar');
const official = path.join(build, pkg.name + '_signed_official.tar');
const cert = pkg.prod && pkg.prod.cert ? pkg.prod.cert : 'sign/prod.crt';
const key = pkg.prod && pkg.prod.key ? pkg.prod.key : 'sign/prod.key';

function fallo(msg) { console.error('ERROR: ' + msg); process.exit(1); }

if (!fs.existsSync(signed)) fallo('no existe ' + signed + '. Antes: npm run build && npm run sign:dev');
if (!fs.existsSync(cert) || !fs.existsSync(key)) fallo('falta el cert o la key de "prod" en package.json');

// La capa dev tiene que estar hecha con un cert de DESARROLLO (si no, el equipo la rechaza).
const devCrt = await new Promise((ok, ko) => {
  const trozos = [];
  tar.t({ file: signed, onentry: e => { if (e.path === 'dev.crt') e.on('data', d => trozos.push(d)); } })
    .then(() => ok(Buffer.concat(trozos))).catch(ko);
});
if (!devCrt.length) fallo(signed + ' no lleva dev.crt');
const certProd = new crypto.X509Certificate(fs.readFileSync(cert));
const certDev = new crypto.X509Certificate(devCrt);
if (certDev.fingerprint256 === certProd.fingerprint256)
  fallo('la capa dev esta firmada con el cert de produccion. En "dev" va el de desarrollo.');
if (new Date(certDev.validTo) < new Date()) fallo('el cert de desarrollo esta vencido (' + certDev.validTo + ')');

// Firmar y comprobar
const datos = fs.readFileSync(signed);
const s = crypto.createSign('SHA1'); s.update(datos);
const firma = s.sign(fs.readFileSync(key, 'utf-8'));
const v = crypto.createVerify('SHA1'); v.update(datos);
if (!v.verify(certProd.publicKey, firma)) fallo('la key de prod no casa con su cert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
try {
  fs.copyFileSync(signed, path.join(tmp, path.basename(signed)));
  fs.writeFileSync(path.join(tmp, 'sign.dat'), firma);
  fs.copyFileSync(cert, path.join(tmp, 'prod.crt'));
  await tar.c({ gzip: false, cwd: tmp, file: official }, [path.basename(signed), 'sign.dat', 'prod.crt']);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// Copia con nombre de version
let commit = 'sin-git';
try {
  commit = execSync('git rev-parse --short HEAD', { cwd }).toString().trim();
  // Solo cuenta como cambio lo que va dentro de la app (no package.json, sign/, herramientas/).
  const sucio = execSync('git status --porcelain -- src resources app.json vite.config.js', { cwd }).toString().trim();
  if (sucio) commit += '-con-cambios';
} catch (e) {}
const d = new Date(), p2 = n => String(n).padStart(2, '0');
const fecha = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
const carpeta = path.join(build, 'versiones');
fs.mkdirSync(carpeta, { recursive: true });
const copia = path.join(carpeta, `${pkg.name}_signed_official-${commit}-${fecha}.tar`);
fs.copyFileSync(official, copia);

console.log('OK');
console.log('  capa dev:     ' + certDev.serialNumber + ' (vence ' + certDev.validTo + ')');
console.log('  capa release: ' + certProd.serialNumber + ' (vence ' + certProd.validTo + ')');
console.log('  instalar:     ' + official);
console.log('  version:      ' + copia);
