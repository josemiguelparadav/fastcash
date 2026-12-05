'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { abrir, guardarConfig } = require('../src/db');
const { calcularCuota, generarPlan, cuotasParaMeses, primeraCuotaPorDefecto } = require('../src/lib/amortizacion');
const { evaluar } = require('../src/lib/scoring');
const contacto = require('../src/lib/contacto');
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

test('sistema plano: coincide con los recibos reales (10 % mensual sobre el capital)', () => {
  // [monto, meses, cuota esperada] tomados de la planilla de la cartera
  for (const [monto, n, cuota] of [[4000, 4, 1400], [5000, 5, 1500], [6000, 5, 1800], [10000, 5, 3000], [5000, 4, 1750]]) {
    const { plan, cuotaCents, totalCents } = generarPlan({ sistema: 'plano', montoCents: monto * 100, tasa: 10, numeroCuotas: n, frecuencia: 'mensual', fechaPrimeraCuota: '2026-11-01' });
    assert.equal(cuotaCents, cuota * 100, `${monto} a ${n} meses`);
    assert.equal(totalCents, cuota * n * 100);
    assert.equal(plan.reduce((s, c) => s + c.capital_cents, 0), monto * 100);
    assert.deepEqual(plan.map((c) => c.fecha_vencimiento).slice(0, 4), ['2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01']);
  }
  assert.equal(calcularCuota(400_000, 10, 4, 'mensual', 'plano'), 140_000);
});

test('primera cuota por defecto: día 1 del mes siguiente al desembolso', () => {
  assert.equal(primeraCuotaPorDefecto('2026-10-09', 'mensual', 1), '2026-11-01');
  assert.equal(primeraCuotaPorDefecto('2026-12-20', 'mensual', 5), '2027-01-05');
  assert.equal(primeraCuotaPorDefecto('2026-10-09', 'semanal'), '2026-10-16');
});

test('sistema francés: cuota conocida y cierre en cero', () => {
  assert.equal(calcularCuota(1_000_000, 12, 12, 'mensual'), 88_849);
  for (const frecuencia of ['semanal', 'quincenal', 'mensual']) {
    const n = cuotasParaMeses(6, frecuencia);
    const { plan } = generarPlan({ montoCents: 523_417, tasa: 48, numeroCuotas: n, frecuencia, fechaPrimeraCuota: '2026-03-01' });
    assert.equal(plan.reduce((s, c) => s + c.capital_cents, 0), 523_417);
    assert.equal(plan.at(-1).saldo_cents, 0);
  }
});

test('scoring: buen perfil se aprueba; cuota mayor al disponible o mora se rechaza', () => {
  const base = { monto_cents: 500_000, plazo: 12, frecuencia: 'mensual', ingreso_mensual_cents: 800_000, gastos_mensuales_cents: 300_000, deudas_mensuales_cents: 0, tipo_empleo: 'dependiente', antiguedad_meses: 36 };
  assert.equal(evaluar(base, SIN_HISTORIAL, CONFIG).recomendacion, 'aprobar');
  assert.equal(evaluar({ ...base, monto_cents: 3_000_000, plazo: 6, ingreso_mensual_cents: 400_000 }, SIN_HISTORIAL, CONFIG).recomendacion, 'rechazar');
  assert.equal(evaluar(base, { ...SIN_HISTORIAL, tieneMoraActiva: true }, CONFIG).recomendacion, 'rechazar');
  const plano = evaluar(base, SIN_HISTORIAL, { ...CONFIG, sistema: 'plano', tasa_mensual: 10 });
  assert.equal(plano.sistema, 'plano');
  assert.equal(plano.cuotaEstimadaCents, Math.round(500_000 / 12) + 50_000);
});

