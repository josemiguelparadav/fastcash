'use strict';
// Plan de pagos con sistema francés (cuota fija). Montos en centavos.
const { sumarDias, sumarMeses } = require('./fechas');

const PERIODOS_POR_ANIO = { semanal: 52, quincenal: 24, mensual: 12 };
const ETIQUETAS_FRECUENCIA = { semanal: 'Semanal', quincenal: 'Quincenal', mensual: 'Mensual' };

/** Número de cuotas equivalentes a un plazo en meses para una frecuencia. */
function cuotasParaMeses(meses, frecuencia) {
  return Math.max(1, Math.round((meses * PERIODOS_POR_ANIO[frecuencia]) / 12));
}

function fechaCuota(fechaInicio, numero, frecuencia) {
  if (frecuencia === 'semanal') return sumarDias(fechaInicio, 7 * numero);
  if (frecuencia === 'quincenal') return sumarDias(fechaInicio, 15 * numero);
  return sumarMeses(fechaInicio, numero);
}

/** Cuota fija (en centavos) para un capital, tasa anual (%), número de cuotas y frecuencia. */
function calcularCuota(montoCents, tasaAnual, numeroCuotas, frecuencia) {
  const ppa = PERIODOS_POR_ANIO[frecuencia];
  if (!ppa) throw new Error(`Frecuencia inválida: ${frecuencia}`);
  if (!(numeroCuotas >= 1)) throw new Error('El número de cuotas debe ser al menos 1');
  const r = tasaAnual / 100 / ppa;
  if (r === 0) return Math.ceil(montoCents / numeroCuotas);
  return Math.round((montoCents * r) / (1 - Math.pow(1 + r, -numeroCuotas)));
}

/**
 * Genera el cronograma de pagos.
 * La última cuota se ajusta para que el capital quede exactamente en cero.
 */
function generarPlan({ montoCents, tasaAnual, numeroCuotas, frecuencia, fechaInicio }) {
  const ppa = PERIODOS_POR_ANIO[frecuencia];
  const r = tasaAnual / 100 / ppa;
  const cuota = calcularCuota(montoCents, tasaAnual, numeroCuotas, frecuencia);
  const plan = [];
  let saldo = montoCents;
  for (let n = 1; n <= numeroCuotas; n++) {
    const interes = Math.round(saldo * r);
    let capital = cuota - interes;
    if (n === numeroCuotas || capital > saldo) capital = saldo;
    saldo -= capital;
    plan.push({
      numero: n,
      fecha_vencimiento: fechaCuota(fechaInicio, n, frecuencia),
      capital_cents: capital,
      interes_cents: interes,
      monto_cents: capital + interes,
      saldo_cents: saldo,
    });
  }
  return { cuotaCents: cuota, plan, totalInteresCents: plan.reduce((s, c) => s + c.interes_cents, 0) };
}

module.exports = {
  PERIODOS_POR_ANIO,
  ETIQUETAS_FRECUENCIA,
  cuotasParaMeses,
  calcularCuota,
  generarPlan,
};
