'use strict';
const bcrypt = require('bcryptjs');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function crearUsuario(db, { nombre, email, password, rol = 'cliente', documento, telefono }) {
  const hash = bcrypt.hashSync(password, 10);
  const r = db
    .prepare('INSERT INTO usuarios (nombre, email, password_hash, rol, documento, telefono) VALUES (?, ?, ?, ?, ?, ?)')
    .run(nombre, email.toLowerCase(), hash, rol, documento || null, telefono || null);
  return Number(r.lastInsertRowid);
}

function autenticar(db, email, password) {
  const u = db.prepare('SELECT * FROM usuarios WHERE email = ?').get(String(email || '').toLowerCase());
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) return null;
  return { id: u.id, nombre: u.nombre, email: u.email, rol: u.rol };
}

/** Crea el administrador inicial si no existe ninguno. */
function asegurarAdmin(db) {
  const hay = db.prepare("SELECT COUNT(*) AS n FROM usuarios WHERE rol = 'admin'").get().n;
  if (hay > 0) return;
  const email = process.env.ADMIN_EMAIL || 'admin@fastcash.local';
  const password = process.env.ADMIN_PASSWORD || 'admin123';
  crearUsuario(db, { nombre: 'Administrador', email, password, rol: 'admin' });
  console.log(`Administrador creado: ${email}${process.env.ADMIN_PASSWORD ? '' : ' / admin123  (¡cámbialo!)'}`);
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

module.exports = { crearUsuario, autenticar, asegurarAdmin, validarRegistro };
