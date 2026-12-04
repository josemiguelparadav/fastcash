'use strict';
// Base de datos SQLite usando el módulo nativo de Node (node:sqlite).
// Todos los montos se guardan en CENTAVOS (enteros) para evitar errores de redondeo.
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const CONFIG_POR_DEFECTO = {
  nombre_empresa: 'FastCash',
  moneda: 'Bs',
  tasa_base_anual: '36',          // % anual para clientes de riesgo bajo
  recargo_riesgo_medio: '12',     // puntos porcentuales adicionales
  tasa_mora_diaria: '0.1',        // % diario sobre la cuota vencida
  monto_minimo: '500',
  monto_maximo: '50000',
  plazo_maximo_meses: '24',
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  rol TEXT NOT NULL DEFAULT 'cliente' CHECK (rol IN ('cliente','admin')),
  documento TEXT,
  telefono TEXT,
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS solicitudes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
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
  solicitud_id INTEGER NOT NULL UNIQUE REFERENCES solicitudes(id),
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
  monto_cents INTEGER NOT NULL,
  tasa_anual REAL NOT NULL,
  plazo INTEGER NOT NULL,
  frecuencia TEXT NOT NULL,
  cuota_cents INTEGER NOT NULL,
  fecha_desembolso TEXT NOT NULL,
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
  registrado_por INTEGER REFERENCES usuarios(id),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS configuracion (
  clave TEXT PRIMARY KEY,
  valor TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_solicitudes_usuario ON solicitudes(usuario_id);
CREATE INDEX IF NOT EXISTS idx_prestamos_usuario ON prestamos(usuario_id);
CREATE INDEX IF NOT EXISTS idx_cuotas_prestamo ON cuotas(prestamo_id);
CREATE INDEX IF NOT EXISTS idx_pagos_prestamo ON pagos(prestamo_id);
`;

function abrir(archivo) {
  if (archivo !== ':memory:') {
    fs.mkdirSync(path.dirname(archivo), { recursive: true });
  }
  const db = new DatabaseSync(archivo);
  db.exec('PRAGMA foreign_keys = ON;');
  if (archivo !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  const insertar = db.prepare('INSERT OR IGNORE INTO configuracion (clave, valor) VALUES (?, ?)');
  for (const [clave, valor] of Object.entries(CONFIG_POR_DEFECTO)) insertar.run(clave, valor);
  return db;
}

/** Ejecuta fn dentro de una transacción. */
function transaccion(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

function leerConfig(db) {
  const filas = db.prepare('SELECT clave, valor FROM configuracion').all();
  const c = { ...CONFIG_POR_DEFECTO };
  for (const f of filas) c[f.clave] = f.valor;
  return {
    nombre_empresa: c.nombre_empresa,
    moneda: c.moneda,
    tasa_base_anual: Number(c.tasa_base_anual),
    recargo_riesgo_medio: Number(c.recargo_riesgo_medio),
    tasa_mora_diaria: Number(c.tasa_mora_diaria),
    monto_minimo: Number(c.monto_minimo),
    monto_maximo: Number(c.monto_maximo),
    plazo_maximo_meses: Number(c.plazo_maximo_meses),
  };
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

module.exports = { abrir, transaccion, leerConfig, guardarConfig, CONFIG_POR_DEFECTO };
