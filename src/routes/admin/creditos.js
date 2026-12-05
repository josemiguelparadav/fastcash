'use strict';
// Créditos: alta directa, listado, detalle con cronograma, pagos rápidos y recibo imprimible.
const express = require('express');
const svc = require('../../lib/servicio');
const fechas = require('../../lib/fechas');
const docs = require('../../lib/documentos');
const { leerConfig, transaccion } = require('../../db');
const { claveCorrecta } = require('../../lib/usuarios');
const { primeraCuotaPorDefecto, generarPlan } = require('../../lib/amortizacion');
const { flash, aCentavos, entero } = require('../../middleware/auth');
const { manejar, volverSeguro, fecha, texto } = require('./util');

const router = express.Router();
const METODOS = ['efectivo', 'transferencia', 'qr', 'debito_automatico', 'descuento_planilla'];

router.get('/prestamos', (req, res) => {
  const db = req.app.get('db');
  svc.actualizarTodos(db);
  const filtro = ['activo', 'en_mora', 'pagado'].includes(req.query.estado) ? req.query.estado : null;
  const carteras = db.prepare('SELECT id, nombre FROM carteras ORDER BY id').all();
  const carteraId = carteras.some((c) => c.id === Number(req.query.cartera)) ? Number(req.query.cartera) : null;
  const q = String(req.query.q || '').trim();
  const cond = [];
  const args = [];
  if (filtro) { cond.push('p.estado = ?'); args.push(filtro); }
  if (carteraId) { cond.push('p.cartera_id = ?'); args.push(carteraId); }
  if (q) { cond.push('(cl.nombre LIKE ? OR cl.ci LIKE ? OR cl.institucion LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const prestamos = db
    .prepare(
      `SELECT p.*, cl.nombre, cl.ci, cl.institucion, ca.nombre AS cartera,
        (SELECT COALESCE(SUM(monto_cents - pagado_cents + mora_cents - mora_pagada_cents),0) FROM cuotas c WHERE c.prestamo_id = p.id) AS saldo_cents,
        (SELECT COUNT(*) FROM cuotas c WHERE c.prestamo_id = p.id AND c.estado = 'pagada') AS pagadas,
        (SELECT MIN(fecha_vencimiento) FROM cuotas c WHERE c.prestamo_id = p.id AND c.estado != 'pagada') AS proximo_vencimiento
       FROM prestamos p JOIN clientes cl ON cl.id = p.cliente_id LEFT JOIN carteras ca ON ca.id = p.cartera_id
       ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY p.id DESC LIMIT 500`
    )
    .all(...args);
  res.render('admin/prestamos', { titulo: 'Créditos', prestamos, filtro, carteras, carteraId, q });
});

router.get('/creditos/nuevo', (req, res) => {
  const db = req.app.get('db');
  const config = leerConfig(db);
  const hoy = fechas.hoy();
  const clientes = db.prepare('SELECT id, nombre, ci, institucion FROM clientes ORDER BY nombre').all();
  const carteras = db.prepare('SELECT id, nombre, inversionista FROM carteras WHERE activa = 1 ORDER BY id').all();
  const datos = {
    cliente_id: req.query.cliente || '', cartera_id: req.query.cartera || (carteras.length === 1 ? carteras[0].id : ''), sistema: config.sistema,
    tasa: config.sistema === 'plano' ? config.tasa_mensual : config.tasa_base_anual, plazo: 5, frecuencia: 'mensual',
    fecha_desembolso: hoy, fecha_primera_cuota: primeraCuotaPorDefecto(hoy, 'mensual', config.dia_pago), descripcion: 'Artículos femeninos',
  };
  res.render('admin/credito_nuevo', { titulo: 'Nuevo crédito', clientes, carteras, datos, errores: [] });
});

function leerCredito(b) {
  const montoCents = aCentavos(b.monto);
  if (Number.isNaN(montoCents)) throw new svc.ErrorNegocio('Ingresa un monto válido');
  return {
    carteraId: Number(b.cartera_id) || null, sistema: ['frances', 'interes'].includes(b.sistema) ? b.sistema : 'plano',
    montoCents, tasa: Number(String(b.tasa).replace(',', '.')), plazo: entero(b.plazo), frecuencia: ['semanal', 'quincenal', 'mensual'].includes(b.frecuencia) ? b.frecuencia : 'mensual',
    fechaDesembolso: fecha(b.fecha_desembolso), fechaPrimeraCuota: fecha(b.fecha_primera_cuota), descripcion: texto(b.descripcion), numeroRecibo: texto(b.numero_recibo, 30),
  };
}

function listas(db) {
  return {
    clientes: db.prepare('SELECT id, nombre, ci, institucion FROM clientes ORDER BY nombre').all(),
    carteras: db.prepare('SELECT id, nombre, inversionista FROM carteras WHERE activa = 1 ORDER BY id').all(),
  };
}

router.post('/creditos', (req, res) => {
  const db = req.app.get('db');
  const b = req.body;
  try {
    const d = leerCredito(b);
    const id = transaccion(db, () => {
      let clienteId = Number(b.cliente_id);
      // Cliente nuevo directamente desde el crédito (por ejemplo, al cargar una cartera).
      if (b.cliente_id === 'nuevo') {
        clienteId = svc.crearCliente(db, { nombre: texto(b.nuevo_nombre, 120), ci: texto(b.nuevo_ci, 20), telefono: texto(b.nuevo_telefono, 30), institucion: texto(b.nuevo_institucion, 120) });
      }
      return svc.crearPrestamo(db, { ...d, clienteId });
    });
    flash(req, 'ok', `Crédito #${id} registrado con su plan de pagos.`);
    res.redirect(`/admin/prestamos/${id}`);
  } catch (e) {
    if (!(e instanceof svc.ErrorNegocio)) throw e;
    res.status(400).render('admin/credito_nuevo', { titulo: 'Nuevo crédito', ...listas(db), datos: b, errores: [e.message] });
  }
});

function datosDe(p) {
  return {
    cartera_id: p.cartera_id || '', sistema: p.sistema, monto: (p.monto_cents / 100).toFixed(2), tasa: p.tasa, plazo: p.plazo, frecuencia: p.frecuencia,
    fecha_desembolso: p.fecha_desembolso, fecha_primera_cuota: p.fecha_primera_cuota, descripcion: p.descripcion || '', numero_recibo: p.numero_recibo || '',
  };
}

function paginaEditar(req, res, p, datos, errores = [], status = 200) {
  const db = req.app.get('db');
  const pagados = db.prepare('SELECT COUNT(*) AS n FROM pagos WHERE prestamo_id = ?').get(p.id).n;
  const { carteras } = listas(db);
  // Si el crédito está en una cartera inactiva, igual debe poder elegirse.
  if (p.cartera_id && !carteras.some((c) => c.id === p.cartera_id)) carteras.push(db.prepare('SELECT id, nombre, inversionista FROM carteras WHERE id = ?').get(p.cartera_id));
  res.status(status).render('admin/credito_nuevo', { titulo: `Editar crédito #${p.id}`, prestamo: p, pagados, clientes: [], carteras, datos, errores });
}

router.get('/prestamos/:id/editar', (req, res) => {
  const p = cargarPrestamo(req.app.get('db'), Number(req.params.id));
  if (!p) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'El crédito no existe.' });
  paginaEditar(req, res, p, datosDe(p));
});

