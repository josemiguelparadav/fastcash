'use strict';
// Lógica de negocio: solicitudes, aprobación/desembolso, mora y pagos.
const { transaccion, leerConfig } = require('../db');
const { evaluar } = require('./scoring');
const { generarPlan } = require('./amortizacion');
const fechas = require('./fechas');

class ErrorNegocio extends Error {}

function historialCliente(db, usuarioId) {
  const pagados = db
    .prepare("SELECT COUNT(*) AS n FROM prestamos WHERE usuario_id = ? AND estado = 'pagado'")
    .get(usuarioId).n;
  const activos = db
    .prepare("SELECT COUNT(*) AS n FROM prestamos WHERE usuario_id = ? AND estado IN ('activo','en_mora')")
    .get(usuarioId).n;
  const enMora = db
    .prepare("SELECT COUNT(*) AS n FROM prestamos WHERE usuario_id = ? AND estado = 'en_mora'")
    .get(usuarioId).n;
  // Cuotas que generaron mora (pagadas tarde o aún vencidas).
  const atrasos = db
    .prepare(
      `SELECT COUNT(*) AS n FROM cuotas c JOIN prestamos p ON p.id = c.prestamo_id
       WHERE p.usuario_id = ? AND c.mora_cents > 0`
    )
    .get(usuarioId).n;
  return { prestamosPagados: pagados, prestamosActivos: activos, tieneMoraActiva: enMora > 0, cuotasConAtraso: atrasos };
}