test('contacto: enlaces de WhatsApp, llamada y correo', () => {
  assert.equal(contacto.telefonoInternacional('700 12 345'), '59170012345');
  assert.equal(contacto.telefonoInternacional('+591 71234567'), '59171234567');
  assert.equal(contacto.telefonoInternacional(''), null);
  assert.equal(contacto.enlaceWhatsApp('70012345', 'Hola Ana'), 'https://wa.me/59170012345?text=Hola%20Ana');
  assert.equal(contacto.enlaceLlamada('70012345'), 'tel:+59170012345');
  assert.equal(contacto.enlaceCorreo('a@b.com', 'Cuota', 'Hola'), 'mailto:a@b.com?subject=Cuota&body=Hola');
  assert.equal(contacto.enlaceCorreo('no-es-correo'), null);
  assert.equal(contacto.rellenar('Hola {nombre}, debe {monto}', { nombre: 'Ana', monto: 'Bs 10' }), 'Hola Ana, debe Bs 10');
});

function escenario() {
  const db = abrir(':memory:');
  guardarConfig(db, { tasa_mora_diaria: 0.1 });
  const adminId = Number(db.prepare("INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES ('Admin', 'adm@x.com', 'x', 'admin')").run().lastInsertRowid);
  const clienteId = svc.crearCliente(db, { nombre: 'Octavio Prueba', ci: '1111111', telefono: '70000000', institucion: 'UAGRM' });
  const carteraId = Number(db.prepare("INSERT INTO carteras (nombre, inversionista, rendimiento_mensual) VALUES ('Cartera 2', 'Inversionista A', 5)").run().lastInsertRowid);
  const prestamoId = svc.crearPrestamo(db, { clienteId, carteraId, sistema: 'plano', montoCents: 400_000, tasa: 10, plazo: 4, frecuencia: 'mensual', fechaDesembolso: '2026-10-09' });
  return { db, adminId, clienteId, carteraId, prestamoId };
}

test('crédito directo: cronograma desde el día 1 del mes siguiente, CI único', () => {
  const { db, prestamoId } = escenario();
  const cuotas = db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? ORDER BY numero').all(prestamoId);
  assert.deepEqual(cuotas.map((c) => [c.fecha_vencimiento, c.monto_cents]), [
    ['2026-11-01', 140_000], ['2026-12-01', 140_000], ['2027-01-01', 140_000], ['2027-02-01', 140_000],
  ]);
  assert.throws(() => svc.crearCliente(db, { nombre: 'Otro', ci: '1111111' }), svc.ErrorNegocio);
});

test('solicitud aprobada usa el sistema configurado', () => {
  const { db, clienteId, adminId } = escenario();
  const { id } = svc.crearSolicitud(db, clienteId, { monto_cents: 300_000, plazo: 3, frecuencia: 'mensual', ingreso_mensual_cents: 800_000, gastos_mensuales_cents: 200_000, tipo_empleo: 'dependiente', antiguedad_meses: 24 });
  const pid = svc.aprobarSolicitud(db, id, adminId, { tasa: 10, fechaDesembolso: '2026-01-10' });
  const p = db.prepare('SELECT * FROM prestamos WHERE id = ?').get(pid);
  assert.equal(p.sistema, 'plano');
  assert.equal(p.cuota_cents, 130_000);
  assert.throws(() => svc.aprobarSolicitud(db, id, adminId, { tasa: 10 }), svc.ErrorNegocio);
});

test('pagos: botón "pagar cuota" salda esa cuota y las anteriores; pagos parciales', () => {
  const { db, prestamoId } = escenario();
  const c = db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? ORDER BY numero').all(prestamoId);
  svc.registrarPago(db, prestamoId, { montoCents: 50_000, fecha: '2026-10-20' });
  assert.equal(db.prepare('SELECT estado FROM cuotas WHERE id = ?').get(c[0].id).estado, 'parcial');
  const m = svc.pagarCuota(db, c[1].id, { fecha: '2026-10-25' });
  assert.equal(m.montoCents, 280_000 - 50_000);
  assert.deepEqual(db.prepare('SELECT estado FROM cuotas WHERE prestamo_id = ? ORDER BY numero').all(prestamoId).map((x) => x.estado), ['pagada', 'pagada', 'pendiente', 'pendiente']);
  assert.throws(() => svc.pagarCuota(db, c[0].id, { fecha: '2026-10-25' }), svc.ErrorNegocio);
  svc.pagarCuota(db, c[3].id, { fecha: '2026-10-26' });
  assert.equal(db.prepare('SELECT estado FROM prestamos WHERE id = ?').get(prestamoId).estado, 'pagado');
});

