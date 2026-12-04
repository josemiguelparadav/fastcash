'use strict';
const express = require('express');
const { autenticar, registrarCliente, validarRegistro, crearUsuario, hayMaster, validarMaster } = require('../lib/usuarios');

const router = express.Router();

router.get('/', (req, res) => res.render('inicio', { titulo: 'Préstamos rápidos' }));

router.get('/login', (req, res) => {
  if (req.session.usuario) return res.redirect(req.session.usuario.rol === 'admin' ? '/admin' : '/mi-cuenta');
  res.render('login', { titulo: 'Ingresar', error: null, email: '' });
});

function iniciarSesion(req, res, usuario) {
  const volverA = req.session.volverA;
  req.session.regenerate((err) => {
    if (err) throw err;
    req.session.usuario = usuario;
    const destino = usuario.rol === 'admin' ? '/admin' : '/mi-cuenta';
    const seguro = typeof volverA === 'string' && volverA.startsWith(destino) ? volverA : destino;
    req.session.save(() => res.redirect(seguro));
  });
}

router.post('/login', (req, res) => {
  const db = req.app.get('db');
  const usuario = autenticar(db, req.body.email, req.body.password);
  if (usuario && usuario.rol === 'cliente') {
    usuario.clienteId = db.prepare('SELECT id FROM clientes WHERE usuario_id = ?').get(usuario.id)?.id || null;
  }
  if (!usuario) {
    return res.status(401).render('login', { titulo: 'Ingresar', error: 'Correo o contraseña incorrectos.', email: req.body.email || '' });
  }
  iniciarSesion(req, res, usuario);
});

// Primer arranque: la primera persona crea su cuenta master (no hay clave por defecto).
router.get('/configurar', (req, res) => {
  if (hayMaster(req.app.get('db'))) return res.redirect('/login');
  res.render('configurar', { titulo: 'Crear usuario master', errores: [], datos: {} });
});

router.post('/configurar', (req, res) => {
  const db = req.app.get('db');
  if (hayMaster(db)) return res.redirect('/login');
  const datos = { nombre: (req.body.nombre || '').trim(), email: (req.body.email || '').trim().toLowerCase() };
  const errores = validarMaster(db, { ...datos, password: req.body.password, password2: req.body.password2 });
  if (errores.length) return res.status(400).render('configurar', { titulo: 'Crear usuario master', errores, datos });
  const id = crearUsuario(db, { ...datos, password: req.body.password, rol: 'admin' });
  iniciarSesion(req, res, { id, nombre: datos.nombre, email: datos.email, rol: 'admin' });
});

router.get('/registro', (req, res) => res.render('registro', { titulo: 'Crear cuenta', errores: [], datos: {} }));

router.post('/registro', (req, res) => {
  const db = req.app.get('db');
  const datos = {
    nombre: (req.body.nombre || '').trim(),
    email: (req.body.email || '').trim().toLowerCase(),
    documento: (req.body.documento || '').trim(),
    telefono: (req.body.telefono || '').trim(),
  };
  const errores = validarRegistro({ ...datos, password: req.body.password, password2: req.body.password2 });
  if (!errores.length && db.prepare('SELECT 1 FROM usuarios WHERE email = ?').get(datos.email)) {
    errores.push('Ya existe una cuenta con ese correo.');
  }
  if (errores.length) return res.status(400).render('registro', { titulo: 'Crear cuenta', errores, datos });
  let ids;
  try {
    ids = registrarCliente(db, { ...datos, password: req.body.password });
  } catch (e) {
    if (e.message !== 'CI_DUPLICADO') throw e;
    errores.push('Ese CI ya está registrado como cliente. Comunícate con la oficina para activar tu acceso.');
    return res.status(400).render('registro', { titulo: 'Crear cuenta', errores, datos });
  }
  iniciarSesion(req, res, { id: ids.usuarioId, clienteId: ids.clienteId, nombre: datos.nombre, email: datos.email, rol: 'cliente' });
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

module.exports = router;
