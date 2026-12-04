'use strict';
// Carga automática de la cartera real al arrancar, SIN subirla a git (el repositorio es público).
// Origen, en este orden:
//   1. Variable de entorno CARTERA_JSON: el contenido de cartera.json (texto JSON o en base64).
//   2. Archivo en CARTERA_PATH, /etc/secrets/cartera.json (Render → Secret Files) o datos/cartera.json.
// Se ejecuta en cada arranque pero es idempotente: solo agrega clientes y créditos que falten (nunca
// modifica ni borra lo registrado). Los ajustes del archivo se aplican solo si la base estaba vacía.
// Los PDFs del expediente se buscan junto al archivo (o en CARTERA_DOCS); si no están, se avisa.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { importarCartera } = require('./importar');

function leerOrigen(env = process.env) {
  const texto = (env.CARTERA_JSON || '').trim();
  if (texto) {
    const json = texto.startsWith('{') ? texto : Buffer.from(texto, 'base64').toString('utf8');
    return { datos: JSON.parse(json), carpeta: env.CARTERA_DOCS || null, origen: 'variable CARTERA_JSON' };
  }
  const candidatos = [env.CARTERA_PATH, '/etc/secrets/cartera.json', path.join(__dirname, '..', '..', 'datos', 'cartera.json')].filter(Boolean);
  for (const archivo of candidatos) {
    if (fs.existsSync(archivo)) {
      return { datos: JSON.parse(fs.readFileSync(archivo, 'utf8')), carpeta: env.CARTERA_DOCS || path.dirname(archivo), origen: archivo };
    }
  }
  return null;
}

function cargarCarteraInicial(db, { env = process.env, log = console.log } = {}) {
  const vacia = db.prepare('SELECT COUNT(*) AS n FROM clientes').get().n === 0;
  let o;
  try {
    o = leerOrigen(env);
  } catch (e) {
    log(`⚠️  No se pudo leer la cartera inicial: ${e.message}`);
    return null;
  }
  if (!o) return null;
  // Solo se aplica cuando el archivo cambió desde la última vez: así, si borras o editas un crédito
  // en la app, no vuelve a aparecer en el próximo reinicio.
  const huella = crypto.createHash('sha256').update(JSON.stringify(o.datos)).digest('hex');
  const anterior = db.prepare("SELECT valor FROM configuracion WHERE clave = 'cartera_huella'").get()?.valor;
  if (!vacia && anterior === huella) return null;
  const adminId = db.prepare("SELECT id FROM usuarios WHERE rol = 'admin' ORDER BY id LIMIT 1").get()?.id ?? null;
  if (!vacia) delete o.datos.configuracion;
  const r = importarCartera(db, o.datos, {
    adminId,
    buscarArchivo: (nombre) => {
      if (!o.carpeta) return null;
      const ruta = path.resolve(o.carpeta, path.basename(nombre));
      return fs.existsSync(ruta) ? ruta : null;
    },
    avisar: (m) => log('  ! ' + m),
  });
  db.prepare("INSERT INTO configuracion (clave, valor) VALUES ('cartera_huella', ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor").run(huella);
  log(`Cartera desde ${o.origen}: ${r.clientes} clientes nuevos, ${r.prestamos} créditos nuevos, ${r.corregidos} con fechas corregidas, ${r.pagos} pagos, ${r.documentos} documentos.`);
  return r;
}

module.exports = { cargarCarteraInicial, leerOrigen };