router.post('/prestamos/:id/editar', (req, res) => {
  const db = req.app.get('db');
  const p = cargarPrestamo(db, Number(req.params.id));
  if (!p) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'El crédito no existe.' });
  try {
    svc.editarPrestamo(db, p.id, leerCredito(req.body));
    flash(req, 'ok', 'Crédito actualizado: plan de cuotas recalculado y pagos reaplicados.');
    res.redirect(`/admin/prestamos/${p.id}`);
  } catch (e) {
    if (!(e instanceof svc.ErrorNegocio)) throw e;
    paginaEditar(req, res, p, req.body, [e.message], 400);
  }
});

router.post('/prestamos/:id/eliminar', (req, res) => {
  const db = req.app.get('db');
  const p = cargarPrestamo(db, Number(req.params.id));
  if (!p) return res.redirect('/admin/prestamos');
  if (!claveCorrecta(db, req.session.usuario.id, req.body.password)) {
    flash(req, 'error', 'Contraseña incorrecta: el crédito no se eliminó.');
    return res.redirect(`/admin/prestamos/${p.id}`);
  }
  svc.eliminarPrestamo(db, p.id);
  flash(req, 'ok', `Crédito #${p.id} de ${p.nombre} eliminado.`);
  res.redirect(`/admin/clientes/${p.cliente_id}`);
});

