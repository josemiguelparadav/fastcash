'use strict';

function requiereRol(rol) {
  return (req, res, next) => {
    const u = req.session.usuario;
    if (!u) {
      req.session.volverA = req.originalUrl;
      return res.redirect('/login');
    }
    if (u.rol !== rol) {
      return res.status(403).render('error', { titulo: 'Acceso denegado', mensaje: 'No tienes permiso para ver esta página.' });
    }
    next();
  };
}

function flash(req, tipo, mensaje) {
  req.session.flash = { tipo, mensaje };
}

/** Convierte un texto de monto ("1500.50" o "1.500,50") a centavos. Devuelve NaN si no es válido. */
function aCentavos(valor) {
  let s = String(valor ?? '').trim().replace(/\s/g, '');
  if (!s) return NaN;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Math.round(Number(s) * 100);
}

function entero(valor) {
  const n = Number(valor);
  return Number.isInteger(n) ? n : NaN;
}

module.exports = { requiereRol, flash, aCentavos, entero };
