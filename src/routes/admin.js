'use strict';
const express = require('express');
const { requiereRol, flash, aCentavos } = require('../middleware/auth');
const { leerConfig, guardarConfig } = require('../db');
const { generarPlan } = require('../lib/amortizacion');
const svc = require('../lib/servicio');
const fechas = require('../lib/fechas');

const router = express.Router();
router.use(requiereRol('admin'));

const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;

function manejar(req, res, volver, fn) {
  try {
    fn();
  } catch (e) {
    if (e instanceof svc.ErrorNegocio) {
      flash(req, 'error', e.message);
      return res.redirect(volver);
    }
    throw e;
  }
}

// ---------- Panel ----------
router.get('/', (req, res) => {
  const db = req.app.get('db');
  svc.actualizarTodos(db);
  const hoy = fechas.hoy();
  const kpi = {
    pendientes: db.prepare("SELECT COUNT(*) AS n FROM solicitudes WHERE estado = 'pendiente'").get().n,
    activos: db.prepare("SELECT COUNT(*) AS n FROM prestamos WHERE estado IN ('activo','en_mora')").get().n,
    enMora: db.prepare("SELECT COUNT(*) AS n FROM prestamos WHERE estado = 'en_mora'").get().n,
    clientes: db.prepare("SELECT COUNT(*) AS n FROM usuarios WHERE rol = 'cliente'").get().n,
    desembolsado: db.prepare('SELECT COALESCE(SUM(monto_cents),0) AS s FROM prestamos').get().s,
    cobrado: db.prepare('SELECT COALESCE(SUM(monto_cents),0) AS s FROM pagos').get().s,
    carteraCapital: db
      .prepare("SELECT COALESCE(SUM(capital_cents),0) AS s FROM cuotas c JOIN prestamos p ON p.id=c.prestamo_id WHERE c.estado != 'pagada' AND p.estado != 'pagado'")
      .get().s,
    carteraVencida: db
      .prepare("SELECT COALESCE(SUM(monto_cents - pagado_cents + mora_cents - mora_pagada_cents),0) AS s FROM cuotas WHERE estado != 'pagada' AND fecha_vencimiento < ?")
      .get(hoy).s,
    cobradoMes: db.prepare('SELECT COALESCE(SUM(monto_cents),0) AS s FROM pagos WHERE substr(fecha,1,7) = ?').get(hoy.slice(0, 7)).s,
  };
  const ultimasSolicitudes = db
    .prepare(
      `SELECT s.*, u.nombre FROM solicitudes s JOIN usuarios u ON u.id = s.usuario_id
       WHERE s.estado = 'pendiente' ORDER BY s.id DESC LIMIT 8`
    )
    .all();
  const proximos = db
    .prepare(
      `SELECT c.*, p.id AS prestamo_id, u.nombre FROM cuotas c
       JOIN prestamos p ON p.id = c.prestamo_id JOIN usuarios u ON u.id = p.usuario_id
       WHERE c.estado != 'pagada' AND c.fecha_vencimiento BETWEEN ? AND ?
       ORDER BY c.fecha_vencimiento LIMIT 10`
    )
    .all(hoy, fechas.sumarDias(hoy, 7));
  const morosos = db
    .prepare(
      `SELECT p.id, u.nombre, u.telefono, MIN(c.fecha_vencimiento) AS desde,
         SUM(c.monto_cents - c.pagado_cents + c.mora_cents - c.mora_pagada_cents) AS vencido
       FROM prestamos p JOIN usuarios u ON u.id = p.usuario_id JOIN cuotas c ON c.prestamo_id = p.id
       WHERE p.estado = 'en_mora' AND c.estado != 'pagada' AND c.fecha_vencimiento < ?
       GROUP BY p.id ORDER BY desde LIMIT 10`
    )
    .all(hoy);
  res.render('admin/panel', { titulo: 'Panel de administración', kpi, ultimasSolicitudes, proximos, morosos, hoy });
});

// ---------- Solicitudes ----------
router.get('/solicitudes', (req, res) => {
  const db = req.app.get('db');
  const estado = ['pendiente', 'aprobada', 'rechazada'].includes(req.query.estado) ? req.query.estado : 'pendiente';
  const solicitudes = db
    .prepare(
      `SELECT s.*, u.nombre, u.documento FROM solicitudes s JOIN usuarios u ON u.id = s.usuario_id
       WHERE s.estado = ? ORDER BY s.id DESC LIMIT 200`
    )
    .all(estado);
  res.render('admin/solicitudes', { titulo: 'Solicitudes', solicitudes, estado });
});