function cargarPrestamo(db, id) {
  return db
    .prepare(
      `SELECT p.*, cl.nombre, cl.ci, cl.ci_ext, cl.telefono, cl.email, cl.institucion, cl.direccion, cl.id AS cliente_id,
              ca.nombre AS cartera, ca.inversionista, ca.rendimiento_mensual
       FROM prestamos p JOIN clientes cl ON cl.id = p.cliente_id LEFT JOIN carteras ca ON ca.id = p.cartera_id WHERE p.id = ?`
    )
    .get(id);
}

router.get('/prestamos/:id', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  if (!db.prepare('SELECT 1 FROM prestamos WHERE id = ?').get(id)) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'El crédito no existe.' });
  svc.actualizarPrestamo(db, id);
  const p = cargarPrestamo(db, id);
  const cuotas = db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? ORDER BY numero').all(id);
  for (const c of cuotas) {
    c.hasta = svc.montoHastaCuota(db, c.id).montoCents;
    c.inversionista = p.cartera_id ? svc.parteInversionista(c, p, p.rendimiento_mensual) : 0;
  }
  const pagos = db.prepare('SELECT g.*, u.nombre AS registrador FROM pagos g LEFT JOIN usuarios u ON u.id = g.registrado_por WHERE g.prestamo_id = ? ORDER BY g.fecha DESC, g.id DESC').all(id);
  const carteras = db.prepare('SELECT id, nombre FROM carteras ORDER BY id').all();
  const documentos = db.prepare('SELECT * FROM documentos WHERE cliente_id = ? ORDER BY id DESC').all(p.cliente_id);
  const cancelacion = p.estado === 'pagado' ? 0 : svc.montoCancelacion(db, id);
  res.render('admin/prestamo', { titulo: `Crédito #${id}`, p, cuotas, pagos, carteras, documentos, cancelacion, saldo: svc.saldoPrestamo(db, id), hoy: fechas.hoy(), METODOS, TIPOS_DOCUMENTO: docs.TIPOS_DOCUMENTO });
});

router.post('/prestamos/:id/pagos', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  const volver = `/admin/prestamos/${id}`;
  manejar(req, res, volver, () => {
    const monto = aCentavos(req.body.monto);
    if (Number.isNaN(monto)) throw new svc.ErrorNegocio('Ingresa un monto válido');
    const f = fecha(req.body.fecha) || fechas.hoy();
    if (f > fechas.hoy()) throw new svc.ErrorNegocio('La fecha del pago no puede ser futura');
    svc.registrarPago(db, id, { montoCents: monto, metodo: METODOS.includes(req.body.metodo) ? req.body.metodo : 'efectivo', referencia: texto(req.body.referencia, 100), fecha: f, registradoPor: req.session.usuario.id });
    flash(req, 'ok', 'Pago registrado correctamente.');
    res.redirect(volver);
  });
});

