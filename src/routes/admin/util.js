'use strict';
const { flash } = require('../../middleware/auth');
const svc = require('../../lib/servicio');

const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;
const MES_RE = /^\d{4}-\d{2}$/;

/** Ejecuta fn y convierte los errores de negocio en un aviso + redirección. */
function manejar(req, res, volver, fn) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof svc.ErrorNegocio) {
      flash(req, 'error', e.message);
      return res.redirect(volver);
    }
    throw e;
  }
}

/** Solo permite volver a rutas internas del panel. */
function volverSeguro(valor, porDefecto) {
  const v = String(valor || '');
  return v.startsWith('/admin') && !v.startsWith('//') ? v : porDefecto;
}

const fecha = (v) => (FECHA_RE.test(v || '') ? v : null);
const texto = (v, max = 200) => {
  const s = String(v ?? '').trim().slice(0, max);
  return s || null;
};

module.exports = { FECHA_RE, MES_RE, manejar, volverSeguro, fecha, texto };
