'use strict';
// Base de datos SQLite usando el módulo nativo de Node (node:sqlite).
// Todos los montos se guardan en CENTAVOS (enteros) para evitar errores de redondeo.
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const VERSION_ESQUEMA = 3;

const CONFIG_POR_DEFECTO = {
  nombre_empresa: 'FastCash',
  razon_social: '',   // aparece en recibos y recordatorios
  moneda: 'Bs',
  sistema: 'plano',               // 'plano' (interés mensual fijo sobre el capital), 'interes' (solo interés) o 'frances'
  tasa_mensual: '10',             // % mensual (sistema plano)
  tasa_base_anual: '36',          // % anual (sistema francés)
  recargo_riesgo_medio: '12',     // puntos porcentuales adicionales sobre la tasa base
  rendimiento_inversionista: '5', // % mensual sobre el capital que se paga al fondeador
  tasa_mora_diaria: '0',          // % diario sobre la cuota vencida (0 = sin recargo)
  dia_pago: '1',                  // día del mes en que vencen las cuotas
  monto_minimo: '500',
  monto_maximo: '50000',
  plazo_maximo_meses: '12',
  codigo_pais: '591',
  plantilla_recordatorio:
    'Hola {nombre}, le saluda {empresa}. Le recordamos que su cuota {cuota} de {monto} vence el {fecha}. ¡Gracias por su puntualidad!',
  plantilla_mora:
    'Hola {nombre}, le saluda {empresa}. Su cuota {cuota} de {monto} venció el {fecha} ({dias} días de atraso). Por favor regularice su pago. ¡Gracias!',
};

const CLAVES_NUMERICAS = [
  'tasa_mensual', 'tasa_base_anual', 'recargo_riesgo_medio', 'rendimiento_inversionista',
  'tasa_mora_diaria', 'dia_pago', 'monto_minimo', 'monto_maximo', 'plazo_maximo_meses',
];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  rol TEXT NOT NULL DEFAULT 'cliente' CHECK (rol IN ('cliente','admin')),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Ficha del cliente (puede o no tener usuario para el portal).
CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER UNIQUE REFERENCES usuarios(id),
  nombre TEXT NOT NULL,
  ci TEXT,
  ci_ext TEXT,
  telefono TEXT,
  email TEXT,
  direccion TEXT,
  institucion TEXT,
  cargo TEXT,
  ingreso_liquido_cents INTEGER,
  fecha_ingreso_laboral TEXT,
  fecha_nacimiento TEXT,
  estado_civil TEXT,
  ocupacion TEXT,
  notas TEXT,
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Carteras de fondeo: cada una pertenece a un inversionista.
CREATE TABLE IF NOT EXISTS carteras (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  inversionista TEXT,
  rendimiento_mensual REAL NOT NULL DEFAULT 5,
  notas TEXT,
  activa INTEGER NOT NULL DEFAULT 1,
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS solicitudes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  monto_cents INTEGER NOT NULL,
  plazo INTEGER NOT NULL,
  frecuencia TEXT NOT NULL CHECK (frecuencia IN ('semanal','quincenal','mensual')),
  proposito TEXT,
  ingreso_mensual_cents INTEGER NOT NULL,
  gastos_mensuales_cents INTEGER NOT NULL DEFAULT 0,
  deudas_mensuales_cents INTEGER NOT NULL DEFAULT 0,
  tipo_empleo TEXT NOT NULL,
  antiguedad_meses INTEGER NOT NULL DEFAULT 0,
  score INTEGER,
  nivel_riesgo TEXT,
  recomendacion TEXT,
  tasa_sugerida REAL,
  detalle_score TEXT,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','aprobada','rechazada')),
  motivo TEXT,
  revisado_por INTEGER REFERENCES usuarios(id),
  creado_en TEXT NOT NULL DEFAULT (datetime('now')),
  revisado_en TEXT
);

