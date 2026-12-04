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

module.exports = { crearUsuario, registrarCliente, autenticar, asegurarAdmin, validarRegistro };