test('mora: cuota vencida genera recargo y el pago cubre primero la mora', () => {
  const { db, prestamoId, clienteId } = escenario();
  assert.equal(svc.actualizarPrestamo(db, prestamoId, '2026-11-11'), 'en_mora');
  const c1 = db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? AND numero = 1').get(prestamoId);
  assert.equal(c1.mora_cents, Math.round(140_000 * 0.001 * 10));
  svc.registrarPago(db, prestamoId, { montoCents: c1.mora_cents + c1.monto_cents, fecha: '2026-11-11' });
  assert.equal(db.prepare('SELECT estado FROM cuotas WHERE id = ?').get(c1.id).estado, 'pagada');
  assert.equal(svc.historialCliente(db, clienteId).cuotasConAtraso, 1);
});

test('proyección: parte del inversionista = capital + 5 % del monto; margen = resto', () => {
  const { db, carteraId } = escenario();
  const p = svc.proyeccion(db, { desde: '2026-11-01', meses: 4 });
  assert.deepEqual(p.map((f) => f.mes), ['2026-11', '2026-12', '2027-01', '2027-02']);
  // Cuota 1.400 = capital 1.000 + interés 400 → inversionista 1.000 + 200 = 1.200; empresa 200
  assert.equal(p[0].esperado, 140_000);
  assert.equal(p[0].inversionista, 120_000);
  assert.equal(p[0].margen, 20_000);
  const carteras = svc.resumenCarteras(db);
  assert.equal(carteras[0].id, carteraId);
  assert.equal(carteras[0].colocado, 400_000);
  assert.equal(carteras[0].por_cobrar, 560_000);
});

test('cobranza: cuotas pendientes con contacto y gestiones/promesas', () => {
  const { db, clienteId, prestamoId } = escenario();
  const lista = svc.cuotasPendientes(db, { desde: '2026-11-01', hasta: '2026-11-30' });
  assert.equal(lista.length, 1);
  assert.equal(lista[0].telefono, '70000000');
  assert.throws(() => svc.registrarGestion(db, { clienteId, tipo: 'promesa' }), svc.ErrorNegocio);
  svc.registrarGestion(db, { clienteId, prestamoId, tipo: 'promesa', fechaPromesa: '2026-11-05', montoPromesaCents: 140_000 });
  assert.equal(svc.cuotasPendientes(db, { hasta: '2026-11-30' })[0].promesa, '2026-11-05');
  const ag = svc.antiguedadCartera(db, '2026-12-15');
  assert.equal(ag.find((t) => t.nombre === '31–60 días').prestamos, 1);
});

