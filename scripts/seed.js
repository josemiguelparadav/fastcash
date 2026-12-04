'use strict';
// Carga datos de demostración: clientes, solicitudes, préstamos con pagos y uno en mora.
// Uso: npm run seed   (usa DB_PATH o data/fastcash.db)
const path = require('node:path');
const { abrir } = require('../src/db');
const { crearUsuario, asegurarAdmin } = require('../src/lib/usuarios');
const { cuotasParaMeses } = require('../src/lib/amortizacion');
const svc = require('../src/lib/servicio');
const fechas = require('../src/lib/fechas');

const db = abrir(process.env.DB_PATH || path.join(__dirname, '..', 'data', 'fastcash.db'));
asegurarAdmin(db);
const adminId = db.prepare("SELECT id FROM usuarios WHERE rol = 'admin' ORDER BY id LIMIT 1").get().id;

if (db.prepare("SELECT COUNT(*) AS n FROM usuarios WHERE rol = 'cliente'").get().n > 0) {
  console.log('Ya existen clientes; no se cargan datos de demostración.');
  process.exit(0);
}

const hoy = fechas.hoy();
const clientes = [
  { nombre: 'María Fernández Rojas', email: 'maria@demo.com', documento: '4589632', telefono: '70012345' },
  { nombre: 'Carlos Gutiérrez Mamani', email: 'carlos@demo.com', documento: '6325874', telefono: '71234567' },
  { nombre: 'Lucía Vargas Quispe', email: 'lucia@demo.com', documento: '7854123', telefono: '72345678' },
  { nombre: 'Jorge Rocha Céspedes', email: 'jorge@demo.com', documento: '5214789', telefono: '73456789' },
].map((c) => ({ ...c, id: crearUsuario(db, { ...c, password: 'cliente123' }) }));

const sol = (c, monto, meses, frecuencia, extra = {}) =>
  svc.crearSolicitud(db, c.id, {
    monto_cents: monto * 100,
    plazo: cuotasParaMeses(meses, frecuencia),
    frecuencia,
    proposito: extra.proposito || 'Capital de trabajo',
    ingreso_mensual_cents: (extra.ingreso || 8000) * 100,
    gastos_mensuales_cents: (extra.gastos || 3000) * 100,
    deudas_mensuales_cents: (extra.deudas || 0) * 100,
    tipo_empleo: extra.empleo || 'dependiente',
    antiguedad_meses: extra.antiguedad ?? 30,
  }).id;

// María: préstamo al día con 2 cuotas pagadas
const s1 = sol(clientes[0], 6000, 6, 'mensual');
const p1 = svc.aprobarSolicitud(db, s1, adminId, { tasaAnual: 36, fechaDesembolso: fechas.sumarMeses(hoy, -2) });
for (const c of db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? AND numero <= 2 ORDER BY numero').all(p1)) {
  svc.registrarPago(db, p1, { montoCents: c.monto_cents, fecha: c.fecha_vencimiento, metodo: 'transferencia', registradoPor: adminId });
}

// Carlos: préstamo quincenal en mora (no pagó las últimas cuotas)
const s2 = sol(clientes[1], 3000, 3, 'quincenal', { proposito: 'Emergencia médica', ingreso: 5000, gastos: 2500, empleo: 'independiente', antiguedad: 14 });
const p2 = svc.aprobarSolicitud(db, s2, adminId, { tasaAnual: 48, fechaDesembolso: fechas.sumarDias(hoy, -50) });
const c21 = db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? AND numero = 1').get(p2);
svc.registrarPago(db, p2, { montoCents: c21.monto_cents, fecha: c21.fecha_vencimiento, metodo: 'efectivo', registradoPor: adminId });

// Lucía: solicitud pendiente con buen perfil
sol(clientes[2], 4000, 12, 'mensual', { ingreso: 9500, gastos: 3500, antiguedad: 48, proposito: 'Estudios' });

// Jorge: solicitud pendiente de riesgo alto
sol(clientes[3], 20000, 6, 'semanal', { ingreso: 4000, gastos: 2800, deudas: 600, empleo: 'informal', antiguedad: 4, proposito: 'Compra de mercadería' });

svc.actualizarTodos(db);
console.log('Datos de demostración cargados.');
console.log('Clientes: maria@demo.com, carlos@demo.com, lucia@demo.com, jorge@demo.com  (contraseña: cliente123)');
