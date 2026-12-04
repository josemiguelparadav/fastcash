'use strict';
const bcrypt = require('bcryptjs');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function crearUsuario(db, { nombre, email, password, rol = 'cliente' }) {
  const hash = bcrypt.hashSync(password, 10);
  const r = db.prepare('INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES (?, ?, ?, ?)').run(nombre, email.toLowerCase(), hash, rol);
  return Number(r.lastInsertRowid);
}

/**
 * Cliente del portal: crea el usuario y su ficha de cliente.
 * Si el CI ya tiene ficha, NO se vincula automáticamente (cualquiera podría escribir un CI ajeno
 * y ver créditos de otra persona): se rechaza y la oficina hace el vínculo tras verificar identidad.
 */
function registrarCliente(db, { nombre, email, password, documento, telefono }) {
  const { transaccion } = require('../db');
  if (db.prepare('SELECT 1 FROM clientes WHERE ci = ?').get(documento)) throw new Error('CI_DUPLICADO');
  return transaccion(db, () => {
    const usuarioId = crearUsuario(db, { nombre, email, password, rol: 'cliente' });
    const r = db.prepare('INSERT INTO clientes (usuario_id, nombre, ci, telefono, email) VALUES (?, ?, ?, ?, ?)')
      .run(usuarioId, nombre, documento, telefono, email.toLowerCase());
    return { usuarioId, clienteId: Number(r.lastInsertRowid) };
  });
}

function autenticar(db, email, password) {
  const u = db.prepare('SELECT * FROM usuarios WHERE email = ?').get(String(email || '').toLowerCase());
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) return null;
  return { id: u.id, nombre: u.nombre, email: u.email, rol: u.rol };
}

function hayMaster(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM usuarios WHERE rol = 'admin'").get().n > 0;
}

/**
 * Crea el usuario master inicial solo si se definió ADMIN_PASSWORD (o una clave por defecto, p. ej. la demo).
 * Si no, la primera persona que abre la app crea su propia cuenta master en /configurar.
 */
function asegurarAdmin(db, { porDefecto } = {}) {
  if (hayMaster(db)) return true;
  const password = process.env.ADMIN_PASSWORD || porDefecto;
  if (!password) {
    console.log('No hay usuario master: la primera persona que abra la app lo creará en /configurar.');
    return false;
  }
  const email = process.env.ADMIN_EMAIL || 'admin@fastcash.local';
  crearUsuario(db, { nombre: 'Master', email, password, rol: 'admin' });
  console.log(`Usuario master creado: ${email}${process.env.ADMIN_PASSWORD ? '' : ` / ${password}  (¡cámbiala!)`}`);
  return true;
}

/** Valida los datos de un usuario master nuevo. */
function validarMaster(db, { nombre, email, password, password2 }) {
  const errores = [];
  if (!nombre || nombre.trim().length < 3) errores.push('Ingresa el nombre completo.');
  if (!email || !EMAIL_RE.test(email)) errores.push('Ingresa un correo válido.');
  else if (db.prepare('SELECT 1 FROM usuarios WHERE email = ?').get(email.toLowerCase())) errores.push('Ya existe un usuario con ese correo.');
  errores.push(...validarClave(password, password2));
  return errores;
}

/** Convierte en master a usuarios ya registrados (p. ej. alguien que se registró desde el portal). */
function hacerMaster(db, email) {
  const r = db.prepare("UPDATE usuarios SET rol = 'admin' WHERE email = ? AND rol != 'admin' AND password_hash != '!'").run(String(email || '').trim().toLowerCase());
  return r.changes > 0;
}

/** Variable MASTERS="a@x.com,b@y.com": esos correos son master al arrancar (si ya tienen cuenta). */
function promoverMastersDeEntorno(db, env = process.env) {
  for (const email of String(env.MASTERS || '').split(',').map((e) => e.trim()).filter(Boolean)) {
    if (hacerMaster(db, email)) console.log(`Usuario master: ${email}`);
  }
}

function validarClave(password, password2) {
  const errores = [];
  if (!password || password.length < 8) errores.push('La contraseña debe tener al menos 8 caracteres.');
  if (password !== password2) errores.push('Las contraseñas no coinciden.');
  return errores;
}

function claveCorrecta(db, usuarioId, password) {
  const u = db.prepare('SELECT password_hash FROM usuarios WHERE id = ?').get(usuarioId);
  return Boolean(u && bcrypt.compareSync(String(password || ''), u.password_hash));
}

function cambiarClave(db, usuarioId, password) {
  db.prepare('UPDATE usuarios SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(password, 10), usuarioId);
}

function validarRegistro({ nombre, email, password, password2, documento, telefono }) {
  const errores = [];
  if (!nombre || nombre.trim().length < 3) errores.push('Ingresa tu nombre completo.');
  if (!email || !EMAIL_RE.test(email)) errores.push('Ingresa un correo válido.');
  if (!password || password.length < 8) errores.push('La contraseña debe tener al menos 8 caracteres.');
  if (password !== password2) errores.push('Las contraseñas no coinciden.');
  if (!documento || documento.trim().length < 5) errores.push('Ingresa tu número de documento (CI).');
  if (!telefono || telefono.replace(/\D/g, '').length < 7) errores.push('Ingresa un teléfono válido.');
  return errores;
}

module.exports = { claveCorrecta, hacerMaster, promoverMastersDeEntorno, crearUsuario, registrarCliente, autenticar, asegurarAdmin, hayMaster, validarMaster, validarClave, cambiarClave, validarRegistro };
