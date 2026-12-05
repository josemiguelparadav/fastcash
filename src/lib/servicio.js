'use strict';
// Lógica de negocio: clientes, solicitudes, créditos, mora, pagos, cobranza y proyecciones.
const { transaccion, leerConfig } = require('../db');
const { evaluar } = require('./scoring');
const { generarPlan, primeraCuotaPorDefecto, PERIODOS_POR_ANIO, SISTEMAS } = require('./amortizacion');
const fechas = require('./fechas');

class ErrorNegocio extends Error {}

// ---------------------------------------------------------------- Clientes
const CAMPOS_CLIENTE = [
  'nombre', 'ci', 'ci_ext', 'telefono', 'email', 'direccion', 'institucion', 'cargo',
  'ingreso_liquido_cents', 'fecha_ingreso_laboral', 'fecha_nacimiento', 'estado_civil', 'ocupacion', 'notas',
];

function crearCliente(db, datos) {
  if (!datos.nombre || String(datos.nombre).trim().length < 3) throw new ErrorNegocio('El nombre del cliente es obligatorio');
  if (datos.ci && db.prepare('SELECT 1 FROM clientes WHERE ci = ?').get(String(datos.ci).trim())) {
    throw new ErrorNegocio(`Ya existe un cliente con CI ${datos.ci}`);
  }
  const vals = CAMPOS_CLIENTE.map((k) => (datos[k] === '' || datos[k] === undefined ? null : datos[k]));
  const r = db
    .prepare(`INSERT INTO clientes (usuario_id, ${CAMPOS_CLIENTE.join(', ')}) VALUES (?, ${CAMPOS_CLIENTE.map(() => '?').join(', ')})`)
    .run(datos.usuario_id || null, ...vals);
  return Number(r.lastInsertRowid);
}

function actualizarCliente(db, id, datos) {
  if (!datos.nombre || String(datos.nombre).trim().length < 3) throw new ErrorNegocio('El nombre del cliente es obligatorio');
  if (datos.ci && db.prepare('SELECT 1 FROM clientes WHERE ci = ? AND id != ?').get(String(datos.ci).trim(), id)) {
    throw new ErrorNegocio(`Ya existe otro cliente con CI ${datos.ci}`);
  }
  const vals = CAMPOS_CLIENTE.map((k) => (datos[k] === '' || datos[k] === undefined ? null : datos[k]));
  db.prepare(`UPDATE clientes SET ${CAMPOS_CLIENTE.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...vals, id);
}

function historialCliente(db, clienteId) {
  const q = (sql) => db.prepare(sql).get(clienteId).n;
  return {
    prestamosPagados: q("SELECT COUNT(*) AS n FROM prestamos WHERE cliente_id = ? AND estado = 'pagado'"),
    prestamosActivos: q("SELECT COUNT(*) AS n FROM prestamos WHERE cliente_id = ? AND estado IN ('activo','en_mora')"),
    tieneMoraActiva: q("SELECT COUNT(*) AS n FROM prestamos WHERE cliente_id = ? AND estado = 'en_mora'") > 0,
    cuotasConAtraso: q(
      `SELECT COUNT(*) AS n FROM cuotas c JOIN prestamos p ON p.id = c.prestamo_id
       WHERE p.cliente_id = ? AND (c.mora_cents > 0 OR (c.fecha_pago IS NOT NULL AND c.fecha_pago > c.fecha_vencimiento))`
    ),
  };
}

// ---------------------------------------------------------------- Solicitudes
function crearSolicitud(db, clienteId, datos) {
  const config = leerConfig(db);
  const ev = evaluar(datos, historialCliente(db, clienteId), config);
  const r = db
    .prepare(
      `INSERT INTO solicitudes (cliente_id, monto_cents, plazo, frecuencia, proposito, ingreso_mensual_cents,
        gastos_mensuales_cents, deudas_mensuales_cents, tipo_empleo, antiguedad_meses,
        score, nivel_riesgo, recomendacion, tasa_sugerida, detalle_score)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      clienteId, datos.monto_cents, datos.plazo, datos.frecuencia, datos.proposito || null, datos.ingreso_mensual_cents,
      datos.gastos_mensuales_cents || 0, datos.deudas_mensuales_cents || 0, datos.tipo_empleo, datos.antiguedad_meses || 0,
      ev.score, ev.nivel, ev.recomendacion, ev.tasaSugerida,
      JSON.stringify({ factores: ev.factores, alertas: ev.alertas, cuotaEstimadaCents: ev.cuotaEstimadaCents, disponibleCents: ev.disponibleCents, cuotaMensualCents: ev.cuotaMensualCents, sistema: ev.sistema })
    );
  return { id: Number(r.lastInsertRowid), evaluacion: ev };
}

function rechazarSolicitud(db, solicitudId, adminId, motivo) {
  const s = db.prepare('SELECT estado FROM solicitudes WHERE id = ?').get(solicitudId);
  if (!s) throw new ErrorNegocio('Solicitud no encontrada');
  if (s.estado !== 'pendiente') throw new ErrorNegocio('La solicitud ya fue revisada');
  db.prepare("UPDATE solicitudes SET estado = 'rechazada', motivo = ?, revisado_por = ?, revisado_en = datetime('now') WHERE id = ?")
    .run(motivo || null, adminId, solicitudId);
}

// ---------------------------------------------------------------- Créditos
/**
 * Crea un crédito con su cronograma.
 * @param {object} d { clienteId, carteraId, sistema, montoCents, tasa, plazo, frecuencia, fechaDesembolso,
 *                     fechaPrimeraCuota, descripcion, numeroRecibo, solicitudId }
 */
