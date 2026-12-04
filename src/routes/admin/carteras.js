'use strict';
// Carteras de fondeo (inversionistas): cuánto se colocó, cuánto falta cobrar y cuánto toca pagarle cada mes.
const express = require('express');
const svc = require('../../lib/servicio');
const fechas = require('../../lib/fechas');
const { flash } = require('../../middleware/auth');
const { manejar, texto } = require('./util');

const router = express.Router();

router.get('/', (req, res) => {
  const db = req.app.get('db');
  const carteras = svc.resumenCarteras(db);
  const hoy = fechas.hoy();
  for (const c of carteras) {
    c.proyeccion = svc.proyeccion(db, { desde: hoy, meses: 6, carteraId: c.id });
  }
  const sinCartera = db.prepare('SELECT COUNT(*) AS n FROM prestamos WHERE cartera_id IS NULL').get().n;
  res.render('admin/carteras', { titulo: 'Carteras e inversionistas', carteras, sinCartera });
});

function leer(b) {
  const r = Number(String(b.rendimiento_mensual).replace(',', '.'));
  if (!texto(b.nombre, 60)) throw new svc.ErrorNegocio('El nombre de la cartera es obligatorio');
  if (!(r >= 0 && r <= 100)) throw new svc.ErrorNegocio('Rendimiento mensual inválido');
  return [texto(b.nombre, 60), texto(b.inversionista, 80), r, texto(b.notas, 500), b.activa === '0' ? 0 : 1];
}

router.post('/', (req, res) => {
  manejar(req, res, '/admin/carteras', () => {
    req.app.get('db').prepare('INSERT INTO carteras (nombre, inversionista, rendimiento_mensual, notas, activa) VALUES (?, ?, ?, ?, ?)').run(...leer(req.body));
    flash(req, 'ok', 'Cartera creada.');
    res.redirect('/admin/carteras');
  });
});

router.post('/:id', (req, res) => {
  manejar(req, res, '/admin/carteras', () => {
    req.app.get('db').prepare('UPDATE carteras SET nombre = ?, inversionista = ?, rendimiento_mensual = ?, notas = ?, activa = ? WHERE id = ?').run(...leer(req.body), Number(req.params.id));
    flash(req, 'ok', 'Cartera actualizada.');
    res.redirect('/admin/carteras');
  });
});

module.exports = router;
