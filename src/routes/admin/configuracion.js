'use strict';
const express = require('express');
const { leerConfig, guardarConfig, CLAVES_NUMERICAS } = require('../../db');
const { flash } = require('../../middleware/auth');

const router = express.Router();

router.get('/', (req, res) => res.render('admin/configuracion', { titulo: 'Configuración', errores: [] }));

router.post('/', (req, res) => {
  const db = req.app.get('db');
  const b = req.body;
  const errores = [];
  const valores = {
    nombre_empresa: String(b.nombre_empresa || '').trim().slice(0, 60),
    razon_social: String(b.razon_social || '').trim().slice(0, 80),
    moneda: String(b.moneda || '').trim().slice(0, 5),
    sistema: b.sistema === 'frances' ? 'frances' : 'plano',
    codigo_pais: String(b.codigo_pais || '').replace(/\D/g, '').slice(0, 4),
    plantilla_recordatorio: String(b.plantilla_recordatorio || '').trim().slice(0, 600),
    plantilla_mora: String(b.plantilla_mora || '').trim().slice(0, 600),
  };
  for (const k of CLAVES_NUMERICAS) {
    const v = Number(String(b[k]).replace(',', '.'));
    if (!(v >= 0) || !Number.isFinite(v)) errores.push(`Valor inválido en "${k}".`);
    valores[k] = v;
  }
  if (!valores.nombre_empresa) errores.push('El nombre de la empresa es obligatorio.');
  if (!valores.moneda) errores.push('La moneda es obligatoria.');
  if (!valores.codigo_pais) errores.push('El código de país es obligatorio (Bolivia: 591).');
  if (valores.monto_minimo >= valores.monto_maximo) errores.push('El monto mínimo debe ser menor que el máximo.');
  if (!Number.isInteger(valores.plazo_maximo_meses) || valores.plazo_maximo_meses < 1) errores.push('El plazo máximo debe ser un entero mayor a 0.');
  if (!Number.isInteger(valores.dia_pago) || valores.dia_pago < 1 || valores.dia_pago > 28) errores.push('El día de pago debe estar entre 1 y 28.');
  if (errores.length) return res.status(400).render('admin/configuracion', { titulo: 'Configuración', errores, config: { ...leerConfig(db), ...valores } });
  guardarConfig(db, valores);
  flash(req, 'ok', 'Configuración guardada.');
  res.redirect('/admin/configuracion');
});

// Respaldo: descarga una copia completa de la base (clientes, créditos, pagos, usuarios).
router.get('/respaldo', (req, res) => {
  const os = require('node:os');
  const fs = require('node:fs');
  const path = require('node:path');
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fc-resp-')), 'fastcash.db');
  req.app.get('db').exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  const nombre = `fastcash-respaldo-${new Date().toISOString().slice(0, 10)}.db`;
  res.download(tmp, nombre, () => fs.rmSync(path.dirname(tmp), { recursive: true, force: true }));
});

module.exports = router;