CREATE TABLE IF NOT EXISTS prestamos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  solicitud_id INTEGER UNIQUE REFERENCES solicitudes(id),
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  cartera_id INTEGER REFERENCES carteras(id),
  sistema TEXT NOT NULL DEFAULT 'plano' CHECK (sistema IN ('plano','frances','interes')),
  monto_cents INTEGER NOT NULL,
  tasa REAL NOT NULL,              -- % mensual (plano) o % anual (francés)
  plazo INTEGER NOT NULL,
  frecuencia TEXT NOT NULL,
  cuota_cents INTEGER NOT NULL,
  fecha_desembolso TEXT NOT NULL,
  fecha_primera_cuota TEXT NOT NULL,
  descripcion TEXT,
  numero_recibo TEXT,
  estado TEXT NOT NULL DEFAULT 'activo' CHECK (estado IN ('activo','en_mora','pagado')),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cuotas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  prestamo_id INTEGER NOT NULL REFERENCES prestamos(id),
  numero INTEGER NOT NULL,
  fecha_vencimiento TEXT NOT NULL,
  capital_cents INTEGER NOT NULL,
  interes_cents INTEGER NOT NULL,
  monto_cents INTEGER NOT NULL,
  pagado_cents INTEGER NOT NULL DEFAULT 0,
  mora_cents INTEGER NOT NULL DEFAULT 0,
  mora_pagada_cents INTEGER NOT NULL DEFAULT 0,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','parcial','pagada')),
  fecha_pago TEXT,
  UNIQUE (prestamo_id, numero)
);

CREATE TABLE IF NOT EXISTS pagos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  prestamo_id INTEGER NOT NULL REFERENCES prestamos(id),
  monto_cents INTEGER NOT NULL,
  fecha TEXT NOT NULL,
  metodo TEXT NOT NULL,
  referencia TEXT,
  tipo TEXT NOT NULL DEFAULT 'cuota',  -- 'cuota' o 'abono_cuota' / 'abono_plazo' (abono extraordinario a capital)
  registrado_por INTEGER REFERENCES usuarios(id),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Expediente digital: CI, boletas, facturas de luz, Infocenter, recibos firmados, etc.
CREATE TABLE IF NOT EXISTS documentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  prestamo_id INTEGER REFERENCES prestamos(id),
  tipo TEXT NOT NULL,
  nombre_original TEXT NOT NULL,
  archivo TEXT NOT NULL,
  mime TEXT,
  tamano INTEGER,
  nota TEXT,
  subido_por INTEGER REFERENCES usuarios(id),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

