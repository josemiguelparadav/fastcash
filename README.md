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
- **Interés plano mensual sobre el capital** (sistema por defecto): cuota = monto / n + tasa × monto. Ej.: Bs 4.000 en 4 meses al 10 % → cuota Bs 1.400.
- También cuota fija (francés), configurable por crédito.
- Cobro el día 1 de cada mes (configurable), desde el mes siguiente a la entrega.
- Mora diaria opcional (por defecto 0). Cada pago cubre primero la mora y luego las cuotas más antiguas.

**Panel de administración**
- **Panel**: capital colocado, por recuperar, por cobrar, vencido, avance de la cobranza del mes, antigüedad de la cartera, gráfico de los próximos 6 meses, cuotas vencidas y próximas, todo con botones de contacto y de pago.
- **Cobranza (CRM)**: listas de vencidas, hoy, próximos 7 días, el mes y promesas de pago. Botones de **WhatsApp** (mensaje de cobro ya escrito), **Llamar** y **Correo**. Cada contacto queda registrado en el historial del cliente. También se registran llamadas, visitas, notas y promesas de pago.
- **Calendario de cobros**: vista mensual. Al tocar un día se ven los clientes a cobrar, con contacto y pago. Exportación `.ics` para Google Calendar o el teléfono, con alarma un día antes.
- **Botón "Pagar"** en cada cuota: registra el pago de esa cuota y de las anteriores pendientes (efectivo, transferencia, QR, débito automático, descuento por planilla). También permite pagos parciales.
- **Clientes**: ficha con contacto, datos laborales (institución, cargo, líquido pagable), créditos, cuotas, seguimiento y **expediente digital**: subida de PDF y fotos, más un checklist de requisitos (CI, boleta de pago, factura de luz, Infocenter, recibo firmado).
- **Créditos**: alta directa con vista previa del plan, cronograma, parte del inversionista por cuota y **recibo con plan de pagos imprimible**.
- **Proyección**: cobros esperados por mes (capital, interés, parte del inversionista, margen, cobrado, pendiente), con filtro por cartera y un resumen por institución.
- **Carteras / inversionistas**: colocado, por cobrar, cobrado y lo que corresponde pagar al inversionista cada mes (capital de la cuota + rendimiento mensual sobre el monto).
- Solicitudes en línea con score, y configuración de tasas, día de cobro, código de país y plantillas de mensajes.

## Instalación

```bash
npm install
npm run seed     # opcional: datos de demostración ficticios
npm start        # http://localhost:3000
```

### Importar la cartera real

Los datos reales **no se guardan en el repositorio**. Las carpetas `datos/` (archivo de importación y PDFs) y `data/` (base de datos y documentos subidos) están en `.gitignore`.

```bash
npm run importar                      # lee datos/cartera.json
npm run importar -- otra/ruta.json    # u otro archivo
```

El formato está documentado al inicio de `scripts/importar.js`. La importación es idempotente: si se repite, los clientes ya existentes se omiten.

**Usuario master inicial:** la primera vez que se abre la app (sin ningún master), pide crear la cuenta master con tu propio correo y contraseña. Desde **Usuarios** un master crea a los demás masters (cada uno con su acceso) y cambia su contraseña. Si defines `ADMIN_PASSWORD` antes del primer inicio, se crea `admin@fastcash.local` (o `ADMIN_EMAIL`) con esa clave. `npm run seed` (demo local) usa `admin@fastcash.local` / `admin123`.
Portal de cliente de demostración: `cliente@demo.com` / `cliente123`.

### Variables de entorno

| Variable | Descripción | Por defecto |
|---|---|---|
| `PORT` | Puerto HTTP | `3000` |
| `DB_PATH` | Archivo SQLite | `data/fastcash.db` |
| `DOCS_PATH` | Carpeta de documentos del expediente | `data/documentos` |
| `SESSION_SECRET` | Secreto de sesión (**obligatorio en producción**) | aleatorio |
| `MASTERS` | Correos separados por coma que pasan a master al arrancar (si ya se registraron) | — |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Master inicial (opcional) | si no se define, se crea en `/configurar` |
| `COOKIE_SECURE=1` | Cookies solo por HTTPS | — |
| `TRUST_PROXY=1` | Si corre detrás de un proxy o balanceador | — |

## Publicar en Firebase

La app corre en **Cloud Run** detrás de **Firebase Hosting** (`https://<proyecto>.web.app`).
- La base SQLite se replica en forma continua a un bucket de Cloud Storage con Litestream.
- Los documentos del expediente se guardan en ese mismo bucket.
- El workflow `.github/workflows/desplegar.yml` publica en cada push a `main`.

Configuración (una sola vez), en GitHub → Settings → Secrets and variables → Actions:

| Secreto | Valor |
|---|---|
| `GCP_PROJECT_ID` | id del proyecto de Firebase |
| `GCP_SA_KEY` | clave JSON de una cuenta de servicio con los roles: Cloud Run Admin, Service Account User, Cloud Build Editor, Artifact Registry Administrator, Storage Admin, Firebase Hosting Admin, Service Usage Admin |
| `ADMIN_PASSWORD` | (opcional) clave del master inicial; sin ella, la primera visita lo crea en `/configurar` |
| `SESSION_SECRET` | texto largo aleatorio |

Para cargar la cartera en la app publicada: Ajustes → **Importar cartera** (archivo `cartera.json` + PDFs).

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

## Cargar la cartera real automáticamente

El repositorio es público, así que `cartera.json` **no** se sube a git. Para que la app publicada arranque con tu cartera:

- **Render:** en el servicio → *Environment* → variable `CARTERA_JSON` = contenido completo de tu `cartera.json`.
- **Firebase:** en GitHub → *Settings → Secrets → Actions* → secreto `CARTERA_JSON` con el mismo contenido.
- **Local:** basta con tener `datos/cartera.json`.

Se revisa en cada arranque y solo agrega los clientes y créditos que falten: nunca modifica ni borra lo que registres. Así, si actualizas `CARTERA_JSON` con créditos nuevos, aparecen al reiniciar. Los PDFs del expediente se suben en *Importar cartera* o en la ficha de cada cliente.