router.get('/solicitudes/:id', (req, res) => {
  const db = req.app.get('db');
  const s = db
    .prepare(
      `SELECT s.*, u.nombre, u.email, u.documento, u.telefono, r.nombre AS revisor
       FROM solicitudes s JOIN usuarios u ON u.id = s.usuario_id LEFT JOIN usuarios r ON r.id = s.revisado_por
       WHERE s.id = ?`
    )
    .get(req.params.id);
  if (!s) return res.status(404).render('error', { titulo: 'No encontrada', mensaje: 'La solicitud no existe.' });
  const detalle = JSON.parse(s.detalle_score || '{}');
  const historial = svc.historialCliente(db, s.usuario_id);
  const prestamo = db.prepare('SELECT id FROM prestamos WHERE solicitud_id = ?').get(s.id);
  const simulacion = generarPlan({
    montoCents: s.monto_cents,
    tasaAnual: s.tasa_sugerida,
    numeroCuotas: s.plazo,
    frecuencia: s.frecuencia,
    fechaInicio: fechas.hoy(),
  });
  res.render('admin/solicitud', { titulo: `Solicitud #${s.id}`, s, detalle, historial, prestamo, simulacion, hoy: fechas.hoy() });
});

router.post('/solicitudes/:id/aprobar', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  const volver = `/admin/solicitudes/${id}`;
  manejar(req, res, volver, () => {
    const tasa = Number(String(req.body.tasa_anual).replace(',', '.'));
    const monto = req.body.monto ? aCentavos(req.body.monto) : undefined;
    const fecha = FECHA_RE.test(req.body.fecha_desembolso || '') ? req.body.fecha_desembolso : undefined;
    if (Number.isNaN(tasa)) throw new svc.ErrorNegocio('Ingresa una tasa válida');
    if (monto !== undefined && Number.isNaN(monto)) throw new svc.ErrorNegocio('Monto inválido');
    const prestamoId = svc.aprobarSolicitud(db, id, req.session.usuario.id, { tasaAnual: tasa, montoCents: monto, fechaDesembolso: fecha });
    flash(req, 'ok', `Solicitud aprobada. Se creó el préstamo #${prestamoId}.`);
    res.redirect(`/admin/prestamos/${prestamoId}`);
  });
});

router.post('/solicitudes/:id/rechazar', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  manejar(req, res, `/admin/solicitudes/${id}`, () => {
    svc.rechazarSolicitud(db, id, req.session.usuario.id, String(req.body.motivo || '').slice(0, 500));
    flash(req, 'ok', 'Solicitud rechazada.');
    res.redirect('/admin/solicitudes');
  });
});

// ---------- Préstamos ----------
router.get('/prestamos', (req, res) => {
  const db = req.app.get('db');
  svc.actualizarTodos(db);
  const filtro = ['activo', 'en_mora', 'pagado'].includes(req.query.estado) ? req.query.estado : null;
  const prestamos = db
    .prepare(
      `SELECT p.*, u.nombre, u.documento,
        (SELECT COALESCE(SUM(monto_cents - pagado_cents + mora_cents - mora_pagada_cents),0) FROM cuotas c WHERE c.prestamo_id = p.id) AS saldo_cents,
        (SELECT MIN(fecha_vencimiento) FROM cuotas c WHERE c.prestamo_id = p.id AND c.estado != 'pagada') AS proximo_vencimiento
       FROM prestamos p JOIN usuarios u ON u.id = p.usuario_id
       ${filtro ? 'WHERE p.estado = ?' : ''} ORDER BY p.id DESC LIMIT 300`
    )
    .all(...(filtro ? [filtro] : []));
  res.render('admin/prestamos', { titulo: 'Préstamos', prestamos, filtro });
});

router.get('/prestamos/:id', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  if (!db.prepare('SELECT 1 FROM prestamos WHERE id = ?').get(id)) {
    return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'El préstamo no existe.' });
  }
  svc.actualizarPrestamo(db, id);
  const p = db
    .prepare('SELECT p.*, u.nombre, u.email, u.telefono, u.documento FROM prestamos p JOIN usuarios u ON u.id = p.usuario_id WHERE p.id = ?')
    .get(id);
  const cuotas = db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? ORDER BY numero').all(id);
  const pagos = db
    .prepare('SELECT g.*, u.nombre AS registrador FROM pagos g LEFT JOIN usuarios u ON u.id = g.registrado_por WHERE g.prestamo_id = ? ORDER BY g.fecha DESC, g.id DESC')
    .all(id);
  res.render('admin/prestamo', { titulo: `Préstamo #${id}`, p, cuotas, pagos, saldo: svc.saldoPrestamo(db, id), hoy: fechas.hoy() });
});