-- CRM de cobranza: cada contacto, promesa o nota con el cliente.
CREATE TABLE IF NOT EXISTS gestiones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  prestamo_id INTEGER REFERENCES prestamos(id),
  cuota_id INTEGER REFERENCES cuotas(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('whatsapp','llamada','email','visita','nota','promesa','recordatorio')),
  resultado TEXT,
  nota TEXT,
  fecha_promesa TEXT,
  monto_promesa_cents INTEGER,
  usuario_id INTEGER REFERENCES usuarios(id),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS configuracion (
  clave TEXT PRIMARY KEY,
  valor TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_clientes_ci ON clientes(ci);
CREATE INDEX IF NOT EXISTS idx_solicitudes_cliente ON solicitudes(cliente_id);
-- Pagos hechos al inversionista de una cartera (cierre mensual).
CREATE TABLE IF NOT EXISTS pagos_inversionista (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cartera_id INTEGER NOT NULL REFERENCES carteras(id),
  mes TEXT NOT NULL,               -- 'AAAA-MM' al que corresponde el pago
  monto_cents INTEGER NOT NULL,
  fecha TEXT NOT NULL,
  metodo TEXT,
  nota TEXT,
  registrado_por INTEGER REFERENCES usuarios(id),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_prestamos_cliente ON prestamos(cliente_id);
CREATE INDEX IF NOT EXISTS idx_prestamos_cartera ON prestamos(cartera_id);
CREATE INDEX IF NOT EXISTS idx_cuotas_prestamo ON cuotas(prestamo_id);
CREATE INDEX IF NOT EXISTS idx_cuotas_vencimiento ON cuotas(fecha_vencimiento);
CREATE INDEX IF NOT EXISTS idx_pagos_prestamo ON pagos(prestamo_id);
CREATE INDEX IF NOT EXISTS idx_documentos_cliente ON documentos(cliente_id);
CREATE INDEX IF NOT EXISTS idx_gestiones_cliente ON gestiones(cliente_id);
`;

function abrir(archivo) {
  if (archivo !== ':memory:') fs.mkdirSync(path.dirname(archivo), { recursive: true });
  const db = new DatabaseSync(archivo);
  const version = db.prepare('PRAGMA user_version').get().user_version;
  const tieneTablas = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='usuarios'").get().n > 0;
  if (tieneTablas && version === 2) migrarV3(db);
  else if (tieneTablas && version < VERSION_ESQUEMA) {
    db.close();
    throw new Error(
      `La base de datos ${archivo} usa un esquema anterior (v${version}). ` +
        'Respáldala, bórrala y vuelve a iniciar para crear el esquema nuevo (luego importa los datos con "npm run importar").'
    );
  }
  db.exec('PRAGMA foreign_keys = ON;');
  if (archivo !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  // Columnas agregadas después (ALTER TABLE no pierde datos).
  if (!db.prepare('PRAGMA table_info(pagos)').all().some((c) => c.name === 'tipo')) {
    db.exec("ALTER TABLE pagos ADD COLUMN tipo TEXT NOT NULL DEFAULT 'cuota'");
  }
  db.exec(`PRAGMA user_version = ${VERSION_ESQUEMA}`);
  const insertar = db.prepare('INSERT OR IGNORE INTO configuracion (clave, valor) VALUES (?, ?)');
  for (const [clave, valor] of Object.entries(CONFIG_POR_DEFECTO)) insertar.run(clave, valor);
  return db;
}

/**
 * v2 → v3: agrega el sistema 'interes' (solo interés mensual). SQLite no permite cambiar un CHECK,
 * así que se reconstruye la tabla prestamos conservando todos los datos (procedimiento oficial de SQLite).
 */
function migrarV3(db) {
  const ddl = SCHEMA.match(/CREATE TABLE IF NOT EXISTS prestamos \([\s\S]*?\n\);/)[0].replace('IF NOT EXISTS prestamos', 'prestamos_v3');
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN');
  try {
    db.exec(ddl);
    db.exec('INSERT INTO prestamos_v3 SELECT * FROM prestamos; DROP TABLE prestamos; ALTER TABLE prestamos_v3 RENAME TO prestamos;');
    db.exec('PRAGMA user_version = 3');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Ejecuta fn dentro de una transacción (admite anidamiento con SAVEPOINT). */
let profundidad = 0;
function transaccion(db, fn) {
  const nombre = `sp${profundidad}`;
  db.exec(profundidad === 0 ? 'BEGIN' : `SAVEPOINT ${nombre}`);
  profundidad++;
  try {
    const r = fn();
    profundidad--;
    db.exec(profundidad === 0 ? 'COMMIT' : `RELEASE ${nombre}`);
    return r;
  } catch (e) {
    profundidad--;
    db.exec(profundidad === 0 ? 'ROLLBACK' : `ROLLBACK TO ${nombre}; RELEASE ${nombre}`);
    throw e;
  }
}

function leerConfig(db) {
  const c = { ...CONFIG_POR_DEFECTO };
  for (const f of db.prepare('SELECT clave, valor FROM configuracion').all()) c[f.clave] = f.valor;
  for (const k of CLAVES_NUMERICAS) c[k] = Number(c[k]);
  return c;
}

function guardarConfig(db, valores) {
  const stmt = db.prepare(
    'INSERT INTO configuracion (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor'
  );
  transaccion(db, () => {
    for (const clave of Object.keys(CONFIG_POR_DEFECTO)) {
      if (valores[clave] !== undefined) stmt.run(clave, String(valores[clave]));
    }
  });
}

module.exports = { abrir, transaccion, leerConfig, guardarConfig, CONFIG_POR_DEFECTO, CLAVES_NUMERICAS };
