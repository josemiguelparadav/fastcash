'use strict';
// Dónde se guardan la base y los documentos, y si ese lugar sobrevive a reinicios y despliegues.
// En Render solo un disco persistente (montado en /var/data) sobrevive: todo lo demás se borra en cada deploy.
const fs = require('node:fs');
const path = require('node:path');

const DISCO_RENDER = '/var/data';

function enRender(env = process.env) {
  return Boolean(env.RENDER || env.RENDER_SERVICE_ID);
}

/** Usa el disco de Render automáticamente si existe, aunque falten DB_PATH / DOCS_PATH. */
function resolverRutas(env = process.env) {
  const disco = enRender(env) && fs.existsSync(DISCO_RENDER);
  const db = env.DB_PATH || (disco ? path.join(DISCO_RENDER, 'fastcash.db') : path.join(__dirname, '..', '..', 'data', 'fastcash.db'));
  const docs = env.DOCS_PATH || (disco ? path.join(DISCO_RENDER, 'documentos') : null);
  return { db, docs };
}

/** ¿La carpeta está en un disco distinto del sistema (montado aparte)? En Render es la señal de que persiste. */
function esPersistente(archivo) {
  try {
    let dir = path.dirname(path.resolve(archivo));
    while (!fs.existsSync(dir)) dir = path.dirname(dir);
    return fs.statSync(dir).dev !== fs.statSync('/').dev;
  } catch {
    return false;
  }
}

/** Devuelve un aviso si los datos se van a perder en el próximo deploy (solo en Render). */
function avisoAlmacen(archivo, env = process.env) {
  if (!enRender(env) || archivo === ':memory:' || esPersistente(archivo)) return null;
  return `La base está en ${archivo}, que Render BORRA en cada actualización o reinicio. Agrega un disco en Render (Disks → Add Disk, Mount Path /var/data) para que los datos no se pierdan nunca más.`;
}

module.exports = { resolverRutas, esPersistente, avisoAlmacen, enRender, DISCO_RENDER };
