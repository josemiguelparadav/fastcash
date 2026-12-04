'use strict';
// Clientes: ficha CRM con contacto (WhatsApp, llamada, correo), expediente digital, créditos y gestiones.
const fs = require('node:fs');
const express = require('express');
const svc = require('../../lib/servicio');
const docs = require('../../lib/documentos');
const fechas = require('../../lib/fechas');
const { flash, aCentavos } = require('../../middleware/auth');
const { manejar, fecha, texto } = require('./util');

const router = express.Router();
const subida = docs.crearSubida();

function leerFormulario(b) {
  const ingreso = b.ingreso_liquido ? aCentavos(b.ingreso_liquido) : null;
  if (Number.isNaN(ingreso)) throw new svc.ErrorNegocio('Ingreso líquido inválido');
  return {
    nombre: texto(b.nombre, 120), ci: texto(b.ci, 20), ci_ext: texto(b.ci_ext, 5), telefono: texto(b.telefono, 30),
    email: texto(b.email, 120)?.toLowerCase() || null, direccion: texto(b.direccion, 250), institucion: texto(b.institucion, 80),
    cargo: texto(b.cargo, 120), ingreso_liquido_cents: ingreso, fecha_ingreso_laboral: fecha(b.fecha_ingreso_laboral),
    fecha_nacimiento: fecha(b.fecha_nacimiento), estado_civil: texto(b.estado_civil, 30), ocupacion: texto(b.ocupacion, 80), notas: texto(b.notas, 2000),
  };
}

router.get('/', (req, res) => {
  const db = req.app.get('db');
  svc.actualizarTodos(db);
  const q = String(req.query.q || '').trim();
  const like = `%${q}%`;
  const clientes = db
    .prepare(
      `SELECT cl.*,
        (SELECT COUNT(*) FROM prestamos p WHERE p.cliente_id = cl.id AND p.estado != 'pagado') AS activos,
        (SELECT COUNT(*) FROM prestamos p WHERE p.cliente_id = cl.id AND p.estado = 'en_mora') AS en_mora,
        (SELECT COALESCE(SUM(c.monto_cents - c.pagado_cents + c.mora_cents - c.mora_pagada_cents),0) FROM cuotas c JOIN prestamos p ON p.id = c.prestamo_id WHERE p.cliente_id = cl.id) AS saldo_cents,
        (SELECT MIN(c.fecha_vencimiento) FROM cuotas c JOIN prestamos p ON p.id = c.prestamo_id WHERE p.cliente_id = cl.id AND c.estado != 'pagada') AS proximo,
        (SELECT COUNT(*) FROM documentos d WHERE d.cliente_id = cl.id) AS documentos
       FROM clientes cl
       ${q ? 'WHERE cl.nombre LIKE ? OR cl.ci LIKE ? OR cl.telefono LIKE ? OR cl.email LIKE ? OR cl.institucion LIKE ?' : ''}
       ORDER BY cl.nombre LIMIT 500`
    )
    .all(...(q ? [like, like, like, like, like] : []));
  res.render('admin/clientes', { titulo: 'Clientes', clientes, q });
});

router.get('/nuevo', (req, res) => res.render('admin/cliente_form', { titulo: 'Nuevo cliente', c: {}, errores: [] }));

router.post('/', (req, res) => {
  const db = req.app.get('db');
  try {
    const id = svc.crearCliente(db, leerFormulario(req.body));
    flash(req, 'ok', 'Cliente registrado. Ahora puedes subir su expediente o registrarle un crédito.');
    res.redirect(`/admin/clientes/${id}`);
  } catch (e) {
    if (!(e instanceof svc.ErrorNegocio)) throw e;
    res.status(400).render('admin/cliente_form', { titulo: 'Nuevo cliente', c: req.body, errores: [e.message] });
  }
});

router.get('/:id', (req, res) => {
  const db = req.app.get('db');
  const c = db.prepare('SELECT * FROM clientes WHERE id = ?').get(Number(req.params.id));
  if (!c) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'El cliente no existe.' });
  const ids = db.prepare("SELECT id FROM prestamos WHERE cliente_id = ? AND estado != 'pagado'").all(c.id);
  for (const { id } of ids) svc.actualizarPrestamo(db, id);
  const prestamos = db
    .prepare(
      `SELECT p.*, ca.nombre AS cartera,
        (SELECT COALESCE(SUM(monto_cents - pagado_cents + mora_cents - mora_pagada_cents),0) FROM cuotas k WHERE k.prestamo_id = p.id) AS saldo_cents,
        (SELECT COUNT(*) FROM cuotas k WHERE k.prestamo_id = p.id AND k.estado = 'pagada') AS pagadas
       FROM prestamos p LEFT JOIN carteras ca ON ca.id = p.cartera_id WHERE p.cliente_id = ? ORDER BY p.id DESC`
    )
    .all(c.id);
  const pendientes = svc.cuotasPendientes(db, {}).filter((x) => x.cliente_id === c.id);
  const documentos = db.prepare('SELECT d.*, u.nombre AS subidor FROM documentos d LEFT JOIN usuarios u ON u.id = d.subido_por WHERE d.cliente_id = ? ORDER BY d.id DESC').all(c.id);
  const gestiones = db.prepare('SELECT g.*, u.nombre AS usuario FROM gestiones g LEFT JOIN usuarios u ON u.id = g.usuario_id WHERE g.cliente_id = ? ORDER BY g.id DESC LIMIT 100').all(c.id);
  const solicitudes = db.prepare('SELECT * FROM solicitudes WHERE cliente_id = ? ORDER BY id DESC').all(c.id);
  res.render('admin/cliente', {
    titulo: c.nombre, c, prestamos, pendientes, documentos, gestiones, solicitudes, hoy: fechas.hoy(),
    historial: svc.historialCliente(db, c.id), expediente: docs.estadoExpediente(documentos),
    TIPOS_DOCUMENTO: docs.TIPOS_DOCUMENTO, TIPOS_GESTION: svc.TIPOS_GESTION, volver: `/admin/clientes/${c.id}`,
  });
});

