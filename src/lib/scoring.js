'use strict';
// Motor de evaluación de crédito (score 0–100) con reglas de rechazo automático.
const { calcularCuota, PERIODOS_POR_ANIO } = require('./amortizacion');

const TIPOS_EMPLEO = {
  dependiente: { etiqueta: 'Asalariado / dependiente', puntos: 15 },
  independiente: { etiqueta: 'Independiente formal', puntos: 10 },
  informal: { etiqueta: 'Trabajo informal', puntos: 6 },
  desempleado: { etiqueta: 'Sin empleo', puntos: 0 },
};

/**
 * @param {object} s Datos de la solicitud (montos en centavos).
 * @param {object} historial { prestamosPagados, cuotasConAtraso, tieneMoraActiva, prestamosActivos }
 * @param {object} config Configuración (tasa_base_anual, recargo_riesgo_medio).
 */
function evaluar(s, historial, config) {
  const factores = [];
  const alertas = [];
  const ingreso = s.ingreso_mensual_cents;
  const gastos = s.gastos_mensuales_cents || 0;
  const deudas = s.deudas_mensuales_cents || 0;

  // Cuota estimada con la tasa base del sistema configurado, llevada a su equivalente mensual.
  const plano = config.sistema === 'plano';
  const tasaBase = plano ? config.tasa_mensual : config.tasa_base_anual;
  const recargo = plano ? config.recargo_riesgo_medio / 12 : config.recargo_riesgo_medio;
  const cuota = calcularCuota(s.monto_cents, tasaBase, s.plazo, s.frecuencia, plano ? 'plano' : 'frances');
  const cuotaMensual = Math.round((cuota * PERIODOS_POR_ANIO[s.frecuencia]) / 12);
  const disponible = ingreso - gastos - deudas;

  // 1. Capacidad de pago (máx. 35): (deudas + nueva cuota) / ingreso
  const ratio = ingreso > 0 ? (deudas + cuotaMensual) / ingreso : Infinity;
  let pCapacidad = 0;
  if (ratio <= 0.3) pCapacidad = 35;
  else if (ratio <= 0.4) pCapacidad = 25;
  else if (ratio <= 0.5) pCapacidad = 12;
  factores.push({
    nombre: 'Capacidad de pago',
    detalle: `Endeudamiento con la nueva cuota: ${isFinite(ratio) ? (ratio * 100).toFixed(1) : '∞'}% del ingreso`,
    puntos: pCapacidad,
    maximo: 35,
  });

  // 2. Tipo de empleo (máx. 15)
  const empleo = TIPOS_EMPLEO[s.tipo_empleo] || TIPOS_EMPLEO.informal;
  factores.push({ nombre: 'Tipo de empleo', detalle: empleo.etiqueta, puntos: empleo.puntos, maximo: 15 });

  // 3. Antigüedad laboral (máx. 15)
  const ant = s.antiguedad_meses || 0;
  const pAnt = ant >= 24 ? 15 : ant >= 12 ? 11 : ant >= 6 ? 6 : 2;
  factores.push({ nombre: 'Antigüedad laboral', detalle: `${ant} meses`, puntos: pAnt, maximo: 15 });

  // 4. Monto solicitado vs. ingreso (máx. 15)
  const veces = ingreso > 0 ? s.monto_cents / ingreso : Infinity;
  const pMonto = veces <= 1 ? 15 : veces <= 3 ? 10 : veces <= 6 ? 5 : 0;
  factores.push({
    nombre: 'Monto vs. ingreso',
    detalle: `El monto equivale a ${isFinite(veces) ? veces.toFixed(1) : '∞'} veces el ingreso mensual`,
    puntos: pMonto,
    maximo: 15,
  });

  // 5. Historial interno (máx. 20)
  let pHist;
  let detHist;
  if (historial.tieneMoraActiva) {
    pHist = 0;
    detHist = 'Tiene un préstamo en mora';
  } else if (historial.prestamosPagados === 0 && historial.cuotasConAtraso === 0) {
    pHist = 10;
    detHist = 'Cliente nuevo, sin historial';
  } else {
    pHist = Math.max(0, Math.min(20, 10 + historial.prestamosPagados * 5 - historial.cuotasConAtraso * 3));
    detHist = `${historial.prestamosPagados} préstamo(s) pagado(s), ${historial.cuotasConAtraso} cuota(s) con atraso`;
  }
  factores.push({ nombre: 'Historial en FastCash', detalle: detHist, puntos: pHist, maximo: 20 });

  const score = factores.reduce((t, f) => t + f.puntos, 0);

  // Reglas de rechazo automático
  if (s.tipo_empleo === 'desempleado') alertas.push('El solicitante no declara una fuente de ingresos estable.');
  if (cuotaMensual > disponible) alertas.push('La cuota supera el ingreso disponible (ingreso − gastos − deudas).');
  if (historial.tieneMoraActiva) alertas.push('El cliente tiene un préstamo vigente en mora.');
  if (historial.prestamosActivos >= 2) alertas.push('El cliente ya tiene 2 o más préstamos activos.');

  let nivel;
  let recomendacion;
  if (alertas.length > 0 || score < 50) {
    nivel = 'alto';
    recomendacion = 'rechazar';
  } else if (score < 70) {
    nivel = 'medio';
    recomendacion = 'revisar';
  } else {
    nivel = 'bajo';
    recomendacion = 'aprobar';
  }

  const tasaSugerida = Math.round((tasaBase + (nivel === 'medio' ? recargo : nivel === 'alto' ? recargo * 2 : 0)) * 100) / 100;

  return {
    score,
    nivel,
    recomendacion,
    tasaSugerida,
    sistema: plano ? 'plano' : 'frances',
    cuotaEstimadaCents: cuota,
    cuotaMensualCents: cuotaMensual,
    disponibleCents: disponible,
    factores,
    alertas,
  };
}

module.exports = { evaluar, TIPOS_EMPLEO };
