'use strict';
// Importa una cartera desde un archivo JSON (por defecto datos/cartera.json, que NO se sube a git).
// Lo usan `npm run importar` y la pantalla Admin → Importar cartera.
// Es idempotente: no duplica clientes (mismo CI o nombre) ni créditos (mismo monto y primera cuota).
//
// Formato:
// { "configuracion": { "razon_social": "..." },
//   "carteras": [{ "clave", "nombre", "inversionista", "rendimiento_mensual" }],
//   "clientes": [{ "nombre", "ci", "telefono", "email", "institucion", ...campos de la ficha,
//                  "ingreso_liquido": 7407.56,
//                  "documentos": [{ "archivo": "Cliente_5.pdf" (relativo al JSON), "tipo": "expediente", "nota" }],
//                  "prestamos": [{ "cartera": "<clave>", "monto": 4000, "plazo": 4, "tasa": 10, "sistema": "plano",
//                                  "fecha_desembolso", "fecha_primera_cuota", "cuotas_pagadas": 1, "metodo": "efectivo",
//                                  "pagos": [{ "monto": 450, "fecha": "2026-11-22" }] }] }] }
// sistema: "plano", "interes" (solo interés, capital al final) o "frances".
// Si el cliente ya existe (mismo CI o nombre) se le agregan solo los créditos que no tiene.
const fs = require('node:fs');
const path = require('node:path');
const { transaccion, leerConfig, guardarConfig } = require('../db');
const svc = require('./servicio');
const docs = require('./documentos');
const fechas = require('./fechas');

/**
 * @param datos objeto con el formato de arriba
 * @param buscarArchivo (nombre) => ruta absoluta del archivo o null
 */
function importarCartera(db, datos, { adminId, buscarArchivo, avisar = () => {} }) {
  if (!datos || !Array.isArray(datos.clientes)) throw new svc.ErrorNegocio('El archivo no tiene la lista "clientes"');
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

  const r = { clientes: 0, omitidos: 0, prestamos: 0, corregidos: 0, pagos: 0, documentos: 0, faltantes: 0 };
  for (const c of datos.clientes || []) {
    const ya = c.ci
      ? db.prepare('SELECT id FROM clientes WHERE ci = ?').get(String(c.ci))
      : db.prepare('SELECT id FROM clientes WHERE lower(nombre) = lower(?)').get(c.nombre);
    transaccion(db, () => {
      let clienteId;
      if (ya) {
        // Cliente ya cargado: no se toca su ficha, pero se agregan los créditos que todavía no tiene.
        clienteId = ya.id;
        r.omitidos++;
      } else {
        const ficha = Object.fromEntries(svc.CAMPOS_CLIENTE.map((k) => [k, c[k] ?? null]));
        if (c.ingreso_liquido != null) ficha.ingreso_liquido_cents = Math.round(c.ingreso_liquido * 100);
        if (ficha.ci) ficha.ci = String(ficha.ci);
        clienteId = svc.crearCliente(db, ficha);
        r.clientes++;
      }
      // Emparejar los créditos del archivo con los que el cliente ya tiene, para no duplicar:
      //  1) mismo monto y misma primera cuota → ya está;
      //  2) mismo monto y primera cuota igual a alguna de "antes" (objeto o lista) → se corrigen sus fechas (pagos intactos);
      //  3) mismo monto (editado a mano en la app) → se respeta tal como está.
      const existentes = db.prepare('SELECT * FROM prestamos WHERE cliente_id = ? ORDER BY id').all(clienteId);
      const usados = new Set();
      const tomar = (f) => { const e = existentes.find((x) => !usados.has(x.id) && f(x)); if (e) usados.add(e.id); return e; };
      const lista = (c.prestamos || []).map((p) => ({ p, montoCents: Math.round(p.monto * 100) }));
      const nuevos = lista.filter(({ p, montoCents }) => !tomar((x) => x.monto_cents === montoCents && x.fecha_primera_cuota === p.fecha_primera_cuota));
      const crear = nuevos.filter(({ p, montoCents }) => {
        const antes = [].concat(p.antes || []).map((a) => a.fecha_primera_cuota);
        const viejo = antes.length && tomar((x) => x.monto_cents === montoCents && antes.includes(x.fecha_primera_cuota));
        if (viejo) {
          svc.editarPrestamo(db, viejo.id, { fechaDesembolso: p.fecha_desembolso, fechaPrimeraCuota: p.fecha_primera_cuota });
          r.corregidos++;
          return false;
        }
        return !tomar((x) => x.monto_cents === montoCents);
      });
      for (const { p, montoCents } of crear) {
        const pid = svc.crearPrestamo(db, {
          clienteId, carteraId: carteras[p.cartera] || null, sistema: p.sistema || config.sistema, montoCents,
          tasa: p.tasa ?? config.tasa_mensual, plazo: p.plazo, frecuencia: p.frecuencia || 'mensual', fechaDesembolso: p.fecha_desembolso,
          fechaPrimeraCuota: p.fecha_primera_cuota, descripcion: p.descripcion || 'Artículos femeninos', numeroRecibo: p.numero_recibo || null,
        });
        r.prestamos++;
        const pagar = db.prepare('SELECT * FROM cuotas WHERE prestamo_id = ? AND numero <= ? ORDER BY numero').all(pid, p.cuotas_pagadas || 0);
        for (const q of pagar) {
          svc.pagarCuota(db, q.id, { fecha: q.fecha_vencimiento <= hoy ? q.fecha_vencimiento : hoy, metodo: p.metodo || 'efectivo', referencia: 'Importado de la planilla', registradoPor: adminId });
          r.pagos++;
        }
        // Pagos sueltos (parciales) con su monto: [{ "monto": 450, "fecha": "2026-11-22" }]
        for (const g of p.pagos || []) {
          svc.registrarPago(db, pid, { montoCents: Math.round(g.monto * 100), fecha: g.fecha && g.fecha <= hoy ? g.fecha : hoy, metodo: p.metodo || 'efectivo', referencia: 'Importado de la planilla', registradoPor: adminId });
          r.pagos++;
        }
      }
      // Documentos: para clientes nuevos o que todavía no tienen ninguno (así se pueden subir los PDFs después).
      const tieneDocs = db.prepare('SELECT COUNT(*) AS n FROM documentos WHERE cliente_id = ?').get(clienteId).n > 0;
      for (const d of tieneDocs ? [] : c.documentos || []) {
        const origen = buscarArchivo(d.archivo);
        if (!origen || !fs.existsSync(origen)) { avisar(`Falta el archivo ${d.archivo} (${c.nombre})`); r.faltantes++; continue; }
        docs.importarArchivo(db, origen, { clienteId, tipo: d.tipo || 'expediente', nota: d.nota || null, subidoPor: adminId });
        r.documentos++;
      }
    });
  }
  svc.actualizarTodos(db);
  return r;
}

module.exports = { importarCartera };