router.get('/:id/editar', (req, res) => {
  const c = req.app.get('db').prepare('SELECT * FROM clientes WHERE id = ?').get(Number(req.params.id));
  if (!c) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'El cliente no existe.' });
  res.render('admin/cliente_form', { titulo: `Editar ${c.nombre}`, c: { ...c, ingreso_liquido: c.ingreso_liquido_cents ? (c.ingreso_liquido_cents / 100).toFixed(2) : '' }, errores: [] });
});

router.post('/:id', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  try {
    if (!db.prepare('SELECT 1 FROM clientes WHERE id = ?').get(id)) throw new svc.ErrorNegocio('El cliente no existe');
    svc.actualizarCliente(db, id, leerFormulario(req.body));
    flash(req, 'ok', 'Datos del cliente actualizados.');
    res.redirect(`/admin/clientes/${id}`);
  } catch (e) {
    if (!(e instanceof svc.ErrorNegocio)) throw e;
    res.status(400).render('admin/cliente_form', { titulo: 'Editar cliente', c: { ...req.body, id }, errores: [e.message] });
  }
});

// ---------------------------------------------------------------- Expediente digital
router.post('/:id/documentos', (req, res, next) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  if (!db.prepare('SELECT 1 FROM clientes WHERE id = ?').get(id)) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'El cliente no existe.' });
  subida.array('archivos', 10)(req, res, (err) => {
    if (err) {
      flash(req, 'error', err.code === 'LIMIT_FILE_SIZE' ? 'Cada archivo puede pesar hasta 20 MB.' : 'No se pudo subir el archivo.');
      return res.redirect(`/admin/clientes/${id}#documentos`);
    }
    try {
      const archivos = req.files || [];
      if (!archivos.length) {
        flash(req, 'error', 'Selecciona al menos un archivo PDF o imagen (JPG, PNG, WEBP, HEIC).');
        return res.redirect(`/admin/clientes/${id}#documentos`);
      }
      for (const f of archivos) {
        docs.registrar(db, {
          clienteId: id, prestamoId: Number(req.body.prestamo_id) || null, tipo: req.body.tipo, nombreOriginal: f.originalname,
          archivo: `${id}/${f.filename}`, mime: f.mimetype, tamano: f.size, nota: texto(req.body.nota, 300), subidoPor: req.session.usuario.id,
        });
      }
      flash(req, 'ok', archivos.length === 1 ? 'Documento guardado en el expediente.' : `${archivos.length} documentos guardados en el expediente.`);
      res.redirect(`/admin/clientes/${id}#documentos`);
    } catch (e) {
      next(e);
    }
  });
});

router.get('/:id/documentos/:docId', (req, res) => {
  const db = req.app.get('db');
  const d = db.prepare('SELECT * FROM documentos WHERE id = ? AND cliente_id = ?').get(Number(req.params.docId), Number(req.params.id));
  if (!d) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'El documento no existe.' });
  const abs = docs.rutaAbsoluta(d.archivo);
  if (!fs.existsSync(abs)) return res.status(404).render('error', { titulo: 'Archivo no disponible', mensaje: 'El archivo no se encuentra en el servidor.' });
  res.set('Content-Type', d.mime || 'application/octet-stream');
  res.set('Content-Disposition', `${req.query.descargar ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(d.nombre_original)}`);
  res.set('Cache-Control', 'private, no-store');
  fs.createReadStream(abs).pipe(res);
});

router.post('/:id/documentos/:docId/eliminar', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  manejar(req, res, `/admin/clientes/${id}#documentos`, () => {
    const d = db.prepare('SELECT * FROM documentos WHERE id = ? AND cliente_id = ?').get(Number(req.params.docId), id);
    if (!d) throw new svc.ErrorNegocio('El documento no existe');
    db.prepare('DELETE FROM documentos WHERE id = ?').run(d.id);
    fs.rmSync(docs.rutaAbsoluta(d.archivo), { force: true });
    flash(req, 'ok', 'Documento eliminado.');
    res.redirect(`/admin/clientes/${id}#documentos`);
  });
});

module.exports = router;
