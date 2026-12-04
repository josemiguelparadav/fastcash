'use strict';
// Importa una cartera desde un archivo JSON (por defecto datos/cartera.json, que NO se sube a git).
// Uso: npm run importar [-- ruta/al/archivo.json]
// El formato está documentado en src/lib/importar.js. Los clientes ya existentes se omiten.
const fs = require('node:fs');
const path = require('node:path');
const { abrir } = require('../src/db');
const { asegurarAdmin } = require('../src/lib/usuarios');
const { importarCartera } = require('../src/lib/importar');

const archivo = path.resolve(process.argv[2] || path.join(__dirname, '..', 'datos', 'cartera.json'));
if (!fs.existsSync(archivo)) {
  console.error(`No se encontró ${archivo}`);
  process.exit(1);
}
const db = abrir(process.env.DB_PATH || path.join(__dirname, '..', 'data', 'fastcash.db'));
asegurarAdmin(db);
const adminId = db.prepare("SELECT id FROM usuarios WHERE rol = 'admin' ORDER BY id LIMIT 1").get()?.id ?? null;
const r = importarCartera(db, JSON.parse(fs.readFileSync(archivo, 'utf8')), {
  adminId,
  buscarArchivo: (nombre) => path.resolve(path.dirname(archivo), nombre),
  avisar: (m) => console.warn('  ! ' + m),
});
console.log(`Importación lista: ${r.clientes} clientes nuevos (${r.omitidos} ya existían), ${r.prestamos} créditos, ${r.pagos} cuotas marcadas como pagadas, ${r.documentos} documentos.`);
