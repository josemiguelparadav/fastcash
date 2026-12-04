'use strict';
// Planes de pago. Montos en centavos.
//  - 'plano':   interés fijo por periodo sobre el capital original (p. ej. 10 % mensual).
//               Bs 4.000 a 4 meses al 10 % → 4 cuotas de Bs 1.400 (capital 1.000 + interés 400).
//  - 'interes': solo interés mensual (crédito "indefinido"): cada cuota es el interés sobre el capital
//               y el capital se devuelve entero en la última cuota (o antes, al cancelar).
//  - 'frances': cuota fija con interés sobre saldo, tasa anual.
const { sumarDias, sumarMeses } = require('./fechas');

const PERIODOS_POR_ANIO = { semanal: 52, quincenal: 24, mensual: 12 };
const ETIQUETAS_FRECUENCIA = { semanal: 'Semanal', quincenal: 'Quincenal', mensual: 'Mensual' };
const SISTEMAS = { plano: 'A plazo: capital + interés cada mes', interes: 'Indefinido: solo paga interés', frances: 'Cuota fija (francés, tasa anual)' };

function cuotasParaMeses(meses, frecuencia) {
  return Math.max(1, Math.round((meses * PERIODOS_POR_ANIO[frecuencia]) / 12));
}

/** Fecha de la cuota k (1..n) dada la fecha de la primera cuota. */
function fechaCuota(fechaPrimera, k, frecuencia) {
  if (frecuencia === 'semanal') return sumarDias(fechaPrimera, 7 * (k - 1));
  if (frecuencia === 'quincenal') return sumarDias(fechaPrimera, 15 * (k - 1));
  return sumarMeses(fechaPrimera, k - 1);
}

/** Primera cuota por defecto: el día de pago del mes siguiente al desembolso (mensual) o un periodo después. */
function primeraCuotaPorDefecto(fechaDesembolso, frecuencia, diaPago = 1) {
  if (frecuencia === 'mensual') {
    const dia = String(Math.min(Math.max(Math.trunc(diaPago) || 1, 1), 28)).padStart(2, '0');
    return sumarMeses(fechaDesembolso.slice(0, 8) + '01', 1).slice(0, 8) + dia;
  }
  return sumarDias(fechaDesembolso, frecuencia === 'semanal' ? 7 : 15);
}

function validar(sistema, frecuencia, n) {
  if (!SISTEMAS[sistema]) throw new Error(`Sistema inválido: ${sistema}`);
  if (!PERIODOS_POR_ANIO[frecuencia]) throw new Error(`Frecuencia inválida: ${frecuencia}`);
  if (!(n >= 1)) throw new Error('El número de cuotas debe ser al menos 1');
}

/** Interés por periodo en el sistema plano: la tasa es mensual y se prorratea a la frecuencia. */
function tasaPeriodoPlano(tasaMensual, frecuencia) {
  return ((tasaMensual / 100) * 12) / PERIODOS_POR_ANIO[frecuencia];
}

function calcularCuota(montoCents, tasa, numeroCuotas, frecuencia, sistema = 'frances') {
  validar(sistema, frecuencia, numeroCuotas);
  if (sistema === 'plano') {
    const interes = Math.round(montoCents * tasaPeriodoPlano(tasa, frecuencia));
    return Math.round(montoCents / numeroCuotas) + interes;
  }
  if (sistema === 'interes') return Math.round(montoCents * tasaPeriodoPlano(tasa, frecuencia));
  const r = tasa / 100 / PERIODOS_POR_ANIO[frecuencia];
  if (r === 0) return Math.ceil(montoCents / numeroCuotas);
  return Math.round((montoCents * r) / (1 - Math.pow(1 + r, -numeroCuotas)));
}

/**
 * Genera el cronograma. La última cuota ajusta el capital para cerrar exactamente en cero.
 * @param {{sistema?:string, montoCents:number, tasa:number, numeroCuotas:number, frecuencia:string, fechaPrimeraCuota:string}} p
 */
function generarPlan({ sistema = 'frances', montoCents, tasa, numeroCuotas, frecuencia, fechaPrimeraCuota }) {
  validar(sistema, frecuencia, numeroCuotas);
  const plan = [];
  let saldo = montoCents;
  if (sistema === 'plano') {
    const interes = Math.round(montoCents * tasaPeriodoPlano(tasa, frecuencia));
    const capitalBase = Math.round(montoCents / numeroCuotas);
    for (let k = 1; k <= numeroCuotas; k++) {
      const capital = k === numeroCuotas ? saldo : Math.min(capitalBase, saldo);
      saldo -= capital;
      plan.push({ numero: k, fecha_vencimiento: fechaCuota(fechaPrimeraCuota, k, frecuencia), capital_cents: capital, interes_cents: interes, monto_cents: capital + interes, saldo_cents: saldo });
    }
  } else if (sistema === 'interes') {
    const interes = Math.round(montoCents * tasaPeriodoPlano(tasa, frecuencia));
    for (let k = 1; k <= numeroCuotas; k++) {
      const capital = k === numeroCuotas ? montoCents : 0;
      saldo -= capital;
      plan.push({ numero: k, fecha_vencimiento: fechaCuota(fechaPrimeraCuota, k, frecuencia), capital_cents: capital, interes_cents: interes, monto_cents: capital + interes, saldo_cents: saldo });
    }
  } else {
    const r = tasa / 100 / PERIODOS_POR_ANIO[frecuencia];
    const cuota = calcularCuota(montoCents, tasa, numeroCuotas, frecuencia, 'frances');
    for (let k = 1; k <= numeroCuotas; k++) {
      const interes = Math.round(saldo * r);
      let capital = cuota - interes;
      if (k === numeroCuotas || capital > saldo) capital = saldo;
      saldo -= capital;
      plan.push({ numero: k, fecha_vencimiento: fechaCuota(fechaPrimeraCuota, k, frecuencia), capital_cents: capital, interes_cents: interes, monto_cents: capital + interes, saldo_cents: saldo });
    }
  }
  return {
    cuotaCents: plan[0].monto_cents,
    plan,
    totalInteresCents: plan.reduce((s, c) => s + c.interes_cents, 0),
    totalCents: plan.reduce((s, c) => s + c.monto_cents, 0),
  };
}

module.exports = {
  PERIODOS_POR_ANIO,
  ETIQUETAS_FRECUENCIA,
  SISTEMAS,
  cuotasParaMeses,
  calcularCuota,
  generarPlan,
  primeraCuotaPorDefecto,
  fechaCuota,
};
