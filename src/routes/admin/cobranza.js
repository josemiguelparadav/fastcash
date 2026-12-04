'use strict';
// CRM de cobranza: listas de cobro, contacto por WhatsApp/llamada/correo, gestiones y calendario.
const express = require('express');
const svc = require('../../lib/servicio');
const fechas = require('../../lib/fechas');
const contacto = require('../../lib/contacto');
const { leerConfig } = require('../../db');
const { flash, aCentavos } = require('../../middleware/auth');
const { MES_RE, FECHA_RE, manejar, volverSeguro, fecha, texto } = require('./util');

const router = express.Router();
const VISTAS = { vencidas: 'Vencidas', hoy: 'Hoy', semana: 'Próximos 7 días', mes: 'Este mes', promesas: 'Promesas de pago' };

router.get('/cobranza', (req, res) => {
  const db = req.app.get('db');
  svc.actualizarTodos(db);
  const hoy = fechas.hoy();
  const vista = VISTAS[req.query.vista] ? req.query.vista : 'vencidas';
  const rangos = {
    vencidas: { hasta: fechas.sumarDias(hoy, -1) },
    hoy: { desde: hoy, hasta: hoy },
    semana: { desde: hoy, hasta: fechas.sumarDias(hoy, 7) },
    mes: { desde: hoy.slice(0, 8) + '01', hasta: fechas.sumarDias(fechas.sumarMeses(hoy.slice(0, 8) + '01', 1), -1) },
    promesas: {},
  };
  let filas = svc.cuotasPendientes(db, rangos[vista]);
  if (vista === 'promesas') filas = filas.filter((f) => f.promesa && f.promesa >= fechas.sumarDias(hoy, -30));
  // En "vencidas", una sola fila por crédito (la cuota más antigua) con el total vencido.
  if (vista === 'vencidas') {
    const porPrestamo = new Map();
    for (const f of filas) {
      const x = porPrestamo.get(f.prestamo_id);
      if (x) { x.vencido_cents += f.pendiente_cents; x.cuotas_vencidas++; } else porPrestamo.set(f.prestamo_id, { ...f, vencido_cents: f.pendiente_cents, cuotas_vencidas: 1 });
    }
    filas = [...porPrestamo.values()];
  }
  const conteos = {
    vencidas: new Set(svc.cuotasPendientes(db, rangos.vencidas).map((f) => f.prestamo_id)).size,
    hoy: svc.cuotasPendientes(db, rangos.hoy).length,
    semana: svc.cuotasPendientes(db, rangos.semana).length,
  };
  const total = filas.reduce((t, f) => t + (f.vencido_cents ?? f.pendiente_cents), 0);
  res.render('admin/cobranza', { titulo: 'Cobranza', filas, vista, VISTAS, conteos, total, hoy, volver: req.originalUrl });
});

/** Registra el contacto en el CRM y abre WhatsApp / llamada / correo con el mensaje listo. */
router.get('/contactar', (req, res) => {
  const db = req.app.get('db');
  const config = leerConfig(db);
  const canal = ['whatsapp', 'llamada', 'email'].includes(req.query.canal) ? req.query.canal : null;
  const cl = db.prepare('SELECT * FROM clientes WHERE id = ?').get(Number(req.query.cliente));
  if (!canal || !cl) return res.status(400).render('error', { titulo: 'Contacto inválido', mensaje: 'Faltan datos del cliente o del canal.' });
  const cuota = req.query.cuota
    ? db.prepare('SELECT c.*, p.plazo FROM cuotas c JOIN prestamos p ON p.id = c.prestamo_id WHERE c.id = ? AND p.cliente_id = ?').get(Number(req.query.cuota), cl.id)
    : null;
  const mensaje = res.locals.mensajeCobro(cl, cuota);
  const destino =
    canal === 'whatsapp' ? contacto.enlaceWhatsApp(cl.telefono, mensaje, config.codigo_pais)
      : canal === 'llamada' ? contacto.enlaceLlamada(cl.telefono, config.codigo_pais)
        : contacto.enlaceCorreo(cl.email, `${config.razon_social || config.nombre_empresa}: recordatorio de pago`, mensaje);
  if (!destino) {
    flash(req, 'error', canal === 'email' ? 'El cliente no tiene un correo válido.' : 'El cliente no tiene un teléfono válido.');
    return res.redirect(`/admin/clientes/${cl.id}`);
  }
  svc.registrarGestion(db, {
    clienteId: cl.id, prestamoId: cuota?.prestamo_id, cuotaId: cuota?.id, tipo: canal,
    nota: canal === 'llamada' ? 'Llamada iniciada desde el panel' : `Mensaje enviado: ${mensaje}`.slice(0, 1000), usuarioId: req.session.usuario.id,
  });
  res.redirect(destino);
});

