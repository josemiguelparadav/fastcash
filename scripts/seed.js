'use strict';
// Carga datos de DEMOSTRACIÓN ficticios (nombres, CI y teléfonos inventados).
// Para la cartera real usa `npm run importar` con el archivo privado datos/cartera.json (no se sube a git).
// Uso: npm run seed   (usa DB_PATH o data/fastcash.db)
const path = require('node:path');
const { abrir } = require('../src/db');
const { asegurarAdmin, registrarCliente } = require('../src/lib/usuarios');
const svc = require('../src/lib/servicio');
const fechas = require('../src/lib/fechas');

const db = abrir(process.env.DB_PATH || path.join(__dirname, '..', 'data', 'fastcash.db'));
asegurarAdmin(db, { porDefecto: 'admin123' }); // solo para la demo local
const adminId = db.prepare("SELECT id FROM usuarios WHERE rol = 'admin' ORDER BY id LIMIT 1").get().id;

if (db.prepare('SELECT COUNT(*) AS n FROM clientes').get().n > 0) {
  console.log('Ya existen clientes; no se cargan datos de demostración.');
  process.exit(0);
}

const hoy = fechas.hoy();
const primeroDelMes = (delta) => fechas.sumarMeses(hoy.slice(0, 8) + '01', delta);
const cartera = Number(db.prepare("INSERT INTO carteras (nombre, inversionista, rendimiento_mensual) VALUES ('Cartera Demo', 'Inversionista Demo', 5)").run().lastInsertRowid);

const demo = [
  // [nombre, ci, teléfono, institución, monto, cuotas, meses desde el desembolso, cuotas pagadas]
  ['María Demo Rojas', '9000001', '70000001', 'UAGRM', 4000, 4, 2, 2],
  ['Carla Demo Suárez', '9000002', '70000002', 'UAGRM', 6000, 5, 3, 1],
  ['Lucía Demo Vargas', '9000003', '70000003', 'CRE', 5000, 5, 1, 0],
  ['Rosa Demo Méndez', '9000004', '', 'Gobernación', 10000, 5, 2, 1],
  ['Elena Demo Paz', '9000005', '70000005', 'UAGRM', 3000, 3, 0, 0],
];
for (const [nombre, ci, telefono, institucion, monto, n, hace, pagadas] of demo) {
  const clienteId = svc.crearCliente(db, { nombre, ci, telefono: telefono || null, institucion, email: telefono ? `${ci}@demo.local` : null });
  const desembolso = fechas.sumarDias(primeroDelMes(-hace), 7);
  const pid = svc.crearPrestamo(db, { clienteId, carteraId: cartera, sistema: 'plano', montoCents: monto * 100, tasa: 10, plazo: n, frecuencia: 'mensual', fechaDesembolso: desembolso, descripcion: 'Artículos femeninos' });
  for (const c of db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? AND numero <= ? ORDER BY numero').all(pid, pagadas)) {
    svc.pagarCuota(db, c.id, { fecha: c.fecha_vencimiento <= hoy ? c.fecha_vencimiento : hoy, metodo: 'efectivo', registradoPor: adminId });
  }
}

// Cuenta de portal para probar la vista del cliente
const { clienteId } = registrarCliente(db, { nombre: 'Cliente Portal Demo', email: 'cliente@demo.com', password: 'cliente123', documento: '9000099', telefono: '70000099' });
svc.crearSolicitud(db, clienteId, { monto_cents: 400_000, plazo: 4, frecuencia: 'mensual', proposito: 'Artículos', ingreso_mensual_cents: 600_000, gastos_mensuales_cents: 200_000, tipo_empleo: 'dependiente', antiguedad_meses: 36 });

svc.actualizarTodos(db);
console.log('Datos de demostración cargados (ficticios).');
console.log('Portal del cliente: cliente@demo.com / cliente123');