router.post('/prestamos/:id/pagos', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  const volver = `/admin/prestamos/${id}`;
  manejar(req, res, volver, () => {
    const monto = aCentavos(req.body.monto);
    if (Number.isNaN(monto)) throw new svc.ErrorNegocio('Ingresa un monto válido');
    const fecha = FECHA_RE.test(req.body.fecha || '') ? req.body.fecha : fechas.hoy();
    if (fecha > fechas.hoy()) throw new svc.ErrorNegocio('La fecha del pago no puede ser futura');
    const metodo = ['efectivo', 'transferencia', 'qr', 'tarjeta'].includes(req.body.metodo) ? req.body.metodo : 'efectivo';
    svc.registrarPago(db, id, {
      montoCents: monto,
      metodo,
      referencia: String(req.body.referencia || '').slice(0, 100),
      fecha,
      registradoPor: req.session.usuario.id,
    });
    flash(req, 'ok', 'Pago registrado correctamente.');
    res.redirect(volver);
  });
});

// ---------- Clientes ----------
router.get('/clientes', (req, res) => {
  const db = req.app.get('db');
  const q = String(req.query.q || '').trim();
  const like = `%${q}%`;
  const clientes = db
    .prepare(
      `SELECT u.*,
        (SELECT COUNT(*) FROM prestamos p WHERE p.usuario_id = u.id) AS prestamos,
        (SELECT COUNT(*) FROM prestamos p WHERE p.usuario_id = u.id AND p.estado = 'en_mora') AS en_mora
       FROM usuarios u WHERE u.rol = 'cliente'
       ${q ? 'AND (u.nombre LIKE ? OR u.email LIKE ? OR u.documento LIKE ? OR u.telefono LIKE ?)' : ''}
       ORDER BY u.id DESC LIMIT 300`
    )
    .all(...(q ? [like, like, like, like] : []));
  res.render('admin/clientes', { titulo: 'Clientes', clientes, q });
});

router.get('/clientes/:id', (req, res) => {
  const db = req.app.get('db');
  const c = db.prepare("SELECT * FROM usuarios WHERE id = ? AND rol = 'cliente'").get(req.params.id);
  if (!c) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'El cliente no existe.' });
  const solicitudes = db.prepare('SELECT * FROM solicitudes WHERE usuario_id = ? ORDER BY id DESC').all(c.id);
  const prestamos = db
    .prepare(
      `SELECT p.*, (SELECT COALESCE(SUM(monto_cents - pagado_cents + mora_cents - mora_pagada_cents),0) FROM cuotas k WHERE k.prestamo_id = p.id) AS saldo_cents
       FROM prestamos p WHERE usuario_id = ? ORDER BY id DESC`
    )
    .all(c.id);
  res.render('admin/cliente', { titulo: c.nombre, c, solicitudes, prestamos, historial: svc.historialCliente(db, c.id) });
});

// ---------- Configuración ----------
router.get('/configuracion', (req, res) => res.render('admin/configuracion', { titulo: 'Configuración', errores: [] }));

router.post('/configuracion', (req, res) => {
  const db = req.app.get('db');
  const b = req.body;
  const errores = [];
  const numeros = ['tasa_base_anual', 'recargo_riesgo_medio', 'tasa_mora_diaria', 'monto_minimo', 'monto_maximo', 'plazo_maximo_meses'];
  const valores = { nombre_empresa: String(b.nombre_empresa || '').trim().slice(0, 60), moneda: String(b.moneda || '').trim().slice(0, 5) };
  for (const k of numeros) {
    const v = Number(String(b[k]).replace(',', '.'));
    if (!(v >= 0) || !Number.isFinite(v)) errores.push(`Valor inválido en "${k}".`);
    valores[k] = v;
  }
  if (!valores.nombre_empresa) errores.push('El nombre de la empresa es obligatorio.');
  if (!valores.moneda) errores.push('La moneda es obligatoria.');
  if (valores.monto_minimo >= valores.monto_maximo) errores.push('El monto mínimo debe ser menor que el máximo.');
  if (!Number.isInteger(valores.plazo_maximo_meses) || valores.plazo_maximo_meses < 1) errores.push('El plazo máximo debe ser un entero mayor a 0.');
  if (errores.length) return res.status(400).render('admin/configuracion', { titulo: 'Configuración', errores, config: { ...leerConfig(db), ...valores } });
  guardarConfig(db, valores);
  flash(req, 'ok', 'Configuración guardada.');
  res.redirect('/admin/configuracion');
});

module.exports = router;
