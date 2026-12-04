'use strict';
const express = require('express');
const { requiereRol, flash, aCentavos, entero } = require('../middleware/auth');
const { leerConfig } = require('../db');
const { cuotasParaMeses, PERIODOS_POR_ANIO } = require('../lib/amortizacion');
const { TIPOS_EMPLEO } = require('../lib/scoring');
const svc = require('../lib/servicio');

const router = express.Router();
router.use(requiereRol('cliente'));
router.use((req, res, next) => {
  if (!req.session.usuario.clienteId) {
    return res.status(403).render('error', { titulo: 'Cuenta sin ficha', mensaje: 'Tu cuenta aún no está vinculada a una ficha de cliente. Comunícate con la oficina.' });
  }
  next();
});

router.get('/', (req, res) => {
  const db = req.app.get('db');
  const uid = req.session.usuario.clienteId;
  const ids = db.prepare("SELECT id FROM prestamos WHERE cliente_id = ? AND estado != 'pagado'").all(uid);
  for (const { id } of ids) svc.actualizarPrestamo(db, id);

  const solicitudes = db.prepare('SELECT * FROM solicitudes WHERE cliente_id = ? ORDER BY id DESC').all(uid);
  const prestamos = db
    .prepare(
      `SELECT p.*,
        (SELECT MIN(fecha_vencimiento) FROM cuotas c WHERE c.prestamo_id = p.id AND c.estado != 'pagada') AS proximo_vencimiento,
        (SELECT COALESCE(SUM(monto_cents - pagado_cents + mora_cents - mora_pagada_cents), 0) FROM cuotas c WHERE c.prestamo_id = p.id) AS saldo_cents
       FROM prestamos p WHERE p.cliente_id = ? ORDER BY p.id DESC`
    )
    .all(uid);
  res.render('cliente/panel', { titulo: 'Mi cuenta', solicitudes, prestamos });
});

router.get('/solicitar', (req, res) => {
  res.render('cliente/solicitar', { titulo: 'Solicitar préstamo', errores: [], datos: { frecuencia: 'mensual', plazo_meses: 6 } });
});

router.post('/solicitar', (req, res) => {
  const db = req.app.get('db');
  const config = leerConfig(db);
  const b = req.body;
  const errores = [];

  const monto = aCentavos(b.monto);
  const ingreso = aCentavos(b.ingreso_mensual);
  const gastos = b.gastos_mensuales ? aCentavos(b.gastos_mensuales) : 0;
  const deudas = b.deudas_mensuales ? aCentavos(b.deudas_mensuales) : 0;
  const plazoMeses = entero(b.plazo_meses);
  const antiguedad = entero(b.antiguedad_meses || 0);

  if (!(monto >= config.monto_minimo * 100 && monto <= config.monto_maximo * 100)) {
    errores.push(`El monto debe estar entre ${config.monto_minimo} y ${config.monto_maximo} ${config.moneda}.`);
  }
  if (!PERIODOS_POR_ANIO[b.frecuencia]) errores.push('Selecciona una frecuencia de pago válida.');
  if (!(plazoMeses >= 1 && plazoMeses <= config.plazo_maximo_meses)) {
    errores.push(`El plazo debe estar entre 1 y ${config.plazo_maximo_meses} meses.`);
  }
  if (!(ingreso > 0)) errores.push('Ingresa tu ingreso mensual.');
  if (Number.isNaN(gastos) || Number.isNaN(deudas)) errores.push('Revisa los montos de gastos y deudas.');
  if (!TIPOS_EMPLEO[b.tipo_empleo]) errores.push('Selecciona tu tipo de empleo.');
  if (!(antiguedad >= 0 && antiguedad <= 600)) errores.push('La antigüedad laboral no es válida.');
  if (!b.acepto) errores.push('Debes autorizar la evaluación de tu información.');

  if (errores.length) return res.status(400).render('cliente/solicitar', { titulo: 'Solicitar préstamo', errores, datos: b });

  const { id } = svc.crearSolicitud(db, req.session.usuario.clienteId, {
    monto_cents: monto,
    plazo: cuotasParaMeses(plazoMeses, b.frecuencia),
    frecuencia: b.frecuencia,
    proposito: String(b.proposito || '').slice(0, 200),
    ingreso_mensual_cents: ingreso,
    gastos_mensuales_cents: gastos,
    deudas_mensuales_cents: deudas,
    tipo_empleo: b.tipo_empleo,
    antiguedad_meses: antiguedad,
  });
  flash(req, 'ok', 'Recibimos tu solicitud. Te avisaremos cuando sea revisada.');
  res.redirect(`/mi-cuenta/solicitudes/${id}`);
});

router.get('/solicitudes/:id', (req, res) => {
  const db = req.app.get('db');
  const s = db.prepare('SELECT * FROM solicitudes WHERE id = ? AND cliente_id = ?').get(req.params.id, req.session.usuario.clienteId);
  if (!s) return res.status(404).render('error', { titulo: 'No encontrada', mensaje: 'La solicitud no existe.' });
  const prestamo = db.prepare('SELECT id FROM prestamos WHERE solicitud_id = ?').get(s.id);
  res.render('cliente/solicitud', { titulo: `Solicitud #${s.id}`, s, prestamo });
});

router.get('/prestamos/:id', (req, res) => {
  const db = req.app.get('db');
  const p = db.prepare('SELECT * FROM prestamos WHERE id = ? AND cliente_id = ?').get(req.params.id, req.session.usuario.clienteId);
  if (!p) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'El préstamo no existe.' });
  svc.actualizarPrestamo(db, p.id);
  p.estado = db.prepare('SELECT estado FROM prestamos WHERE id = ?').get(p.id).estado;
  const cuotas = db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? ORDER BY numero').all(p.id);
  const pagos = db.prepare('SELECT * FROM pagos WHERE prestamo_id = ? ORDER BY fecha DESC, id DESC').all(p.id);
  res.render('cliente/prestamo', { titulo: `Préstamo #${p.id}`, p, cuotas, pagos, saldo: svc.saldoPrestamo(db, p.id) });
});

module.exports = router;
