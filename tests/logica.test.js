'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { abrir } = require('../src/db');
const { calcularCuota, generarPlan, cuotasParaMeses } = require('../src/lib/amortizacion');
const { evaluar } = require('../src/lib/scoring');
const fechas = require('../src/lib/fechas');
const svc = require('../src/lib/servicio');

const CONFIG = { tasa_base_anual: 36, recargo_riesgo_medio: 12 };
const SIN_HISTORIAL = { prestamosPagados: 0, cuotasConAtraso: 0, tieneMoraActiva: false, prestamosActivos: 0 };

test('fechas: sumar meses respeta fin de mes', () => {
  assert.equal(fechas.sumarMeses('2026-01-31', 1), '2026-02-28');
  assert.equal(fechas.sumarMeses('2028-01-31', 1), '2028-02-29');
  assert.equal(fechas.sumarMeses('2026-11-15', 2), '2027-01-15');
  assert.equal(fechas.diasEntre('2026-01-01', '2026-01-11'), 10);
});

test('amortización: cuota francesa conocida', () => {
  // 10.000 al 12% anual en 12 cuotas mensuales = 888,49
  assert.equal(calcularCuota(1_000_000, 12, 12, 'mensual'), 88_849);
  assert.equal(calcularCuota(1_200, 0, 12, 'mensual'), 100);
});

test('amortización: el capital suma exactamente el monto y el saldo termina en cero', () => {
  for (const frecuencia of ['semanal', 'quincenal', 'mensual']) {
    const n = cuotasParaMeses(6, frecuencia);
    const { plan } = generarPlan({ montoCents: 523_417, tasaAnual: 48, numeroCuotas: n, frecuencia, fechaInicio: '2026-03-01' });
    assert.equal(plan.length, n);
    assert.equal(plan.reduce((s, c) => s + c.capital_cents, 0), 523_417);
    assert.equal(plan.at(-1).saldo_cents, 0);
  }
  assert.equal(cuotasParaMeses(6, 'semanal'), 26);
  assert.equal(cuotasParaMeses(6, 'quincenal'), 12);
});

test('scoring: buen perfil se aprueba', () => {
  const ev = evaluar(
    { monto_cents: 500_000, plazo: 12, frecuencia: 'mensual', ingreso_mensual_cents: 800_000, gastos_mensuales_cents: 300_000, deudas_mensuales_cents: 0, tipo_empleo: 'dependiente', antiguedad_meses: 36 },
    SIN_HISTORIAL,
    CONFIG
  );
  assert.equal(ev.recomendacion, 'aprobar');
  assert.equal(ev.nivel, 'bajo');
  assert.ok(ev.score >= 70);
  assert.equal(ev.tasaSugerida, 36);
});

test('scoring: cuota mayor al disponible se rechaza', () => {
  const ev = evaluar(
    { monto_cents: 3_000_000, plazo: 6, frecuencia: 'mensual', ingreso_mensual_cents: 400_000, gastos_mensuales_cents: 300_000, deudas_mensuales_cents: 0, tipo_empleo: 'dependiente', antiguedad_meses: 36 },
    SIN_HISTORIAL,
    CONFIG
  );
  assert.equal(ev.recomendacion, 'rechazar');
  assert.ok(ev.alertas.length > 0);
});

test('scoring: mora activa fuerza rechazo', () => {
  const ev = evaluar(
    { monto_cents: 100_000, plazo: 12, frecuencia: 'mensual', ingreso_mensual_cents: 1_000_000, tipo_empleo: 'dependiente', antiguedad_meses: 36 },
    { ...SIN_HISTORIAL, tieneMoraActiva: true },
    CONFIG
  );
  assert.equal(ev.recomendacion, 'rechazar');
});

function nuevoEscenario() {
  const db = abrir(':memory:');
  const cli = db.prepare("INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES ('Ana', 'ana@x.com', 'x', 'cliente')").run();
  const adm = db.prepare("INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES ('Admin', 'adm@x.com', 'x', 'admin')").run();
  const clienteId = Number(cli.lastInsertRowid);
  const adminId = Number(adm.lastInsertRowid);
  const { id } = svc.crearSolicitud(db, clienteId, {
    monto_cents: 300_000, plazo: 3, frecuencia: 'mensual', ingreso_mensual_cents: 800_000,
    gastos_mensuales_cents: 200_000, deudas_mensuales_cents: 0, tipo_empleo: 'dependiente', antiguedad_meses: 24,
  });
  const prestamoId = svc.aprobarSolicitud(db, id, adminId, { tasaAnual: 36, fechaDesembolso: '2026-01-10' });
  return { db, clienteId, adminId, solicitudId: id, prestamoId };
}

test('flujo: aprobar crea préstamo con cuotas y no se puede aprobar dos veces', () => {
  const { db, solicitudId, adminId, prestamoId } = nuevoEscenario();
  const cuotas = db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? ORDER BY numero').all(prestamoId);
  assert.equal(cuotas.length, 3);
  assert.equal(cuotas[0].fecha_vencimiento, '2026-02-10');
  assert.throws(() => svc.aprobarSolicitud(db, solicitudId, adminId, { tasaAnual: 36 }), svc.ErrorNegocio);
});

test('flujo: pagos parciales y totales cancelan el préstamo', () => {
  const { db, prestamoId, adminId } = nuevoEscenario();
  const cuota = db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? AND numero = 1').get(prestamoId);

  svc.registrarPago(db, prestamoId, { montoCents: 50_000, fecha: '2026-02-01', registradoPor: adminId });
  let c1 = db.prepare('SELECT * FROM cuotas WHERE id = ?').get(cuota.id);
  assert.equal(c1.estado, 'parcial');
  assert.equal(c1.pagado_cents, 50_000);

  const saldo = svc.saldoPrestamo(db, prestamoId);
  assert.throws(() => svc.registrarPago(db, prestamoId, { montoCents: saldo.totalCents + 1, fecha: '2026-02-01' }), svc.ErrorNegocio);

  svc.registrarPago(db, prestamoId, { montoCents: saldo.totalCents, fecha: '2026-02-01', registradoPor: adminId });
  assert.equal(db.prepare('SELECT estado FROM prestamos WHERE id = ?').get(prestamoId).estado, 'pagado');
  assert.equal(svc.saldoPrestamo(db, prestamoId).totalCents, 0);
});

test('flujo: cuota vencida genera mora, el pago cubre primero la mora', () => {
  const { db, prestamoId } = nuevoEscenario();
  // Cuota 1 vence 2026-02-10; 10 días después, mora = pendiente × 0,1% × 10
  const estado = svc.actualizarPrestamo(db, prestamoId, '2026-02-20');
  assert.equal(estado, 'en_mora');
  const c1 = db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? AND numero = 1').get(prestamoId);
  assert.equal(c1.mora_cents, Math.round(c1.monto_cents * 0.001 * 10));

  svc.registrarPago(db, prestamoId, { montoCents: c1.mora_cents + c1.monto_cents, fecha: '2026-02-20' });
  const c1b = db.prepare('SELECT * FROM cuotas WHERE id = ?').get(c1.id);
  assert.equal(c1b.estado, 'pagada');
  assert.equal(c1b.mora_pagada_cents, c1.mora_cents);
  assert.equal(db.prepare('SELECT estado FROM prestamos WHERE id = ?').get(prestamoId).estado, 'activo');

  // El historial ahora refleja el atraso
  const h = svc.historialCliente(db, db.prepare('SELECT usuario_id FROM prestamos WHERE id = ?').get(prestamoId).usuario_id);
  assert.equal(h.cuotasConAtraso, 1);
});