/** Crea una solicitud y la evalúa automáticamente. */
function crearSolicitud(db, usuarioId, datos) {
  const config = leerConfig(db);
  const historial = historialCliente(db, usuarioId);
  const ev = evaluar(datos, historial, config);
  const r = db
    .prepare(
      `INSERT INTO solicitudes (usuario_id, monto_cents, plazo, frecuencia, proposito, ingreso_mensual_cents,
        gastos_mensuales_cents, deudas_mensuales_cents, tipo_empleo, antiguedad_meses,
        score, nivel_riesgo, recomendacion, tasa_sugerida, detalle_score)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      usuarioId,
      datos.monto_cents,
      datos.plazo,
      datos.frecuencia,
      datos.proposito || null,
      datos.ingreso_mensual_cents,
      datos.gastos_mensuales_cents || 0,
      datos.deudas_mensuales_cents || 0,
      datos.tipo_empleo,
      datos.antiguedad_meses || 0,
      ev.score,
      ev.nivel,
      ev.recomendacion,
      ev.tasaSugerida,
      JSON.stringify({ factores: ev.factores, alertas: ev.alertas, cuotaEstimadaCents: ev.cuotaEstimadaCents, disponibleCents: ev.disponibleCents, cuotaMensualCents: ev.cuotaMensualCents })
    );
  return { id: Number(r.lastInsertRowid), evaluacion: ev };
}

/** Aprueba una solicitud, crea el préstamo y su cronograma de cuotas. */
function aprobarSolicitud(db, solicitudId, adminId, { tasaAnual, montoCents, fechaDesembolso }) {
  return transaccion(db, () => {
    const s = db.prepare('SELECT * FROM solicitudes WHERE id = ?').get(solicitudId);
    if (!s) throw new ErrorNegocio('Solicitud no encontrada');
    if (s.estado !== 'pendiente') throw new ErrorNegocio('La solicitud ya fue revisada');
    const monto = montoCents || s.monto_cents;
    if (!(monto > 0)) throw new ErrorNegocio('Monto inválido');
    if (!(tasaAnual >= 0 && tasaAnual <= 300)) throw new ErrorNegocio('Tasa inválida');
    const fecha = fechaDesembolso || fechas.hoy();

    const { cuotaCents, plan } = generarPlan({
      montoCents: monto,
      tasaAnual,
      numeroCuotas: s.plazo,
      frecuencia: s.frecuencia,
      fechaInicio: fecha,
    });

    db.prepare(
      "UPDATE solicitudes SET estado = 'aprobada', revisado_por = ?, revisado_en = datetime('now') WHERE id = ?"
    ).run(adminId, solicitudId);

    const p = db
      .prepare(
        `INSERT INTO prestamos (solicitud_id, usuario_id, monto_cents, tasa_anual, plazo, frecuencia, cuota_cents, fecha_desembolso)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(solicitudId, s.usuario_id, monto, tasaAnual, s.plazo, s.frecuencia, cuotaCents, fecha);
    const prestamoId = Number(p.lastInsertRowid);

    const ins = db.prepare(
      `INSERT INTO cuotas (prestamo_id, numero, fecha_vencimiento, capital_cents, interes_cents, monto_cents)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const c of plan) ins.run(prestamoId, c.numero, c.fecha_vencimiento, c.capital_cents, c.interes_cents, c.monto_cents);
    return prestamoId;
  });
}

function rechazarSolicitud(db, solicitudId, adminId, motivo) {
  const s = db.prepare('SELECT estado FROM solicitudes WHERE id = ?').get(solicitudId);
  if (!s) throw new ErrorNegocio('Solicitud no encontrada');
  if (s.estado !== 'pendiente') throw new ErrorNegocio('La solicitud ya fue revisada');
  db.prepare(
    "UPDATE solicitudes SET estado = 'rechazada', motivo = ?, revisado_por = ?, revisado_en = datetime('now') WHERE id = ?"
  ).run(motivo || null, adminId, solicitudId);
}

/**
 * Recalcula la mora de las cuotas vencidas y el estado del préstamo.
 * Mora = saldo pendiente de la cuota × tasa diaria × días de atraso (nunca disminuye).
 */
function actualizarPrestamo(db, prestamoId, hoy = fechas.hoy()) {
  const config = leerConfig(db);
  const tasa = config.tasa_mora_diaria / 100;
  const cuotas = db.prepare("SELECT * FROM cuotas WHERE prestamo_id = ? AND estado != 'pagada'").all(prestamoId);
  const upd = db.prepare('UPDATE cuotas SET mora_cents = ? WHERE id = ?');
  let vencidas = 0;
  for (const c of cuotas) {
    const dias = fechas.diasEntre(c.fecha_vencimiento, hoy);
    if (dias > 0) {
      vencidas++;
      const pendiente = c.monto_cents - c.pagado_cents;
      const mora = Math.max(c.mora_cents, Math.round(pendiente * tasa * dias));
      if (mora !== c.mora_cents) upd.run(mora, c.id);
    }
  }
  const estado = cuotas.length === 0 ? 'pagado' : vencidas > 0 ? 'en_mora' : 'activo';
  db.prepare('UPDATE prestamos SET estado = ? WHERE id = ?').run(estado, prestamoId);
  return estado;
}

function actualizarTodos(db, hoy = fechas.hoy()) {
  const ids = db.prepare("SELECT id FROM prestamos WHERE estado != 'pagado'").all();
  for (const { id } of ids) actualizarPrestamo(db, id, hoy);
}

function saldoPrestamo(db, prestamoId) {
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(monto_cents - pagado_cents), 0) AS cuotas,
              COALESCE(SUM(mora_cents - mora_pagada_cents), 0) AS mora,
              COALESCE(SUM(CASE WHEN estado != 'pagada' THEN capital_cents ELSE 0 END), 0) AS capital_pendiente
       FROM cuotas WHERE prestamo_id = ?`
    )
    .get(prestamoId);
  return { cuotasCents: r.cuotas, moraCents: r.mora, totalCents: r.cuotas + r.mora, capitalPendienteCents: r.capital_pendiente };
}

/**
 * Registra un pago y lo aplica a las cuotas en orden: primero la mora, luego la cuota.
 */
function registrarPago(db, prestamoId, { montoCents, metodo, referencia, fecha, registradoPor }) {
  const fechaPago = fecha || fechas.hoy();
  return transaccion(db, () => {
    const p = db.prepare('SELECT * FROM prestamos WHERE id = ?').get(prestamoId);
    if (!p) throw new ErrorNegocio('Préstamo no encontrado');
    if (p.estado === 'pagado') throw new ErrorNegocio('El préstamo ya está cancelado');
    if (!(montoCents > 0)) throw new ErrorNegocio('El monto del pago debe ser mayor a cero');

    actualizarPrestamo(db, prestamoId, fechaPago);
    const saldo = saldoPrestamo(db, prestamoId);
    if (montoCents > saldo.totalCents) {
      throw new ErrorNegocio(`El pago excede el saldo total adeudado (${(saldo.totalCents / 100).toFixed(2)})`);
    }

    let restante = montoCents;
    const cuotas = db
      .prepare("SELECT * FROM cuotas WHERE prestamo_id = ? AND estado != 'pagada' ORDER BY numero")
      .all(prestamoId);
    const upd = db.prepare(
      'UPDATE cuotas SET pagado_cents = ?, mora_pagada_cents = ?, estado = ?, fecha_pago = ? WHERE id = ?'
    );
    for (const c of cuotas) {
      if (restante <= 0) break;
      const aMora = Math.min(restante, c.mora_cents - c.mora_pagada_cents);
      restante -= aMora;
      const aCuota = Math.min(restante, c.monto_cents - c.pagado_cents);
      restante -= aCuota;
      const pagado = c.pagado_cents + aCuota;
      const moraPagada = c.mora_pagada_cents + aMora;
      const completa = pagado >= c.monto_cents && moraPagada >= c.mora_cents;
      const estado = completa ? 'pagada' : pagado > 0 || moraPagada > 0 ? 'parcial' : 'pendiente';
      upd.run(pagado, moraPagada, estado, completa ? fechaPago : c.fecha_pago, c.id);
    }

    const r = db
      .prepare('INSERT INTO pagos (prestamo_id, monto_cents, fecha, metodo, referencia, registrado_por) VALUES (?, ?, ?, ?, ?, ?)')
      .run(prestamoId, montoCents, fechaPago, metodo || 'efectivo', referencia || null, registradoPor || null);

    actualizarPrestamo(db, prestamoId, fechaPago);
    return Number(r.lastInsertRowid);
  });
}

module.exports = {
  ErrorNegocio,
  historialCliente,
  crearSolicitud,
  aprobarSolicitud,
  rechazarSolicitud,
  actualizarPrestamo,
  actualizarTodos,
  saldoPrestamo,
  registrarPago,
};