test('cartera inicial: se carga sola desde CARTERA_JSON sin duplicar', () => {
  const { abrir } = require('../src/db');
  const { cargarCarteraInicial } = require('../src/lib/cartera-inicial');
  const db = abrir(':memory:');
  const datos = {
    carteras: [{ clave: 'a', nombre: 'Cartera A', inversionista: 'Inversionista A', rendimiento_mensual: 5 }],
    clientes: [{ nombre: 'Cliente Ficticio', ci: '1112223', telefono: '70012345',
      prestamos: [{ cartera: 'a', monto: 1000, plazo: 2, tasa: 10, sistema: 'plano', fecha_desembolso: '2026-09-01', fecha_primera_cuota: '2026-10-01', cuotas_pagadas: 1 }] }],
  };
  const env = { CARTERA_JSON: Buffer.from(JSON.stringify(datos)).toString('base64'), CARTERA_PATH: '/no/existe.json' };
  const r = cargarCarteraInicial(db, { env, log: () => {} });
  assert.equal(r.clientes, 1);
  assert.equal(r.pagos, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM carteras WHERE nombre = 'Cartera A'").get().n, 1);
  // Segundo arranque con el mismo archivo: no hace nada
  assert.equal(cargarCarteraInicial(db, { env, log: () => {} }), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM clientes').get().n, 1);
});

test('solo interés: cuotas de interés, capital al final y devolución anticipada del capital', () => {
  const { abrir } = require('../src/db');
  const svc = require('../src/lib/servicio');
  const { generarPlan } = require('../src/lib/amortizacion');
  const plan = generarPlan({ sistema: 'interes', montoCents: 600_000, tasa: 10, numeroCuotas: 12, frecuencia: 'mensual', fechaPrimeraCuota: '2026-07-01' });
  assert.equal(plan.plan[0].monto_cents, 60_000);
  assert.equal(plan.plan[11].monto_cents, 660_000);

  const db = abrir(':memory:');
  const cl = svc.crearCliente(db, { nombre: 'Cliente Ficticio' });
  const id = svc.crearPrestamo(db, { clienteId: cl, sistema: 'interes', montoCents: 600_000, tasa: 10, plazo: 12, fechaDesembolso: '2026-06-01', fechaPrimeraCuota: '2026-07-01' });
  const c1 = db.prepare('SELECT id FROM cuotas WHERE prestamo_id = ? AND numero = 2').get(id).id;
  svc.pagarCuota(db, c1, { fecha: '2026-08-01' });
  const total = svc.cancelarSoloInteres(db, id, { fecha: '2026-08-15' });
  assert.equal(total, 660_000); // capital + interés del mes en curso
  assert.equal(db.prepare('SELECT estado FROM prestamos WHERE id = ?').get(id).estado, 'pagado');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cuotas WHERE prestamo_id = ?').get(id).n, 3);
});

test('importar: a un cliente existente le agrega solo los créditos nuevos y pagos parciales', () => {
  const { abrir } = require('../src/db');
  const { importarCartera } = require('../src/lib/importar');
  const db = abrir(':memory:');
  const base = { clientes: [{ nombre: 'Cliente Ficticio', ci: '9990001', prestamos: [{ monto: 1000, plazo: 2, fecha_desembolso: '2026-09-01', fecha_primera_cuota: '2026-10-01' }] }] };
  importarCartera(db, base, {});
  const mas = structuredClone(base);
  mas.clientes[0].prestamos.push({ monto: 500, plazo: 1, fecha_desembolso: '2026-11-01', fecha_primera_cuota: '2026-12-01', pagos: [{ monto: 50, fecha: '2026-11-20' }] });
  const r = importarCartera(db, mas, {});
  assert.equal(r.clientes, 0);
  assert.equal(r.prestamos, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prestamos').get().n, 2);
  assert.equal(db.prepare('SELECT SUM(pagado_cents) AS s FROM cuotas').get().s, 5_000);
});

test('almacén: avisa si en Render la base no está en un disco persistente', () => {
  const { avisoAlmacen, resolverRutas } = require('../src/lib/almacen');
  assert.equal(avisoAlmacen('/tmp/x.db', {}), null); // fuera de Render no avisa
  assert.match(avisoAlmacen('/opt/render/project/src/data/fastcash.db', { RENDER: 'true' }), /BORRA/);
  assert.equal(resolverRutas({ DB_PATH: '/var/data/a.db' }).db, '/var/data/a.db');
});

test('cancelado totalmente: cobra todo o con descuento y cierra el crédito', () => {
  const { abrir } = require('../src/db');
  const svc = require('../src/lib/servicio');
  const db = abrir(':memory:');
  const cl = svc.crearCliente(db, { nombre: 'Cliente Ficticio' });
  const a = svc.crearPrestamo(db, { clienteId: cl, sistema: 'plano', montoCents: 400_000, tasa: 10, plazo: 4, fechaDesembolso: '2026-06-01', fechaPrimeraCuota: '2026-07-01' });
  assert.equal(svc.montoCancelacion(db, a, '2026-06-15'), 560_000);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pagos').get().n, 0); // la simulación no cambia nada
  const r = svc.cancelarTotalmente(db, a, { montoCents: 500_000, fecha: '2026-06-15' });
  assert.equal(r.condonado, 60_000);
  assert.equal(db.prepare('SELECT estado FROM prestamos WHERE id = ?').get(a).estado, 'pagado');
  assert.equal(db.prepare('SELECT SUM(capital_cents) AS s FROM cuotas WHERE prestamo_id = ?').get(a).s, 400_000); // se perdona interés primero

  const b = svc.crearPrestamo(db, { clienteId: cl, sistema: 'interes', montoCents: 600_000, tasa: 10, plazo: 12, fechaDesembolso: '2026-06-01', fechaPrimeraCuota: '2026-07-01' });
  assert.equal(svc.montoCancelacion(db, b, '2026-07-20'), 600_000 + 60_000 + 60_000); // jul vencido + ago en curso + capital
  svc.cancelarTotalmente(db, b, { fecha: '2026-07-20' });
  assert.equal(db.prepare('SELECT estado FROM prestamos WHERE id = ?').get(b).estado, 'pagado');
});

test('cierre mensual del inversionista: corresponde, pagado y por venir', () => {
  const { abrir } = require('../src/db');
  const svc = require('../src/lib/servicio');
  const db = abrir(':memory:');
  const ca = Number(db.prepare("INSERT INTO carteras (nombre, inversionista, rendimiento_mensual) VALUES ('C', 'Inv', 5)").run().lastInsertRowid);
  const cl = svc.crearCliente(db, { nombre: 'Cliente Ficticio' });
  const p = svc.crearPrestamo(db, { clienteId: cl, carteraId: ca, sistema: 'plano', montoCents: 400_000, tasa: 10, plazo: 4, fechaDesembolso: '2026-09-10', fechaPrimeraCuota: '2026-10-01' });
  svc.pagarCuota(db, db.prepare('SELECT id FROM cuotas WHERE prestamo_id = ? AND numero = 2').get(p).id, { fecha: '2026-11-01' });
  svc.registrarPagoInversionista(db, ca, { mes: '2026-10', montoCents: 120_000, fecha: '2026-10-05' });
  const c = svc.cierreCartera(db, ca, '2026-12-05');
  assert.deepEqual(c.meses.map((m) => m.mes), ['2026-10', '2026-11', '2026-12', '2027-01']);
  assert.equal(c.meses[0].inversionista, 120_000); // 1.000 capital + 5% de 4.000
  assert.equal(c.meses[0].estado, 'pagado');
  assert.equal(c.meses[1].estado, 'pendiente');
  assert.equal(c.meses[3].estado, 'por_venir');
  assert.equal(c.totales.pagado, 120_000);
  assert.equal(c.totales.vencido_por_pagar, 240_000);
  assert.equal(c.totales.por_venir, 120_000);
  assert.equal(svc.ponerAlDiaInversionista(db, ca, { hasta: '2026-12' }), 1);
  assert.equal(svc.cierreCartera(db, ca, '2026-12-05').totales.pagado, 240_000);
});

test('abono a capital: baja la cuota o el plazo, se reaplica al editar y suma al inversionista', () => {
  const db = abrir(':memory:');
  const ca = Number(db.prepare("INSERT INTO carteras (nombre, inversionista, rendimiento_mensual) VALUES ('C', 'Inv', 5)").run().lastInsertRowid);
  const cl = svc.crearCliente(db, { nombre: 'Cliente Ficticio' });
  const cuotasDe = (id) => db.prepare("SELECT numero, fecha_vencimiento, capital_cents, interes_cents, monto_cents FROM cuotas WHERE prestamo_id = ? AND estado != 'pagada' ORDER BY numero").all(id);
  const nuevo = () => svc.crearPrestamo(db, { clienteId: cl, carteraId: ca, sistema: 'plano', montoCents: 400_000, tasa: 10, plazo: 4, fechaDesembolso: '2026-09-10', fechaPrimeraCuota: '2026-10-01' });
  const pagarPrimera = (id) => svc.pagarCuota(db, db.prepare('SELECT id FROM cuotas WHERE prestamo_id = ? AND numero = 1').get(id).id, { fecha: '2026-10-01' });

  // Baja la cuota: 3.000 por vencer − 1.000 = 2.000 en las mismas 3 cuotas, interés 10 % sobre 2.000
  const a = nuevo(); pagarPrimera(a);
  const previa = svc.simularAbono(db, a, { montoCents: 100_000, fecha: '2026-10-15' });
  assert.equal(previa.capitalNuevo, 200_000);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pagos WHERE prestamo_id = ?').get(a).n, 1); // la vista previa no guarda
  const r = svc.abonarCapital(db, a, { montoCents: 100_000, fecha: '2026-10-15' });
  assert.deepEqual([r.capitalAntes, r.capitalNuevo, r.cuotas], [300_000, 200_000, 3]);
  let q = cuotasDe(a);
  assert.equal(q.reduce((t, c) => t + c.capital_cents, 0), 200_000);
  assert.ok(q.every((c) => c.interes_cents === 20_000));
  assert.deepEqual(q.map((c) => c.fecha_vencimiento), ['2026-11-01', '2026-12-01', '2027-01-01']);
  assert.equal(db.prepare("SELECT tipo FROM pagos WHERE prestamo_id = ? ORDER BY id DESC").get(a).tipo, 'abono_cuota');

  // Editar el crédito rehace el plan y vuelve a aplicar el abono
  svc.editarPrestamo(db, a, { descripcion: 'editado' });
  assert.deepEqual(cuotasDe(a), q);

  // Baja el plazo: mismo capital por cuota (1.000), termina antes
  const b = nuevo(); pagarPrimera(b);
  const rb = svc.abonarCapital(db, b, { montoCents: 100_000, fecha: '2026-10-15', modo: 'plazo' });
  assert.equal(rb.cuotas, 2);
  q = cuotasDe(b);
  assert.deepEqual(q.map((c) => [c.numero, c.monto_cents]), [[2, 120_000], [3, 120_000]]);

  // No puede superar el capital por vencer; abonar todo deja el crédito cancelado
  assert.throws(() => svc.abonarCapital(db, b, { montoCents: 300_000, fecha: '2026-10-20' }), /supera/);
  svc.abonarCapital(db, b, { montoCents: 200_000, fecha: '2026-10-20' });
  assert.equal(db.prepare('SELECT estado FROM prestamos WHERE id = ?').get(b).estado, 'pagado');

  // Solo interés: el abono baja el interés mensual
  const c = svc.crearPrestamo(db, { clienteId: cl, sistema: 'interes', montoCents: 600_000, tasa: 10, plazo: 12, fechaDesembolso: '2026-06-01', fechaPrimeraCuota: '2026-07-01' });
  svc.abonarCapital(db, c, { montoCents: 200_000, fecha: '2026-06-20' });
  const qc = cuotasDe(c);
  assert.equal(qc[0].monto_cents, 40_000);
  assert.equal(qc.at(-1).capital_cents, 400_000);

  // Cierre del inversionista: el abono de octubre se le entrega ese mes
  const cierre = svc.cierreCartera(db, ca, '2026-12-05');
  const oct = cierre.meses.find((m) => m.mes === '2026-10');
  assert.equal(oct.inversionista, 2 * 120_000 + 100_000 + 100_000 + 200_000);
});