router.get('/prestamos/:id/abono-simular', (req, res) => {
  const db = req.app.get('db');
  try {
    const montoCents = aCentavos(req.query.monto);
    if (Number.isNaN(montoCents)) throw new svc.ErrorNegocio('Ingresa un monto válido');
    const r = svc.simularAbono(db, Number(req.params.id), { montoCents, fecha: fecha(req.query.fecha) || fechas.hoy(), modo: req.query.modo === 'plazo' ? 'plazo' : 'cuota' });
    res.json({ ok: true, ...r });
  } catch (e) {
    if (!(e instanceof svc.ErrorNegocio)) throw e;
    res.json({ ok: false, error: e.message });
  }
});

router.post('/prestamos/:id/abono', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  const volver = `/admin/prestamos/${id}`;
  manejar(req, res, volver, () => {
    const f = fecha(req.body.fecha) || fechas.hoy();
    if (f > fechas.hoy()) throw new svc.ErrorNegocio('La fecha del abono no puede ser futura');
    const monto = aCentavos(req.body.monto);
    if (Number.isNaN(monto)) throw new svc.ErrorNegocio('Ingresa un monto válido');
    const r = svc.abonarCapital(db, id, { montoCents: monto, fecha: f, modo: req.body.modo === 'plazo' ? 'plazo' : 'cuota', metodo: METODOS.includes(req.body.metodo) ? req.body.metodo : 'efectivo', referencia: texto(req.body.referencia, 100), registradoPor: req.session.usuario.id });
    const d = res.locals.dinero;
    flash(req, 'ok', r.capitalNuevo > 0
      ? `Abono a capital de ${d(monto)} registrado. Capital pendiente: ${d(r.capitalAntes)} → ${d(r.capitalNuevo)}. Quedan ${r.cuotas} cuota(s) de ${d(r.cuotaNueva)}.`
      : `Abono a capital de ${d(monto)} registrado: el capital quedó en cero.`);
    res.redirect(volver);
  });
});

router.post('/prestamos/:id/cancelar', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  const volver = `/admin/prestamos/${id}`;
  manejar(req, res, volver, () => {
    const f = fecha(req.body.fecha) || fechas.hoy();
    if (f > fechas.hoy()) throw new svc.ErrorNegocio('La fecha del pago no puede ser futura');
    const monto = aCentavos(req.body.monto);
    if (Number.isNaN(monto)) throw new svc.ErrorNegocio('Ingresa un monto válido');
    const r = svc.cancelarTotalmente(db, id, { montoCents: monto, metodo: METODOS.includes(req.body.metodo) ? req.body.metodo : 'efectivo', fecha: f, registradoPor: req.session.usuario.id });
    flash(req, 'ok', `Crédito cancelado totalmente: se cobraron ${res.locals.dinero(r.monto)}${r.condonado ? ` y se perdonaron ${res.locals.dinero(r.condonado)}` : ''}.`);
    res.redirect(volver);
  });
});

router.post('/prestamos/:id/devolver-capital', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  const volver = `/admin/prestamos/${id}`;
  manejar(req, res, volver, () => {
    const f = fecha(req.body.fecha) || fechas.hoy();
    if (f > fechas.hoy()) throw new svc.ErrorNegocio('La fecha del pago no puede ser futura');
    const total = svc.cancelarSoloInteres(db, id, { metodo: METODOS.includes(req.body.metodo) ? req.body.metodo : 'efectivo', fecha: f, registradoPor: req.session.usuario.id });
    flash(req, 'ok', `Crédito cancelado: se cobraron ${res.locals.dinero(total)} (capital + intereses pendientes).`);
    res.redirect(volver);
  });
});