/** Valida los datos de un crédito y calcula su plan. */
function prepararPrestamo(db, d) {
  const config = leerConfig(db);
  const sistema = d.sistema || config.sistema;
  const frecuencia = d.frecuencia || 'mensual';
  if (!db.prepare('SELECT 1 FROM clientes WHERE id = ?').get(d.clienteId)) throw new ErrorNegocio('Cliente no encontrado');
  if (d.carteraId && !db.prepare('SELECT 1 FROM carteras WHERE id = ?').get(d.carteraId)) throw new ErrorNegocio('Cartera no encontrada');
  if (!SISTEMAS[sistema]) throw new ErrorNegocio('Tipo de crédito inválido');
  if (!(d.montoCents > 0)) throw new ErrorNegocio('Monto inválido');
  if (!(Number.isInteger(d.plazo) && d.plazo >= 1 && d.plazo <= 520)) throw new ErrorNegocio('Plazo inválido');
  if (!(d.tasa >= 0 && d.tasa <= 300)) throw new ErrorNegocio('Tasa inválida');
  const fechaDesembolso = d.fechaDesembolso || fechas.hoy();
  const fechaPrimeraCuota = d.fechaPrimeraCuota || primeraCuotaPorDefecto(fechaDesembolso, frecuencia, config.dia_pago);
  if (fechaPrimeraCuota <= fechaDesembolso) throw new ErrorNegocio('La primera cuota debe ser posterior al desembolso');
  const { cuotaCents, plan } = generarPlan({ sistema, montoCents: d.montoCents, tasa: d.tasa, numeroCuotas: d.plazo, frecuencia, fechaPrimeraCuota });
  return { sistema, frecuencia, fechaDesembolso, fechaPrimeraCuota, cuotaCents, plan };
}

