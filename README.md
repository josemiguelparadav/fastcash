# FastCash — Préstamos Rápidos

Aplicación web para gestionar préstamos rápidos: solicitudes en línea, evaluación de crédito automática, plan de pagos (cuotas) y panel de administración.

**Stack:** Node.js 22 · Express · EJS · SQLite (módulo nativo `node:sqlite`, sin instalar base de datos).

## Funcionalidades

**Clientes**
- Registro e inicio de sesión.
- Simulador de cuota en la página de inicio.
- Solicitud de préstamo (monto, plazo, frecuencia semanal/quincenal/mensual, ingresos, gastos, deudas, empleo).
- Resultado preliminar inmediato, seguimiento de solicitudes, plan de pagos y pagos realizados.

**Evaluación de crédito (score 0–100)**

| Factor | Puntos |
|---|---|
| Capacidad de pago: (deudas + nueva cuota) / ingreso | 35 |
| Tipo de empleo | 15 |
| Antigüedad laboral | 15 |
| Monto solicitado vs. ingreso | 15 |
| Historial interno (préstamos pagados, atrasos) | 20 |

- ≥ 70 → riesgo **bajo**, sugerencia *aprobar*, tasa base.
- 50–69 → riesgo **medio**, *revisar*, tasa base + recargo.
- < 50 o alerta → riesgo **alto**, *rechazar*.
- Alertas de rechazo automático: cuota mayor al ingreso disponible, sin empleo, préstamo en mora, 2 o más préstamos activos.

**Plan de pagos**
- Sistema francés (cuota fija). La última cuota se ajusta para que el saldo cierre en cero.
- Interés moratorio diario sobre la cuota vencida.
- Cada pago cubre primero la mora y luego las cuotas más antiguas. Se aceptan pagos parciales y adelantados.

**Panel de administración**
- Indicadores: solicitudes pendientes, cartera vigente y vencida, desembolsado, cobrado en el mes, préstamos en mora.
- Revisión de solicitudes con el detalle del score. Aprobación con monto, tasa y fecha de desembolso editables, o rechazo con motivo.
- Préstamos: cronograma, registro de pagos (efectivo, transferencia, QR, tarjeta) e historial.
- Clientes: búsqueda y ficha con historial.
- Configuración: tasas, mora, montos y plazos límite, nombre y moneda.

## Instalación

```bash
npm install
npm run seed     # opcional: datos de demostración
npm start        # http://localhost:3000
```

Administrador inicial: `admin@fastcash.local` / `admin123`. Puedes cambiarlo con las variables de entorno antes del primer inicio.
Clientes de demostración: `maria@demo.com`, `carlos@demo.com`, `lucia@demo.com`, `jorge@demo.com` / `cliente123`.

### Variables de entorno

| Variable | Descripción | Por defecto |
|---|---|---|
| `PORT` | Puerto HTTP | `3000` |
| `DB_PATH` | Archivo SQLite | `data/fastcash.db` |
| `SESSION_SECRET` | Secreto de sesión (**obligatorio en producción**) | aleatorio |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Administrador inicial | ver arriba |
| `COOKIE_SECURE=1` | Cookies solo por HTTPS | — |
| `TRUST_PROXY=1` | Si corre detrás de un proxy o balanceador | — |

## Pruebas

```bash
npm test
```

Cubren amortización, scoring, mora, pagos y un flujo HTTP completo (registro → solicitud → aprobación → pago).

## Estructura

```
src/
  app.js              Express, sesión, CSRF y helpers de vistas
  server.js           Punto de entrada
  db.js               Esquema SQLite y configuración (montos en centavos)
  lib/amortizacion.js Cuota fija y cronograma
  lib/scoring.js      Motor de evaluación de crédito
  lib/servicio.js     Solicitudes, desembolso, mora y pagos
  routes/             publico, cliente, admin
views/                Plantillas EJS
tests/                node:test
```

## Antes de producción

- Definir `SESSION_SECRET` y usar HTTPS (`COOKIE_SECURE=1`).
- Cambiar la contraseña del administrador.
- Reemplazar el almacén de sesiones en memoria (por ejemplo, con un store en SQLite o Redis) si se usan varias instancias.
- Revisar las tasas, la mora y los textos legales según la normativa vigente (ASFI en Bolivia).
