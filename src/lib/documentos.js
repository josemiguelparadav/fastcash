'use strict';
// Almacenamiento del expediente digital del cliente (archivos en disco, metadatos en la base).
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const multer = require('multer');

const TIPOS_DOCUMENTO = {
  ci_anverso: 'CI (anverso)',
  ci_reverso: 'CI (reverso)',
  boleta_pago: 'Boleta de pago / sueldo',
  factura_luz: 'Factura de luz (domicilio)',
  infocenter: 'Autorización Infocenter',
  recibo_plan: 'Recibo y plan de pagos firmado',
  expediente: 'Expediente escaneado completo',
  comprobante_pago: 'Comprobante de pago',
  otro: 'Otro',
};
// Requisitos del expediente (un expediente completo cubre todos).
const REQUISITOS = ['ci_anverso', 'boleta_pago', 'factura_luz', 'infocenter', 'recibo_plan'];

const EXTENSIONES = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'image/heif': '.heif' };

function carpetaDocumentos() {
  return process.env.DOCS_PATH || path.join(__dirname, '..', '..', 'data', 'documentos');
}

function crearSubida() {
  const storage = multer.diskStorage({
    destination(req, file, cb) {
      const dir = path.join(carpetaDocumentos(), String(Number(req.params.id) || 0));
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename(req, file, cb) {
      cb(null, crypto.randomBytes(16).toString('hex') + (EXTENSIONES[file.mimetype] || '.bin'));
    },
  });
  return multer({
    storage,
    limits: { fileSize: 20 * 1024 * 1024, files: 10 },
    fileFilter(req, file, cb) {
      cb(null, Boolean(EXTENSIONES[file.mimetype]));
    },
  });
}

/** Registra un archivo ya guardado en disco. `archivo` es relativo a la carpeta de documentos. */
function registrar(db, { clienteId, prestamoId, tipo, nombreOriginal, archivo, mime, tamano, nota, subidoPor }) {
  const r = db
    .prepare('INSERT INTO documentos (cliente_id, prestamo_id, tipo, nombre_original, archivo, mime, tamano, nota, subido_por) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(clienteId, prestamoId || null, TIPOS_DOCUMENTO[tipo] ? tipo : 'otro', String(nombreOriginal).slice(0, 200), archivo, mime || null, tamano || null, nota || null, subidoPor || null);
  return Number(r.lastInsertRowid);
}

/** Copia un archivo local al almacén (usado por el importador). */
function importarArchivo(db, origen, datos) {
  const ext = path.extname(origen).toLowerCase() || '.bin';
  const dir = path.join(carpetaDocumentos(), String(datos.clienteId));
  fs.mkdirSync(dir, { recursive: true });
  const nombre = crypto.randomBytes(16).toString('hex') + ext;
  fs.copyFileSync(origen, path.join(dir, nombre));
  const mime = ext === '.pdf' ? 'application/pdf' : ext === '.png' ? 'image/png' : 'image/jpeg';
  return registrar(db, { ...datos, nombreOriginal: path.basename(origen), archivo: `${datos.clienteId}/${nombre}`, mime, tamano: fs.statSync(origen).size });
}

function rutaAbsoluta(archivo) {
  const base = path.resolve(carpetaDocumentos());
  const abs = path.resolve(base, archivo);
  if (!abs.startsWith(base + path.sep)) throw new Error('Ruta de documento inválida');
  return abs;
}

function estadoExpediente(docs) {
  const tipos = new Set(docs.map((d) => d.tipo));
  const completo = tipos.has('expediente');
  return REQUISITOS.map((t) => ({ tipo: t, nombre: TIPOS_DOCUMENTO[t], ok: completo || tipos.has(t) }));
}

module.exports = { TIPOS_DOCUMENTO, REQUISITOS, crearSubida, registrar, importarArchivo, rutaAbsoluta, estadoExpediente, carpetaDocumentos };
