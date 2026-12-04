'use strict';
// Importa una cartera desde un archivo JSON (por defecto datos/cartera.json, que NO se sube a git).
// Uso: npm run importar [-- ruta/al/archivo.json]
// Es idempotente: los clientes ya existentes (mismo CI, o mismo nombre si no tiene CI) se omiten.
//
// Formato:
// { "configuracion": { "razon_social": "..." },
//   "carteras": [{ "clave", "nombre", "inversionista", "rendimiento_mensual" }],
//   "clientes": [{ "nombre", "ci", "telefono", "email", "institucion", ...campos de la ficha,
//                  "ingreso_liquido": 7407.56,
//                  "documentos": [{ "archivo": "Cliente_5.pdf" (relativo al JSON), "tipo": "expediente", "nota" }],
//                  "prestamos": [{ "cartera": "<clave>", "monto": 4000, "plazo": 4, "tasa": 10, "sistema": "plano",
//                                  "fecha_desembolso", "fecha_primera_cuota", "cuotas_pagadas": 1, "metodo": "efectivo" }] }] }
const fs = require('node:fs');
const path = require('node:path');
const { abrir, transaccion, leerConfig, guardarConfig } = require('../src/db');
const { asegurarAdmin } = require('../src/lib/usuarios');
const svc = require('../src/lib/servicio');
const docs = require('../src/lib/documentos');
const fechas = require('../src/lib/fechas');

const archivo = path.resolve(process.argv[2] || path.join(__dirname, '..', 'datos', 'cartera.json'));
if (!fs.existsSync(archivo)) {
  console.error(`No se encontró ${archivo}`);
  process.exit(1);
}
const base = path.dirname(archivo);
const datos = JSON.parse(fs.readFileSync(archivo, 'utf8'));
const db = abrir(process.env.DB_PATH || path.join(__dirname, '..', 'data', 'fastcash.db'));
asegurarAdmin(db);
const adminId = db.prepare("SELECT id FROM usuarios WHERE rol = 'admin' ORDER BY id LIMIT 1").get().id;
if (datos.configuracion) guardarConfig(db, datos.configuracion);
const config = leerConfig(db);
const hoy = fechas.hoy();

const carteras = {};
for (const c of datos.carteras || []) {
  const existe = db.prepare('SELECT id FROM carteras WHERE nombre = ?').get(c.nombre);
  carteras[c.clave || c.nombre] = existe
    ? existe.id
    : Number(db.prepare('INSERT INTO carteras (nombre, inversionista, rendimiento_mensual, notas) VALUES (?, ?, ?, ?)')
      .run(c.nombre, c.inversionista || null, c.rendimiento_mensual ?? config.rendimiento_inversionista, c.notas || null).lastInsertRowid);
}

const r = { clientes: 0, omitidos: 0, prestamos: 0, pagos: 0, documentos: 0 };
for (const c of datos.clientes || []) {
  const ya = c.ci
    ? db.prepare('SELECT id FROM clientes WHERE ci = ?').get(String(c.ci))
    : db.prepare('SELECT id FROM clientes WHERE ci IS NULL AND lower(nombre) = lower(?)').get(c.nombre);
  if (ya) { r.omitidos++; continue; }
  transaccion(db, () => {
    const ficha = Object.fromEntries(svc.CAMPOS_CLIENTE.map((k) => [k, c[k] ?? null]));
    if (c.ingreso_liquido != null) ficha.ingreso_liquido_cents = Math.round(c.ingreso_liquido * 100);
    if (ficha.ci) ficha.ci = String(ficha.ci);
    const clienteId = svc.crearCliente(db, ficha);
    r.clientes++;
    for (const p of c.prestamos || []) {
      const pid = svc.crearPrestamo(db, {
        clienteId, carteraId: carteras[p.cartera] || null, sistema: p.sistema || config.sistema, montoCents: Math.round(p.monto * 100),
        tasa: p.tasa ?? config.tasa_mensual, plazo: p.plazo, frecuencia: p.frecuencia || 'mensual', fechaDesembolso: p.fecha_desembolso,
        fechaPrimeraCuota: p.fecha_primera_cuota, descripcion: p.descripcion || 'Artículos femeninos', numeroRecibo: p.numero_recibo || null,
      });
      r.prestamos++;
      const pagar = db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? AND numero <= ? ORDER BY numero').all(pid, p.cuotas_pagadas || 0);
      for (const q of pagar) {
        svc.pagarCuota(db, q.id, { fecha: q.fecha_vencimiento <= hoy ? q.fecha_vencimiento : hoy, metodo: p.metodo || 'efectivo', referencia: 'Importado de la planilla', registradoPor: adminId });
        r.pagos++;
      }
    }
    for (const d of c.documentos || []) {
      const origen = path.resolve(base, d.archivo);
      if (!fs.existsSync(origen)) { console.warn(`  ! falta el archivo ${d.archivo} (${c.nombre})`); continue; }
      docs.importarArchivo(db, origen, { clienteId, tipo: d.tipo || 'expediente', nota: d.nota || null, subidoPor: adminId });
      r.documentos++;
    }
  });
}
svc.actualizarTodos(db);
console.log(`Importación lista: ${r.clientes} clientes nuevos (${r.omitidos} ya existían), ${r.prestamos} créditos, ${r.pagos} cuotas marcadas como pagadas, ${r.documentos} documentos.`);