router.post('/gestiones', (req, res) => {
  const db = req.app.get('db');
  const b = req.body;
  const volver = volverSeguro(b.volver, `/admin/clientes/${Number(b.cliente_id)}`);
  manejar(req, res, volver, () => {
    const monto = b.monto_promesa ? aCentavos(b.monto_promesa) : null;
    if (Number.isNaN(monto)) throw new svc.ErrorNegocio('Monto de la promesa inválido');
    svc.registrarGestion(db, {
      clienteId: Number(b.cliente_id), prestamoId: Number(b.prestamo_id) || null, cuotaId: Number(b.cuota_id) || null,
      tipo: b.tipo, resultado: texto(b.resultado, 100), nota: texto(b.nota, 1000), fechaPromesa: fecha(b.fecha_promesa),
      montoPromesaCents: monto, usuarioId: req.session.usuario.id,
    });
    flash(req, 'ok', 'Gestión registrada.');
    res.redirect(volver);
  });
});

// ---------------------------------------------------------------- Calendario
router.get('/calendario', (req, res) => {
  const db = req.app.get('db');
  svc.actualizarTodos(db);
  const hoy = fechas.hoy();
  const mes = MES_RE.test(req.query.mes || '') ? req.query.mes : hoy.slice(0, 7);
  const primero = `${mes}-01`;
  const ultimo = fechas.sumarDias(fechas.sumarMeses(primero, 1), -1);
  const todas = db
    .prepare(
      `SELECT c.fecha_vencimiento AS f, COUNT(*) AS n, SUM(c.monto_cents) AS total,
         SUM(c.monto_cents - c.pagado_cents + c.mora_cents - c.mora_pagada_cents) AS pendiente,
         SUM(CASE WHEN c.estado = 'pagada' THEN 1 ELSE 0 END) AS pagadas
       FROM cuotas c WHERE c.fecha_vencimiento BETWEEN ? AND ? GROUP BY c.fecha_vencimiento`
    )
    .all(primero, ultimo);
  const porDia = Object.fromEntries(todas.map((d) => [d.f, d]));
  // Cuadrícula de lunes a domingo
  const inicioSemana = (fechas.parse(primero).getUTCDay() + 6) % 7;
  const celdas = [];
  for (let i = 0; i < inicioSemana; i++) celdas.push(null);
  for (let f = primero; f <= ultimo; f = fechas.sumarDias(f, 1)) celdas.push({ f, dia: Number(f.slice(8)), ...(porDia[f] || {}) });
  while (celdas.length % 7) celdas.push(null);
  const dia = FECHA_RE.test(req.query.dia || '') ? req.query.dia : porDia[hoy] ? hoy : null;
  const detalle = dia
    ? db
      .prepare(
        `SELECT c.*, c.monto_cents - c.pagado_cents + c.mora_cents - c.mora_pagada_cents AS pendiente_cents, p.plazo, p.id AS prestamo_id,
           cl.id AS cliente_id, cl.nombre, cl.telefono, cl.email, cl.institucion, ca.nombre AS cartera
         FROM cuotas c JOIN prestamos p ON p.id = c.prestamo_id JOIN clientes cl ON cl.id = p.cliente_id LEFT JOIN carteras ca ON ca.id = p.cartera_id
         WHERE c.fecha_vencimiento = ? ORDER BY c.estado = 'pagada', cl.nombre`
      )
      .all(dia)
    : [];
  const resumen = todas.reduce((t, d) => ({ total: t.total + d.total, pendiente: t.pendiente + d.pendiente, n: t.n + d.n }), { total: 0, pendiente: 0, n: 0 });
  res.render('admin/calendario', {
    titulo: 'Calendario de cobros', mes, celdas, dia, detalle, hoy, resumen,
    mesAnterior: fechas.sumarMeses(primero, -1).slice(0, 7), mesSiguiente: fechas.sumarMeses(primero, 1).slice(0, 7),
    volver: req.originalUrl,
  });
});

/** Exporta los cobros pendientes como calendario .ics (Google Calendar, iPhone, Outlook) con alarmas. */
router.get('/calendario.ics', (req, res) => {
  const db = req.app.get('db');
  const config = leerConfig(db);
  const desde = fechas.sumarDias(fechas.hoy(), -60);
  const filas = svc.cuotasPendientes(db, { desde });
  const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const plano = (f) => f.replace(/-/g, '');
  const sello = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const ev = filas.map((f) => [
    'BEGIN:VEVENT',
    `UID:cuota-${f.id}@fastcash`,
    `DTSTAMP:${sello}`,
    `DTSTART;VALUE=DATE:${plano(f.fecha_vencimiento)}`,
    `DTEND;VALUE=DATE:${plano(fechas.sumarDias(f.fecha_vencimiento, 1))}`,
    `SUMMARY:${esc(`Cobro: ${f.nombre} · cuota ${f.numero}/${f.plazo} · ${config.moneda} ${(f.pendiente_cents / 100).toFixed(2)}`)}`,
    `DESCRIPTION:${esc(`Tel: ${f.telefono || '—'}\nInstitución: ${f.institucion || '—'}\nCartera: ${f.cartera || '—'}`)}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P1D', `DESCRIPTION:${esc(`Mañana cobrar a ${f.nombre}`)}`, 'END:VALARM',
    'END:VEVENT',
  ].join('\r\n'));
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//FastCash//Cobranza//ES', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${esc(`Cobros ${config.nombre_empresa}`)}`, ...ev, 'END:VCALENDAR'].join('\r\n');
  res.set('Content-Type', 'text/calendar; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="cobros.ics"');
  res.send(ics);
});

module.exports = router;
