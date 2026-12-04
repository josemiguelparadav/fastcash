'use strict';
// Utilidades de fechas en formato 'YYYY-MM-DD' (sin zona horaria, trabajadas en UTC).

function parse(fecha) {
  const [a, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d));
}

function format(date) {
  return date.toISOString().slice(0, 10);
}

function hoy() {
  const ahora = new Date();
  return format(new Date(Date.UTC(ahora.getFullYear(), ahora.getMonth(), ahora.getDate())));
}

function sumarDias(fecha, dias) {
  const d = parse(fecha);
  d.setUTCDate(d.getUTCDate() + dias);
  return format(d);
}

/** Suma meses respetando fin de mes (31-ene + 1 mes = 28/29-feb). */
function sumarMeses(fecha, meses) {
  const d = parse(fecha);
  const diaOriginal = d.getUTCDate();
  const destino = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + meses, 1));
  const ultimoDia = new Date(Date.UTC(destino.getUTCFullYear(), destino.getUTCMonth() + 1, 0)).getUTCDate();
  destino.setUTCDate(Math.min(diaOriginal, ultimoDia));
  return format(destino);
}

function diasEntre(desde, hasta) {
  return Math.round((parse(hasta) - parse(desde)) / 86400000);
}

module.exports = { parse, format, hoy, sumarDias, sumarMeses, diasEntre };
