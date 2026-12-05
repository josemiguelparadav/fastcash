'use strict';
// Carteras de fondeo (inversionistas): cuánto se colocó, cuánto falta cobrar y cuánto toca pagarle cada mes.
const express = require('express');
const svc = require('../../lib/servicio');
const fechas = require('../../lib/fechas');
const crypto = require('node:crypto');
const { flash } = require('../../middleware/auth');
const { claveCorrecta } = require('../../lib/usuarios');
const { manejar, texto, fecha } = require('./util');
const { aCentavos } = require('../../middleware/auth');

const router = express.Router();

router.get('/', (req, res) => {
  const db = req.app.get('db');
  const carteras = svc.resumenCarteras(db);
  const hoy = fechas.hoy();
  for (const c of carteras) {
    c.proyeccion = svc.proyeccion(db, { desde: hoy, meses: 6, carteraId: c.id });
  }
  const sinCartera = db.prepare('SELECT COUNT(*) AS n FROM prestamos WHERE cartera_id IS NULL').get().n;
  res.render('admin/carteras', { titulo: 'Carteras e inversionistas', carteras, sinCartera });
});

function leer(b) {
  const r = Number(String(b.rendimiento_mensual).replace(',', '.'));
  if (!texto(b.nombre, 60)) throw new svc.ErrorNegocio('El nombre de la cartera es obligatorio');
  if (!(r >= 0 && r <= 100)) throw new svc.ErrorNegocio('Rendimiento mensual inválido');
  return [texto(b.nombre, 60), texto(b.inversionista, 80), r, texto(b.notas, 500), b.activa === '0' ? 0 : 1];
}

router.post('/', (req, res) => {
  manejar(req, res, '/admin/carteras', () => {
    req.app.get('db').prepare('INSERT INTO carteras (nombre, inversionista, rendimiento_mensual, notas, activa) VALUES (?, ?, ?, ?, ?)').run(...leer(req.body));
    flash(req, 'ok', 'Cartera creada.');
    res.redirect('/admin/carteras');
  });
});

// Cierre mensual del inversionista: cuánto le tocaba, cuánto se le pagó y cuánto falta, mes a mes.
router.get('/:id/cierre', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  if (!db.prepare('SELECT 1 FROM carteras WHERE id = ?').get(id)) return res.redirect('/admin/carteras');
  for (const { id: pid } of db.prepare("SELECT id FROM prestamos WHERE cartera_id = ? AND estado != 'pagado'").all(id)) svc.actualizarPrestamo(db, pid);
  const cierre = svc.cierreCartera(db, id);
  res.render('admin/cartera_cierre', { titulo: `Cierre mensual · ${cierre.cartera.nombre}`, ...cierre, hoy: fechas.hoy(), imprimir: req.query.imprimir === '1' });
});

router.post('/:id/cierre/pagos', (req, res) => {
  const id = Number(req.params.id);
  const volver = `/admin/carteras/${id}/cierre`;
  manejar(req, res, volver, () => {
    const monto = aCentavos(req.body.monto);
    if (Number.isNaN(monto)) throw new svc.ErrorNegocio('Ingresa un monto válido');
    svc.registrarPagoInversionista(req.app.get('db'), id, { mes: String(req.body.mes || ''), montoCents: monto, fecha: fecha(req.body.fecha) || fechas.hoy(), metodo: texto(req.body.metodo, 30), nota: texto(req.body.nota, 200), registradoPor: req.session.usuario.id });
    flash(req, 'ok', `Pago al inversionista registrado (${res.locals.dinero(monto)}).`);
    res.redirect(`${volver}#m-${req.body.mes}`);
  });
});

router.post('/:id/cierre/al-dia', (req, res) => {
  const id = Number(req.params.id);
  const volver = `/admin/carteras/${id}/cierre`;
  manejar(req, res, volver, () => {
    const n = svc.ponerAlDiaInversionista(req.app.get('db'), id, { registradoPor: req.session.usuario.id });
    flash(req, 'ok', n ? `Se marcaron ${n} mes(es) anteriores como pagados al inversionista.` : 'No había meses anteriores con saldo pendiente.');
    res.redirect(volver);
  });
});

router.post('/:id/cierre/pagos/:pago/eliminar', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  db.prepare('DELETE FROM pagos_inversionista WHERE id = ? AND cartera_id = ?').run(Number(req.params.pago), id);
  flash(req, 'ok', 'Pago al inversionista eliminado.');
  res.redirect(`/admin/carteras/${id}/cierre`);
});

// Eliminar cartera: pide escribir un código de verificación y la contraseña del usuario.
function nuevoCodigo(req) {
  const codigo = Array.from(crypto.randomBytes(5), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
  req.session.codigoEliminar = codigo;
  return codigo;
}

router.get('/:id/eliminar', (req, res) => {
  const db = req.app.get('db');
  const c = db.prepare('SELECT * FROM carteras WHERE id = ?').get(Number(req.params.id));
  if (!c) return res.redirect('/admin/carteras');
  const n = db.prepare('SELECT COUNT(*) AS n FROM prestamos WHERE cartera_id = ?').get(c.id).n;
  res.render('admin/cartera_eliminar', { titulo: `Eliminar ${c.nombre}`, c, n, codigo: nuevoCodigo(req), error: null });
});

router.post('/:id/eliminar', (req, res) => {
  const db = req.app.get('db');
  const c = db.prepare('SELECT * FROM carteras WHERE id = ?').get(Number(req.params.id));
  if (!c) return res.redirect('/admin/carteras');
  const n = db.prepare('SELECT COUNT(*) AS n FROM prestamos WHERE cartera_id = ?').get(c.id).n;
  const esperado = req.session.codigoEliminar;
  delete req.session.codigoEliminar;
  let error = null;
  if (!esperado || String(req.body.codigo || '').trim().toUpperCase() !== esperado) error = 'El código de verificación no coincide.';
  else if (!claveCorrecta(db, req.session.usuario.id, req.body.password)) error = 'La contraseña no es correcta.';
  if (error) return res.status(400).render('admin/cartera_eliminar', { titulo: `Eliminar ${c.nombre}`, c, n, codigo: nuevoCodigo(req), error });
  const eliminarCreditos = req.body.creditos === 'eliminar';
  svc.eliminarCartera(db, c.id, { eliminarCreditos });
  flash(req, 'ok', `Cartera «${c.nombre}» eliminada.${n ? (eliminarCreditos ? ` Se eliminaron sus ${n} créditos.` : ` Sus ${n} créditos quedaron sin cartera.`) : ''}`);
  res.redirect('/admin/carteras');
});

router.post('/:id', (req, res) => {
  manejar(req, res, '/admin/carteras', () => {
    req.app.get('db').prepare('UPDATE carteras SET nombre = ?, inversionista = ?, rendimiento_mensual = ?, notas = ?, activa = ? WHERE id = ?').run(...leer(req.body), Number(req.params.id));
    flash(req, 'ok', 'Cartera actualizada.');
    res.redirect('/admin/carteras');
  });
});

module.exports = router;
