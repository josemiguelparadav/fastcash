'use strict';
const express = require('express');
const svc = require('../../lib/servicio');
const fechas = require('../../lib/fechas');
const { MES_RE } = require('./util');

const router = express.Router();

router.get('/', (req, res) => {
  const db = req.app.get('db');
  svc.actualizarTodos(db);
  const hoy = fechas.hoy();
  const mes = hoy.slice(0, 7);
  const uno = (sql, ...a) => db.prepare(sql).get(...a);
  const kpi = {
    clientesActivos: uno("SELECT COUNT(DISTINCT cliente_id) AS n FROM prestamos WHERE estado != 'pagado'").n,
    creditosActivos: uno("SELECT COUNT(*) AS n FROM prestamos WHERE estado != 'pagado'").n,
    enMora: uno("SELECT COUNT(*) AS n FROM prestamos WHERE estado = 'en_mora'").n,
    pendientes: uno("SELECT COUNT(*) AS n FROM solicitudes WHERE estado = 'pendiente'").n,
    colocado: uno('SELECT COALESCE(SUM(monto_cents),0) AS s FROM prestamos').s,
    capitalPendiente: uno("SELECT COALESCE(SUM(c.capital_cents),0) AS s FROM cuotas c WHERE c.estado != 'pagada'").s,
    porCobrar: uno('SELECT COALESCE(SUM(monto_cents - pagado_cents + mora_cents - mora_pagada_cents),0) AS s FROM cuotas').s,
    vencido: uno("SELECT COALESCE(SUM(monto_cents - pagado_cents + mora_cents - mora_pagada_cents),0) AS s FROM cuotas WHERE estado != 'pagada' AND fecha_vencimiento < ?", hoy).s,
    esperadoMes: uno('SELECT COALESCE(SUM(monto_cents),0) AS s FROM cuotas WHERE substr(fecha_vencimiento,1,7) = ?', mes).s,
    cobradoMes: uno('SELECT COALESCE(SUM(monto_cents),0) AS s FROM pagos WHERE substr(fecha,1,7) = ?', mes).s,
  };
  kpi.avanceMes = kpi.esperadoMes ? Math.min(100, Math.round((kpi.cobradoMes / kpi.esperadoMes) * 100)) : 0;
  const vencidas = svc.cuotasPendientes(db, { hasta: fechas.sumarDias(hoy, -1) });
  const proximas = svc.cuotasPendientes(db, { desde: hoy, hasta: fechas.sumarDias(hoy, 10) });
  const proy = svc.proyeccion(db, { desde: hoy, meses: 6 });
  res.render('admin/panel', {
    titulo: 'Panel', kpi, hoy, vencidas, proximas, proy,
    antiguedad: svc.antiguedadCartera(db, hoy), carteras: svc.resumenCarteras(db),
  });
});

router.get('/proyeccion', (req, res) => {
  const db = req.app.get('db');
  svc.actualizarTodos(db);
  const hoy = fechas.hoy();
  const carteras = db.prepare('SELECT id, nombre, inversionista FROM carteras ORDER BY id').all();
  const carteraId = carteras.some((c) => c.id === Number(req.query.cartera)) ? Number(req.query.cartera) : null;
  const meses = [6, 12, 18, 24].includes(Number(req.query.meses)) ? Number(req.query.meses) : 12;
  // Por defecto empieza en el mes del primer desembolso para ver también lo ya cobrado.
  const primero = db.prepare('SELECT MIN(fecha_primera_cuota) AS f FROM prestamos').get().f;
  const desde = MES_RE.test(req.query.desde || '') ? req.query.desde + '-01' : primero && primero < hoy ? primero : hoy;
  const filas = svc.proyeccion(db, { desde, meses, carteraId });
  const tot = filas.reduce((t, f) => {
    for (const k of ['esperado', 'capital', 'interes', 'inversionista', 'margen', 'cobrado', 'pendiente']) t[k] += f[k];
    return t;
  }, { esperado: 0, capital: 0, interes: 0, inversionista: 0, margen: 0, cobrado: 0, pendiente: 0 });
  // Por institución (empleador): de dónde viene el riesgo.
  const instituciones = db
    .prepare(
      `SELECT COALESCE(NULLIF(cl.institucion,''),'Sin institución') AS institucion, COUNT(DISTINCT p.id) AS creditos,
         COALESCE(SUM(c.monto_cents - c.pagado_cents),0) AS por_cobrar,
         COALESCE(SUM(CASE WHEN c.estado != 'pagada' AND c.fecha_vencimiento < ? THEN c.monto_cents - c.pagado_cents ELSE 0 END),0) AS vencido
       FROM prestamos p JOIN clientes cl ON cl.id = p.cliente_id JOIN cuotas c ON c.prestamo_id = p.id
       ${carteraId ? 'WHERE p.cartera_id = ?' : ''}
       GROUP BY 1 ORDER BY por_cobrar DESC`
    )
    .all(hoy, ...(carteraId ? [carteraId] : []));
  res.render('admin/proyeccion', { titulo: 'Proyección', filas, tot, carteras, carteraId, meses, hoy, desde: desde.slice(0, 7), instituciones });
});

module.exports = router;
