'use strict';
const express = require('express');
const svc = require('../../lib/servicio');
const fechas = require('../../lib/fechas');
const { leerConfig } = require('../../db');
const { generarPlan, primeraCuotaPorDefecto } = require('../../lib/amortizacion');
const { flash, aCentavos } = require('../../middleware/auth');
const { manejar, fecha, texto } = require('./util');

const router = express.Router();

router.get('/', (req, res) => {
  const estado = ['pendiente', 'aprobada', 'rechazada'].includes(req.query.estado) ? req.query.estado : 'pendiente';
  const solicitudes = req.app.get('db')
    .prepare('SELECT s.*, cl.nombre, cl.ci FROM solicitudes s JOIN clientes cl ON cl.id = s.cliente_id WHERE s.estado = ? ORDER BY s.id DESC LIMIT 300')
    .all(estado);
  res.render('admin/solicitudes', { titulo: 'Solicitudes', solicitudes, estado });
});

router.get('/:id', (req, res) => {
  const db = req.app.get('db');
  const s = db
    .prepare(
      `SELECT s.*, cl.nombre, cl.email, cl.ci, cl.telefono, cl.institucion, r.nombre AS revisor
       FROM solicitudes s JOIN clientes cl ON cl.id = s.cliente_id LEFT JOIN usuarios r ON r.id = s.revisado_por WHERE s.id = ?`
    )
    .get(Number(req.params.id));
  if (!s) return res.status(404).render('error', { titulo: 'No encontrada', mensaje: 'La solicitud no existe.' });
  const config = leerConfig(db);
  const detalle = JSON.parse(s.detalle_score || '{}');
  const sistema = detalle.sistema || config.sistema;
  const hoy = fechas.hoy();
  const primera = primeraCuotaPorDefecto(hoy, s.frecuencia, config.dia_pago);
  const simulacion = generarPlan({ sistema, montoCents: s.monto_cents, tasa: s.tasa_sugerida, numeroCuotas: s.plazo, frecuencia: s.frecuencia, fechaPrimeraCuota: primera });
  res.render('admin/solicitud', {
    titulo: `Solicitud #${s.id}`, s, detalle, sistema, simulacion, hoy, primera,
    historial: svc.historialCliente(db, s.cliente_id),
    prestamo: db.prepare('SELECT id FROM prestamos WHERE solicitud_id = ?').get(s.id),
    carteras: db.prepare('SELECT id, nombre FROM carteras WHERE activa = 1 ORDER BY id').all(),
  });
});

router.post('/:id/aprobar', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  manejar(req, res, `/admin/solicitudes/${id}`, () => {
    const tasa = Number(String(req.body.tasa).replace(',', '.'));
    const monto = req.body.monto ? aCentavos(req.body.monto) : undefined;
    if (Number.isNaN(tasa)) throw new svc.ErrorNegocio('Ingresa una tasa válida');
    if (monto !== undefined && Number.isNaN(monto)) throw new svc.ErrorNegocio('Monto inválido');
    const pid = svc.aprobarSolicitud(db, id, req.session.usuario.id, {
      tasa, montoCents: monto, fechaDesembolso: fecha(req.body.fecha_desembolso), fechaPrimeraCuota: fecha(req.body.fecha_primera_cuota),
      carteraId: Number(req.body.cartera_id) || null,
    });
    flash(req, 'ok', `Solicitud aprobada. Se creó el crédito #${pid}.`);
    res.redirect(`/admin/prestamos/${pid}`);
  });
});

router.post('/:id/rechazar', (req, res) => {
  const id = Number(req.params.id);
  manejar(req, res, `/admin/solicitudes/${id}`, () => {
    svc.rechazarSolicitud(req.app.get('db'), id, req.session.usuario.id, texto(req.body.motivo, 500));
    flash(req, 'ok', 'Solicitud rechazada.');
    res.redirect('/admin/solicitudes');
  });
});

module.exports = router;