function crearPrestamo(db, d) {
  const { sistema, frecuencia, fechaDesembolso, fechaPrimeraCuota, cuotaCents, plan } = prepararPrestamo(db, d);
  return transaccion(db, () => {
    const p = db
      .prepare(
        `INSERT INTO prestamos (solicitud_id, cliente_id, cartera_id, sistema, monto_cents, tasa, plazo, frecuencia, cuota_cents,
          fecha_desembolso, fecha_primera_cuota, descripcion, numero_recibo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(d.solicitudId || null, d.clienteId, d.carteraId || null, sistema, d.montoCents, d.tasa, d.plazo, frecuencia, cuotaCents,
        fechaDesembolso, fechaPrimeraCuota, d.descripcion || null, d.numeroRecibo || null);
    const prestamoId = Number(p.lastInsertRowid);
    const ins = db.prepare('INSERT INTO cuotas (prestamo_id, numero, fecha_vencimiento, capital_cents, interes_cents, monto_cents) VALUES (?, ?, ?, ?, ?, ?)');
    for (const c of plan) ins.run(prestamoId, c.numero, c.fecha_vencimiento, c.capital_cents, c.interes_cents, c.monto_cents);
    return prestamoId;
  });
}

function aprobarSolicitud(db, solicitudId, adminId, { tasa, tasaAnual, montoCents, fechaDesembolso, fechaPrimeraCuota, carteraId }) {
  return transaccion(db, () => {
    const s = db.prepare('SELECT * FROM solicitudes WHERE id = ?').get(solicitudId);
    if (!s) throw new ErrorNegocio('Solicitud no encontrada');
    if (s.estado !== 'pendiente') throw new ErrorNegocio('La solicitud ya fue revisada');
    const sistema = JSON.parse(s.detalle_score || '{}').sistema || leerConfig(db).sistema;
    db.prepare("UPDATE solicitudes SET estado = 'aprobada', revisado_por = ?, revisado_en = datetime('now') WHERE id = ?").run(adminId, solicitudId);
    return crearPrestamo(db, {
      solicitudId, clienteId: s.cliente_id, carteraId, sistema, montoCents: montoCents || s.monto_cents,
      tasa: tasa ?? tasaAnual, plazo: s.plazo, frecuencia: s.frecuencia, fechaDesembolso, fechaPrimeraCuota, descripcion: s.proposito,
    });
  });
}

// ---------------------------------------------------------------- Mora y saldos
/** Recalcula la mora de cuotas vencidas y el estado del préstamo. La mora nunca disminuye. */
function actualizarPrestamo(db, prestamoId, hoy = fechas.hoy()) {
  const tasa = leerConfig(db).tasa_mora_diaria / 100;
  const cuotas = db.prepare("SELECT * FROM cuotas WHERE prestamo_id = ? AND estado != 'pagada'").all(prestamoId);
  const upd = db.prepare('UPDATE cuotas SET mora_cents = ? WHERE id = ?');
  let vencidas = 0;
  for (const c of cuotas) {
    const dias = fechas.diasEntre(c.fecha_vencimiento, hoy);
    if (dias > 0) {
      vencidas++;
      const mora = Math.max(c.mora_cents, Math.round((c.monto_cents - c.pagado_cents) * tasa * dias));
      if (mora !== c.mora_cents) upd.run(mora, c.id);
    }
  }
  const estado = cuotas.length === 0 ? 'pagado' : vencidas > 0 ? 'en_mora' : 'activo';
  db.prepare('UPDATE prestamos SET estado = ? WHERE id = ?').run(estado, prestamoId);
  return estado;
}

function actualizarTodos(db, hoy = fechas.hoy()) {
  for (const { id } of db.prepare("SELECT id FROM prestamos WHERE estado != 'pagado'").all()) actualizarPrestamo(db, id, hoy);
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

// ---------------------------------------------------------------- Pagos
/** Aplica un monto a las cuotas pendientes en orden (primero la mora, luego la cuota). Devuelve lo que sobra. */
function aplicarMonto(db, prestamoId, montoCents, fechaPago) {
  let restante = montoCents;
  const cuotas = db.prepare("SELECT * FROM cuotas WHERE prestamo_id = ? AND estado != 'pagada' ORDER BY numero").all(prestamoId);
  const upd = db.prepare('UPDATE cuotas SET pagado_cents = ?, mora_pagada_cents = ?, estado = ?, fecha_pago = ? WHERE id = ?');
  for (const c of cuotas) {
    if (restante <= 0) break;
    const aMora = Math.min(restante, c.mora_cents - c.mora_pagada_cents);
    restante -= aMora;
    const aCuota = Math.min(restante, c.monto_cents - c.pagado_cents);
    restante -= aCuota;
    const pagado = c.pagado_cents + aCuota;
    const moraPagada = c.mora_pagada_cents + aMora;
    const completa = pagado >= c.monto_cents && moraPagada >= c.mora_cents;
    upd.run(pagado, moraPagada, completa ? 'pagada' : pagado > 0 || moraPagada > 0 ? 'parcial' : 'pendiente', completa ? fechaPago : c.fecha_pago, c.id);
  }
  return restante;
}

/**
 * Edita un crédito (tipo, monto, tasa, plazo, fechas, cartera...). Rehace el plan de cuotas y vuelve a aplicar
 * todos los pagos ya registrados en orden de fecha, así no se pierde ningún cobro.
 */
function editarPrestamo(db, prestamoId, cambios) {
  const actual = db.prepare('SELECT * FROM prestamos WHERE id = ?').get(prestamoId);
  if (!actual) throw new ErrorNegocio('Préstamo no encontrado');
  const d = {
    clienteId: actual.cliente_id,
    carteraId: 'carteraId' in cambios ? cambios.carteraId : actual.cartera_id,
    sistema: cambios.sistema ?? actual.sistema,
    montoCents: cambios.montoCents ?? actual.monto_cents,
    tasa: cambios.tasa ?? actual.tasa,
    plazo: cambios.plazo ?? actual.plazo,
    frecuencia: cambios.frecuencia ?? actual.frecuencia,
    fechaDesembolso: cambios.fechaDesembolso ?? actual.fecha_desembolso,
    fechaPrimeraCuota: cambios.fechaPrimeraCuota ?? actual.fecha_primera_cuota,
  };
  const { sistema, frecuencia, fechaDesembolso, fechaPrimeraCuota, cuotaCents, plan } = prepararPrestamo(db, d);
  return transaccion(db, () => {
    db.prepare(`UPDATE prestamos SET cartera_id = ?, sistema = ?, monto_cents = ?, tasa = ?, plazo = ?, frecuencia = ?, cuota_cents = ?,
        fecha_desembolso = ?, fecha_primera_cuota = ?, descripcion = ?, numero_recibo = ?, estado = 'activo' WHERE id = ?`)
      .run(d.carteraId || null, sistema, d.montoCents, d.tasa, d.plazo, frecuencia, cuotaCents, fechaDesembolso, fechaPrimeraCuota,
        'descripcion' in cambios ? cambios.descripcion : actual.descripcion, 'numeroRecibo' in cambios ? cambios.numeroRecibo : actual.numero_recibo, prestamoId);
    db.prepare('UPDATE gestiones SET cuota_id = NULL WHERE cuota_id IN (SELECT id FROM cuotas WHERE prestamo_id = ?)').run(prestamoId);
    db.prepare('DELETE FROM cuotas WHERE prestamo_id = ?').run(prestamoId);
    const ins = db.prepare('INSERT INTO cuotas (prestamo_id, numero, fecha_vencimiento, capital_cents, interes_cents, monto_cents) VALUES (?, ?, ?, ?, ?, ?)');
    for (const c of plan) ins.run(prestamoId, c.numero, c.fecha_vencimiento, c.capital_cents, c.interes_cents, c.monto_cents);
    for (const g of db.prepare('SELECT * FROM pagos WHERE prestamo_id = ? ORDER BY fecha, id').all(prestamoId)) {
      actualizarPrestamo(db, prestamoId, g.fecha);
      if (String(g.tipo).startsWith('abono_')) { reestructurarAbono(db, prestamoId, g.monto_cents, g.fecha, g.tipo.slice(6)); continue; }
      const sobra = aplicarMonto(db, prestamoId, g.monto_cents, g.fecha);
      if (sobra > 0) throw new ErrorNegocio(`Lo ya pagado supera el total del nuevo plan en ${(sobra / 100).toFixed(2)}. Revisa el monto o el plazo.`);
    }
    actualizarPrestamo(db, prestamoId);
    return prestamoId;
  });
}

/** Elimina un crédito con sus cuotas y pagos (los documentos y gestiones del cliente se conservan). */
function eliminarPrestamo(db, prestamoId) {
  transaccion(db, () => {
    db.prepare('UPDATE documentos SET prestamo_id = NULL WHERE prestamo_id = ?').run(prestamoId);
    db.prepare('UPDATE gestiones SET prestamo_id = NULL, cuota_id = NULL WHERE prestamo_id = ? OR cuota_id IN (SELECT id FROM cuotas WHERE prestamo_id = ?)').run(prestamoId, prestamoId);
    db.prepare('DELETE FROM pagos WHERE prestamo_id = ?').run(prestamoId);
    db.prepare('DELETE FROM cuotas WHERE prestamo_id = ?').run(prestamoId);
    db.prepare('DELETE FROM prestamos WHERE id = ?').run(prestamoId);
  });
}

/** Elimina una cartera. Sus créditos quedan sin cartera, o se eliminan si se pide. */
function eliminarCartera(db, carteraId, { eliminarCreditos = false } = {}) {
  return transaccion(db, () => {
    const ids = db.prepare('SELECT id FROM prestamos WHERE cartera_id = ?').all(carteraId).map((r) => r.id);
    if (eliminarCreditos) for (const id of ids) eliminarPrestamo(db, id);
    else db.prepare('UPDATE prestamos SET cartera_id = NULL WHERE cartera_id = ?').run(carteraId);
    db.prepare('DELETE FROM pagos_inversionista WHERE cartera_id = ?').run(carteraId);
    db.prepare('DELETE FROM carteras WHERE id = ?').run(carteraId);
    return ids.length;
  });
}

/**
 * Abono extraordinario a capital en la fecha F: baja el capital de las cuotas que todavía no vencieron
 * (y no tienen pagos) y rehace esas cuotas sobre el capital nuevo, con su interés recalculado.
 *  - modo 'cuota': mismo número de cuotas, cuota más baja.
 *  - modo 'plazo': misma porción de capital por cuota, menos cuotas (termina antes).
 * Las cuotas ya vencidas siguen debiéndose igual. Devuelve el resumen del plan nuevo.
 */
function reestructurarAbono(db, prestamoId, montoCents, fechaAbono, modo = 'cuota') {
  const p = db.prepare('SELECT * FROM prestamos WHERE id = ?').get(prestamoId);
  const futuras = db.prepare("SELECT * FROM cuotas WHERE prestamo_id = ? AND estado != 'pagada' AND pagado_cents = 0 AND mora_cents = 0 AND fecha_vencimiento > ? ORDER BY numero").all(prestamoId, fechaAbono);
  if (!futuras.length) throw new ErrorNegocio('No quedan cuotas por vencer para recalcular: registra el pago como un pago normal.');
  const capital = futuras.reduce((t, c) => t + c.capital_cents, 0);
  if (!(montoCents > 0)) throw new ErrorNegocio('Ingresa un monto válido');
  if (montoCents > capital) throw new ErrorNegocio(`El abono supera el capital que falta vencer (${(capital / 100).toFixed(2)})`);
  const nuevoCapital = capital - montoCents;
  const primero = futuras[0];
  let n = futuras.length;
  if (modo === 'plazo' && p.sistema !== 'interes') {
    const porCuota = Math.max(1, primero.capital_cents || Math.round(capital / n));
    n = Math.max(1, Math.ceil(nuevoCapital / porCuota));
  }
  db.prepare(`UPDATE gestiones SET cuota_id = NULL WHERE cuota_id IN (${futuras.map(() => '?').join(',')})`).run(...futuras.map((c) => c.id));
  db.prepare(`DELETE FROM cuotas WHERE id IN (${futuras.map(() => '?').join(',')})`).run(...futuras.map((c) => c.id));
  let plan = [];
  if (nuevoCapital > 0) {
    plan = generarPlan({ sistema: p.sistema, montoCents: nuevoCapital, tasa: p.tasa, numeroCuotas: n, frecuencia: p.frecuencia, fechaPrimeraCuota: primero.fecha_vencimiento }).plan;
    const ins = db.prepare('INSERT INTO cuotas (prestamo_id, numero, fecha_vencimiento, capital_cents, interes_cents, monto_cents) VALUES (?, ?, ?, ?, ?, ?)');
    plan.forEach((c, i) => ins.run(prestamoId, primero.numero + i, c.fecha_vencimiento, c.capital_cents, c.interes_cents, c.monto_cents));
  }
  // El plazo original se conserva en el préstamo: editarPrestamo lo usa para rehacer el plan y reaplicar los abonos.
  if (plan.length) db.prepare('UPDATE prestamos SET cuota_cents = ? WHERE id = ?').run(plan[0].monto_cents, prestamoId);
  return { capitalAntes: capital, capitalNuevo: nuevoCapital, cuotas: plan.length, cuotaNueva: plan[0]?.monto_cents || 0 };
}

/** Vista previa del abono: cómo quedaría el plan, sin guardar nada. */
function simularAbono(db, prestamoId, { montoCents, fecha, modo = 'cuota' }) {
  let r = null;
  try {
    transaccion(db, () => {
      r = reestructurarAbono(db, prestamoId, montoCents, fecha || fechas.hoy(), modo);
      r.plan = db.prepare("SELECT numero, fecha_vencimiento, capital_cents, interes_cents, monto_cents, estado FROM cuotas WHERE prestamo_id = ? AND estado != 'pagada' ORDER BY numero").all(prestamoId);
      throw new Simulacion();
    });
  } catch (e) {
    if (!(e instanceof Simulacion)) throw e;
  }
  return r;
}

function abonarCapital(db, prestamoId, { montoCents, fecha, modo = 'cuota', metodo, referencia, registradoPor } = {}) {
  const fechaAbono = fecha || fechas.hoy();
  if (!['cuota', 'plazo'].includes(modo)) throw new ErrorNegocio('Elige si baja la cuota o el plazo');
  return transaccion(db, () => {
    const p = db.prepare('SELECT * FROM prestamos WHERE id = ?').get(prestamoId);
    if (!p) throw new ErrorNegocio('Préstamo no encontrado');
    if (p.estado === 'pagado') throw new ErrorNegocio('El crédito ya está cancelado totalmente');
    const r = reestructurarAbono(db, prestamoId, montoCents, fechaAbono, modo);
    db.prepare('INSERT INTO pagos (prestamo_id, monto_cents, fecha, metodo, referencia, tipo, registrado_por) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(prestamoId, montoCents, fechaAbono, metodo || 'efectivo', referencia || 'Abono a capital', `abono_${modo}`, registradoPor || null);
    actualizarPrestamo(db, prestamoId);
    return r;
  });
}

/** Registra un pago y lo aplica a las cuotas en orden: primero la mora, luego la cuota. */
function registrarPago(db, prestamoId, { montoCents, metodo, referencia, fecha, registradoPor }) {
  const fechaPago = fecha || fechas.hoy();
  return transaccion(db, () => {
    const p = db.prepare('SELECT * FROM prestamos WHERE id = ?').get(prestamoId);
    if (!p) throw new ErrorNegocio('Préstamo no encontrado');
    if (p.estado === 'pagado') throw new ErrorNegocio('El préstamo ya está cancelado');
    if (!(montoCents > 0)) throw new ErrorNegocio('El monto del pago debe ser mayor a cero');
    actualizarPrestamo(db, prestamoId, fechaPago);
    const saldo = saldoPrestamo(db, prestamoId);
    if (montoCents > saldo.totalCents) throw new ErrorNegocio(`El pago excede el saldo total adeudado (${(saldo.totalCents / 100).toFixed(2)})`);

    aplicarMonto(db, prestamoId, montoCents, fechaPago);
    const r = db
      .prepare('INSERT INTO pagos (prestamo_id, monto_cents, fecha, metodo, referencia, registrado_por) VALUES (?, ?, ?, ?, ?, ?)')
      .run(prestamoId, montoCents, fechaPago, metodo || 'efectivo', referencia || null, registradoPor || null);
    actualizarPrestamo(db, prestamoId, fechaPago);
    return Number(r.lastInsertRowid);
  });
}

/** Monto para dejar al día un préstamo hasta la cuota indicada (incluye cuotas anteriores y mora). */
function montoHastaCuota(db, cuotaId) {
  const c = db.prepare('SELECT prestamo_id, numero FROM cuotas WHERE id = ?').get(cuotaId);
  if (!c) return null;
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(monto_cents - pagado_cents + mora_cents - mora_pagada_cents), 0) AS m
       FROM cuotas WHERE prestamo_id = ? AND numero <= ? AND estado != 'pagada'`
    )
    .get(c.prestamo_id, c.numero);
  return { prestamoId: c.prestamo_id, numero: c.numero, montoCents: r.m };
}

/**
 * Crédito de solo interés: el cliente devuelve el capital. La primera cuota pendiente que aún no venció
 * (o la próxima) pasa a llevar el capital y se eliminan las cuotas de interés posteriores; luego se cobra todo lo adeudado.
 */
/** Crédito de solo interés: pasa el capital a la cuota en curso y elimina las cuotas de interés futuras. */
function reestructurarParaCancelar(db, p, fechaPago) {
  if (p.sistema !== 'interes') return;
  const pendientes = db.prepare("SELECT * FROM cuotas WHERE prestamo_id = ? AND estado != 'pagada' ORDER BY numero").all(p.id);
  if (!pendientes.length) return;
  const final = pendientes.find((c) => c.fecha_vencimiento >= fechaPago) || pendientes.at(-1);
  db.prepare('UPDATE gestiones SET cuota_id = NULL WHERE cuota_id IN (SELECT id FROM cuotas WHERE prestamo_id = ? AND numero > ? AND pagado_cents = 0)').run(p.id, final.numero);
  db.prepare('DELETE FROM cuotas WHERE prestamo_id = ? AND numero > ? AND pagado_cents = 0').run(p.id, final.numero);
  db.prepare("UPDATE cuotas SET capital_cents = 0, monto_cents = interes_cents WHERE prestamo_id = ? AND numero < ? AND estado != 'pagada'").run(p.id, final.numero);
  db.prepare('UPDATE cuotas SET capital_cents = ?, monto_cents = interes_cents + ? WHERE id = ?').run(p.monto_cents, p.monto_cents, final.id);
  db.prepare('UPDATE prestamos SET plazo = ? WHERE id = ?').run(final.numero, p.id);
}

class Simulacion extends Error {}

/** Monto para cancelar totalmente hoy (para mostrarlo antes de confirmar). No cambia nada. */
function montoCancelacion(db, prestamoId, fecha = fechas.hoy()) {
  let total = null;
  try {
    transaccion(db, () => {
      const p = db.prepare('SELECT * FROM prestamos WHERE id = ?').get(prestamoId);
      actualizarPrestamo(db, prestamoId, fecha);
      reestructurarParaCancelar(db, p, fecha);
      total = saldoPrestamo(db, prestamoId).totalCents;
      throw new Simulacion();
    });
  } catch (e) {
    if (!(e instanceof Simulacion)) throw e;
  }
  return total;
}

/**
 * «Cancelado totalmente»: el cliente paga todo lo que debe y el crédito se cierra.
 * Si paga menos (descuento/condonación), la diferencia se perdona: primero intereses, luego capital.
 */
function cancelarTotalmente(db, prestamoId, { montoCents, metodo, referencia, fecha, registradoPor } = {}) {
  const fechaPago = fecha || fechas.hoy();
  return transaccion(db, () => {
    const p = db.prepare('SELECT * FROM prestamos WHERE id = ?').get(prestamoId);
    if (!p) throw new ErrorNegocio('Préstamo no encontrado');
    if (p.estado === 'pagado') throw new ErrorNegocio('El crédito ya está cancelado totalmente');
    actualizarPrestamo(db, prestamoId, fechaPago);
    reestructurarParaCancelar(db, p, fechaPago);
    const total = saldoPrestamo(db, prestamoId).totalCents;
    const monto = montoCents ?? total;
    if (!(monto >= 0)) throw new ErrorNegocio('Monto inválido');
    if (monto > total) throw new ErrorNegocio(`El monto supera lo adeudado (${(total / 100).toFixed(2)})`);
    const condonado = total - monto;
    const nota = referencia || `Cancelación total${condonado > 0 ? ` (descuento ${(condonado / 100).toFixed(2)})` : ''}`;
    if (condonado > 0) {
      // Se perdonan primero los intereses pendientes (de las últimas cuotas hacia atrás) y luego el capital.
      let resto = condonado;
      const pend = db.prepare("SELECT * FROM cuotas WHERE prestamo_id = ? AND estado != 'pagada' ORDER BY numero DESC").all(prestamoId);
      const upd = db.prepare('UPDATE cuotas SET interes_cents = ?, capital_cents = ?, monto_cents = ?, mora_cents = ? WHERE id = ?');
      for (const campo of ['mora', 'interes', 'capital']) {
        for (const c of pend) {
          if (resto <= 0) break;
          const libre = campo === 'mora' ? c.mora_cents - c.mora_pagada_cents : Math.min(c[`${campo}_cents`], c.monto_cents - c.pagado_cents);
          const quita = Math.min(libre, resto);
          if (quita <= 0) continue;
          resto -= quita;
          if (campo === 'mora') c.mora_cents -= quita;
          else { c[`${campo}_cents`] -= quita; c.monto_cents -= quita; }
          upd.run(c.interes_cents, c.capital_cents, c.monto_cents, c.mora_cents, c.id);
        }
      }
      // Cuotas que quedaron saldadas con lo ya pagado
      db.prepare("UPDATE cuotas SET estado = 'pagada', fecha_pago = ? WHERE prestamo_id = ? AND estado != 'pagada' AND pagado_cents >= monto_cents AND mora_pagada_cents >= mora_cents").run(fechaPago, prestamoId);
    }
    if (monto > 0) registrarPago(db, prestamoId, { montoCents: monto, metodo, referencia: nota, fecha: fechaPago, registradoPor });
    actualizarPrestamo(db, prestamoId, fechaPago);
    return { total, monto, condonado };
  });
}

/** Compatibilidad: devolución del capital de un crédito de solo interés. */
function cancelarSoloInteres(db, prestamoId, opciones = {}) {
  const p = db.prepare('SELECT sistema FROM prestamos WHERE id = ?').get(prestamoId);
  if (p && p.sistema !== 'interes') throw new ErrorNegocio('Solo aplica a créditos de solo interés');
  return cancelarTotalmente(db, prestamoId, { ...opciones, referencia: opciones.referencia || 'Devolución del capital' }).monto;
}

// ---------------------------------------------------------------- Cierre mensual del inversionista
/**
 * Detalle mes a mes de una cartera, desde la primera cuota hasta la última: lo que le corresponde al
 * inversionista (capital + rendimiento de las cuotas que vencen ese mes), cuánto de eso ya se cobró a los
 * clientes, cuánto se le pagó y cuánto falta. Los meses futuros quedan "por venir".
 */
function cierreCartera(db, carteraId, hoy = fechas.hoy()) {
  const ca = db.prepare('SELECT * FROM carteras WHERE id = ?').get(carteraId);
  if (!ca) throw new ErrorNegocio('Cartera no encontrada');
  const cuotas = db.prepare(
    `SELECT c.*, p.monto_cents AS p_monto, p.frecuencia, p.sistema AS p_sistema, p.tasa AS p_tasa FROM cuotas c JOIN prestamos p ON p.id = c.prestamo_id
     WHERE p.cartera_id = ? ORDER BY c.fecha_vencimiento`).all(carteraId);
  const pagos = db.prepare('SELECT * FROM pagos_inversionista WHERE cartera_id = ? ORDER BY mes, fecha, id').all(carteraId);
  // Los abonos a capital son capital del inversionista: le corresponden en el mes en que se cobraron.
  const abonos = db.prepare("SELECT g.* FROM pagos g JOIN prestamos p ON p.id = g.prestamo_id WHERE p.cartera_id = ? AND g.tipo LIKE 'abono_%'").all(carteraId);
  const meses = new Set([...cuotas.map((c) => c.fecha_vencimiento.slice(0, 7)), ...pagos.map((g) => g.mes), ...abonos.map((g) => g.fecha.slice(0, 7))]);
  const filas = {};
  if (meses.size) {
    const orden = [...meses].sort();
    for (let m = orden[0]; m <= orden.at(-1); m = fechas.sumarMeses(m + '-01', 1).slice(0, 7)) {
      filas[m] = { mes: m, cuotas: 0, cobro_esperado: 0, cobrado: 0, inversionista: 0, inversionista_cobrado: 0, pagado: 0, pagos: [] };
    }
  }
  for (const c of cuotas) {
    const f = filas[c.fecha_vencimiento.slice(0, 7)];
    const parte = parteInversionista(c, { monto_cents: c.p_monto, frecuencia: c.frecuencia, sistema: c.p_sistema, tasa: c.p_tasa }, ca.rendimiento_mensual);
    f.cuotas++;
    f.cobro_esperado += c.monto_cents;
    f.cobrado += c.pagado_cents;
    f.inversionista += parte;
    f.inversionista_cobrado += c.monto_cents > 0 ? Math.round(parte * Math.min(1, c.pagado_cents / c.monto_cents)) : 0;
  }
  for (const g of abonos) { const f = filas[g.fecha.slice(0, 7)]; f.inversionista += g.monto_cents; f.inversionista_cobrado += g.monto_cents; f.cobrado += g.monto_cents; f.abonos = (f.abonos || 0) + g.monto_cents; }
  for (const g of pagos) { filas[g.mes].pagado += g.monto_cents; filas[g.mes].pagos.push(g); }
  const mesActual = hoy.slice(0, 7);
  let acumulado = 0;
  const lista = Object.values(filas).map((f) => {
    acumulado += f.pagado;
    const porPagar = Math.max(0, f.inversionista - f.pagado);
    const estado = f.mes > mesActual ? (f.pagado ? 'adelantado' : 'por_venir') : porPagar === 0 ? 'pagado' : f.pagado > 0 ? 'parcial' : 'pendiente';
    return { ...f, por_pagar: porPagar, acumulado, estado, cerrado: f.mes < mesActual };
  });
  const sum = (k, filtro = () => true) => lista.filter(filtro).reduce((t, f) => t + f[k], 0);
  return {
    cartera: ca,
    meses: lista,
    totales: {
      inversionista: sum('inversionista'),
      pagado: sum('pagado'),
      cobrado: sum('inversionista_cobrado'),
      vencido_por_pagar: sum('por_pagar', (f) => f.mes <= mesActual),
      por_venir: sum('por_pagar', (f) => f.mes > mesActual),
      primer_mes: lista[0]?.mes || null,
    },
  };
}

function registrarPagoInversionista(db, carteraId, { mes, montoCents, fecha, metodo, nota, registradoPor }) {
  if (!db.prepare('SELECT 1 FROM carteras WHERE id = ?').get(carteraId)) throw new ErrorNegocio('Cartera no encontrada');
  if (!/^\d{4}-\d{2}$/.test(mes || '')) throw new ErrorNegocio('Mes inválido');
  if (!(montoCents > 0)) throw new ErrorNegocio('Ingresa un monto válido');
  return Number(db.prepare('INSERT INTO pagos_inversionista (cartera_id, mes, monto_cents, fecha, metodo, nota, registrado_por) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(carteraId, mes, montoCents, fecha || fechas.hoy(), metodo || 'transferencia', nota || null, registradoPor || null).lastInsertRowid);
}

/** Marca como pagados al inversionista todos los meses ya cerrados que tengan saldo (para poner al día el historial). */
function ponerAlDiaInversionista(db, carteraId, { hasta, registradoPor } = {}) {
  const { meses } = cierreCartera(db, carteraId);
  const limite = hasta || fechas.hoy().slice(0, 7);
  let n = 0;
  transaccion(db, () => {
    for (const f of meses) {
      if (f.mes >= limite || f.por_pagar <= 0) continue;
      const ultimo = fechas.sumarDias(fechas.sumarMeses(f.mes + '-01', 1), -1);
      registrarPagoInversionista(db, carteraId, { mes: f.mes, montoCents: f.por_pagar, fecha: ultimo, nota: 'Puesta al día del historial', registradoPor });
      n++;
    }
  });
  return n;
}

/** Botón "Pagar cuota": salda la cuota indicada y las anteriores pendientes. */
function pagarCuota(db, cuotaId, { metodo, referencia, fecha, registradoPor } = {}) {
  const fechaPago = fecha || fechas.hoy();
  const c = db.prepare('SELECT prestamo_id FROM cuotas WHERE id = ?').get(cuotaId);
  if (!c) throw new ErrorNegocio('Cuota no encontrada');
  actualizarPrestamo(db, c.prestamo_id, fechaPago);
  const m = montoHastaCuota(db, cuotaId);
  if (!(m.montoCents > 0)) throw new ErrorNegocio('La cuota ya está pagada');
  registrarPago(db, m.prestamoId, { montoCents: m.montoCents, metodo, referencia, fecha: fechaPago, registradoPor });
  return m;
}

// ---------------------------------------------------------------- CRM de cobranza
const TIPOS_GESTION = { whatsapp: 'WhatsApp', llamada: 'Llamada', email: 'Correo', visita: 'Visita', nota: 'Nota', promesa: 'Promesa de pago', recordatorio: 'Recordatorio' };

function registrarGestion(db, g) {
  if (!TIPOS_GESTION[g.tipo]) throw new ErrorNegocio('Tipo de gestión inválido');
  if (!db.prepare('SELECT 1 FROM clientes WHERE id = ?').get(g.clienteId)) throw new ErrorNegocio('Cliente no encontrado');
  if (g.tipo === 'promesa' && !g.fechaPromesa) throw new ErrorNegocio('Indica la fecha de la promesa de pago');
  const r = db
    .prepare(
      `INSERT INTO gestiones (cliente_id, prestamo_id, cuota_id, tipo, resultado, nota, fecha_promesa, monto_promesa_cents, usuario_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(g.clienteId, g.prestamoId || null, g.cuotaId || null, g.tipo, g.resultado || null, g.nota || null,
      g.fechaPromesa || null, g.montoPromesaCents || null, g.usuarioId || null);
  return Number(r.lastInsertRowid);
}

/** Cuotas pendientes con datos de contacto, entre dos fechas de vencimiento (inclusive). */
function cuotasPendientes(db, { desde, hasta, carteraId } = {}) {
  const cond = ["c.estado != 'pagada'"];
  const args = [];
  if (desde) { cond.push('c.fecha_vencimiento >= ?'); args.push(desde); }
  if (hasta) { cond.push('c.fecha_vencimiento <= ?'); args.push(hasta); }
  if (carteraId) { cond.push('p.cartera_id = ?'); args.push(carteraId); }
  return db
    .prepare(
      `SELECT c.*, c.monto_cents - c.pagado_cents + c.mora_cents - c.mora_pagada_cents AS pendiente_cents,
              p.id AS prestamo_id, p.plazo, p.cuota_cents, p.cartera_id, ca.nombre AS cartera,
              cl.id AS cliente_id, cl.nombre, cl.telefono, cl.email, cl.institucion,
              (SELECT MAX(g.creado_en) FROM gestiones g WHERE g.cliente_id = cl.id) AS ultima_gestion,
              (SELECT g.fecha_promesa FROM gestiones g WHERE g.cliente_id = cl.id AND g.tipo = 'promesa' ORDER BY g.id DESC LIMIT 1) AS promesa
       FROM cuotas c JOIN prestamos p ON p.id = c.prestamo_id JOIN clientes cl ON cl.id = p.cliente_id
       LEFT JOIN carteras ca ON ca.id = p.cartera_id
       WHERE ${cond.join(' AND ')}
       ORDER BY c.fecha_vencimiento, cl.nombre`
    )
    .all(...args);
}

// ---------------------------------------------------------------- Proyecciones
/** Parte del inversionista en una cuota: capital + rendimiento sobre el capital original. */
function parteInversionista(cuota, prestamo, rendimientoMensual) {
  // Plano / solo interés: el rendimiento es proporcional al interés de la cuota, así un abono a capital
  // (que baja el interés) también baja el rendimiento. Sin el dato, sobre el monto otorgado.
  if (prestamo.sistema && prestamo.sistema !== 'frances' && prestamo.tasa > 0) {
    return cuota.capital_cents + Math.round((cuota.interes_cents * rendimientoMensual) / prestamo.tasa);
  }
  const factor = 12 / PERIODOS_POR_ANIO[prestamo.frecuencia];
  return cuota.capital_cents + Math.round(prestamo.monto_cents * (rendimientoMensual / 100) * factor);
}

/**
 * Proyección mensual: lo esperado según cronograma (capital, interés, parte de inversionistas, margen)
 * y lo efectivamente cobrado (pagos) en cada mes.
 */
function proyeccion(db, { desde, meses = 12, carteraId } = {}) {
  const inicio = (desde || fechas.hoy()).slice(0, 7);
  const lista = [];
  for (let i = 0; i < meses; i++) lista.push(fechas.sumarMeses(inicio + '-01', i).slice(0, 7));
  const fin = lista.at(-1);
  const filas = Object.fromEntries(lista.map((m) => [m, { mes: m, esperado: 0, capital: 0, interes: 0, inversionista: 0, margen: 0, cobrado: 0, pendiente: 0, cuotas: 0 }]));

  const cuotas = db
    .prepare(
      `SELECT c.*, p.monto_cents AS p_monto, p.frecuencia, p.sistema AS p_sistema, p.tasa AS p_tasa, p.cartera_id, ca.rendimiento_mensual
       FROM cuotas c JOIN prestamos p ON p.id = c.prestamo_id LEFT JOIN carteras ca ON ca.id = p.cartera_id
       WHERE substr(c.fecha_vencimiento, 1, 7) BETWEEN ? AND ? ${carteraId ? 'AND p.cartera_id = ?' : ''}`
    )
    .all(inicio, fin, ...(carteraId ? [carteraId] : []));
  for (const c of cuotas) {
    const f = filas[c.fecha_vencimiento.slice(0, 7)];
    f.cuotas++;
    f.esperado += c.monto_cents;
    f.capital += c.capital_cents;
    f.interes += c.interes_cents;
    f.pendiente += c.monto_cents - c.pagado_cents;
    const inv = c.cartera_id ? parteInversionista(c, { monto_cents: c.p_monto, frecuencia: c.frecuencia, sistema: c.p_sistema, tasa: c.p_tasa }, c.rendimiento_mensual) : 0;
    f.inversionista += inv;
    f.margen += c.monto_cents - inv;
  }
  const pagos = db
    .prepare(
      `SELECT substr(g.fecha, 1, 7) AS mes, SUM(g.monto_cents) AS s FROM pagos g JOIN prestamos p ON p.id = g.prestamo_id
       WHERE substr(g.fecha, 1, 7) BETWEEN ? AND ? ${carteraId ? 'AND p.cartera_id = ?' : ''} GROUP BY mes`
    )
    .all(inicio, fin, ...(carteraId ? [carteraId] : []));
  for (const p of pagos) filas[p.mes].cobrado = p.s;
  return lista.map((m) => filas[m]);
}

/** Antigüedad de la cartera vencida por tramos de días de atraso. */
function antiguedadCartera(db, hoy = fechas.hoy()) {
  const tramos = [
    { nombre: 'Al día', min: -Infinity, max: 0 },
    { nombre: '1–30 días', min: 1, max: 30 },
    { nombre: '31–60 días', min: 31, max: 60 },
    { nombre: '61–90 días', min: 61, max: 90 },
    { nombre: 'Más de 90 días', min: 91, max: Infinity },
  ].map((t) => ({ ...t, montoCents: 0, prestamos: new Set() }));
  const cuotas = db.prepare("SELECT prestamo_id, fecha_vencimiento, monto_cents - pagado_cents + mora_cents - mora_pagada_cents AS pend FROM cuotas WHERE estado != 'pagada'").all();
  // Cada préstamo se clasifica por su cuota más atrasada; el monto es todo su saldo.
  const porPrestamo = new Map();
  for (const c of cuotas) {
    const d = fechas.diasEntre(c.fecha_vencimiento, hoy);
    const x = porPrestamo.get(c.prestamo_id) || { dias: -Infinity, monto: 0 };
    x.dias = Math.max(x.dias, d);
    x.monto += c.pend;
    porPrestamo.set(c.prestamo_id, x);
  }
  for (const [id, x] of porPrestamo) {
    const t = tramos.find((t) => x.dias >= t.min && x.dias <= t.max);
    t.montoCents += x.monto;
    t.prestamos.add(id);
  }
  return tramos.map((t) => ({ nombre: t.nombre, montoCents: t.montoCents, prestamos: t.prestamos.size }));
}

/** Resumen por cartera (inversionista). */
function resumenCarteras(db) {
  return db
    .prepare(
      `SELECT ca.*,
        COUNT(DISTINCT p.id) AS prestamos,
        COALESCE(SUM(CASE WHEN p.id IS NOT NULL THEN p.monto_cents END), 0) AS colocado,
        (SELECT COALESCE(SUM(c.capital_cents), 0) FROM cuotas c JOIN prestamos p2 ON p2.id = c.prestamo_id WHERE p2.cartera_id = ca.id AND c.estado != 'pagada') AS capital_pendiente,
        (SELECT COALESCE(SUM(c.monto_cents - c.pagado_cents), 0) FROM cuotas c JOIN prestamos p2 ON p2.id = c.prestamo_id WHERE p2.cartera_id = ca.id) AS por_cobrar,
        (SELECT COALESCE(SUM(g.monto_cents), 0) FROM pagos g JOIN prestamos p2 ON p2.id = g.prestamo_id WHERE p2.cartera_id = ca.id) AS cobrado
       FROM carteras ca LEFT JOIN prestamos p ON p.cartera_id = ca.id
       GROUP BY ca.id ORDER BY ca.id`
    )
    .all();
}

module.exports = {
  abonarCapital,
  simularAbono,
  cancelarSoloInteres,
  cancelarTotalmente,
  montoCancelacion,
  cierreCartera,
  registrarPagoInversionista,
  ponerAlDiaInversionista,
  editarPrestamo,
  eliminarPrestamo,
  eliminarCartera,
  ErrorNegocio,
  CAMPOS_CLIENTE,
  TIPOS_GESTION,
  crearCliente,
  actualizarCliente,
  historialCliente,
  crearSolicitud,
  rechazarSolicitud,
  crearPrestamo,
  aprobarSolicitud,
  actualizarPrestamo,
  actualizarTodos,
  saldoPrestamo,
  registrarPago,
  montoHastaCuota,
  pagarCuota,
  registrarGestion,
  cuotasPendientes,
  parteInversionista,
  proyeccion,
  antiguedadCartera,
  resumenCarteras,
};