/** Botón de pago rápido desde el calendario, la cobranza o el cronograma. */
router.post('/cuotas/:id/pagar', (req, res) => {
  const db = req.app.get('db');
  const cuota = db.prepare('SELECT prestamo_id FROM cuotas WHERE id = ?').get(Number(req.params.id));
  const volver = volverSeguro(req.body.volver, cuota ? `/admin/prestamos/${cuota.prestamo_id}` : '/admin/cobranza');
  manejar(req, res, volver, () => {
    const f = fecha(req.body.fecha) || fechas.hoy();
    if (f > fechas.hoy()) throw new svc.ErrorNegocio('La fecha del pago no puede ser futura');
    const m = svc.pagarCuota(db, Number(req.params.id), { metodo: METODOS.includes(req.body.metodo) ? req.body.metodo : 'efectivo', referencia: texto(req.body.referencia, 100), fecha: f, registradoPor: req.session.usuario.id });
    flash(req, 'ok', `Pago de ${res.locals.dinero(m.montoCents)} registrado (crédito #${m.prestamoId}, hasta la cuota ${m.numero}).`);
    res.redirect(volver);
  });
});

router.post('/prestamos/:id/cartera', (req, res) => {
  const db = req.app.get('db');
  const id = Number(req.params.id);
  const carteraId = Number(req.body.cartera_id) || null;
  if (carteraId && !db.prepare('SELECT 1 FROM carteras WHERE id = ?').get(carteraId)) {
    flash(req, 'error', 'Cartera no encontrada');
  } else {
    const antes = db.prepare('SELECT ca.nombre FROM prestamos p LEFT JOIN carteras ca ON ca.id = p.cartera_id WHERE p.id = ?').get(id)?.nombre || 'Sin cartera';
    db.prepare('UPDATE prestamos SET cartera_id = ?, numero_recibo = COALESCE(?, numero_recibo) WHERE id = ?').run(carteraId, texto(req.body.numero_recibo, 30), id);
    const despues = carteraId ? db.prepare('SELECT nombre FROM carteras WHERE id = ?').get(carteraId).nombre : 'Sin cartera';
    flash(req, 'ok', antes === despues ? 'Datos del crédito actualizados.' : `Crédito transferido de «${antes}» a «${despues}».`);
  }
  res.redirect(`/admin/prestamos/${id}`);
});

/** Recibo y plan de pagos imprimible, con el mismo formato del recibo en papel. */
router.get('/prestamos/:id/recibo', (req, res) => {
  const db = req.app.get('db');
  const p = cargarPrestamo(db, Number(req.params.id));
  if (!p) return res.status(404).render('error', { titulo: 'No encontrado', mensaje: 'El crédito no existe.' });
  const cuotas = db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? ORDER BY numero').all(p.id);
  const total = cuotas.reduce((t, c) => t + c.monto_cents, 0);
  res.render('admin/recibo', { titulo: `Recibo crédito #${p.id}`, p, cuotas, total });
});

/** Vista previa del plan (para el formulario de nuevo crédito). */
router.get('/creditos/simular', (req, res) => {
  try {
    const montoCents = aCentavos(req.query.monto);
    const n = entero(req.query.plazo);
    const fp = fecha(req.query.fecha_primera_cuota);
    if (!(montoCents > 0) || !(n >= 1 && n <= 120) || !fp) return res.json({ ok: false });
    const r = generarPlan({ sistema: ['frances', 'interes'].includes(req.query.sistema) ? req.query.sistema : 'plano', montoCents, tasa: Number(req.query.tasa) || 0, numeroCuotas: n, frecuencia: ['semanal', 'quincenal', 'mensual'].includes(req.query.frecuencia) ? req.query.frecuencia : 'mensual', fechaPrimeraCuota: fp });
    res.json({ ok: true, cuota: r.cuotaCents, total: r.totalCents, interes: r.totalInteresCents, plan: r.plan.map((c) => ({ n: c.numero, f: c.fecha_vencimiento, m: c.monto_cents })) });
  } catch {
    res.json({ ok: false });
  }
});

module.exports = router;
