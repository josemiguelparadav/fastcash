'use strict';
// Usuarios master: cada persona del equipo con su propio correo y contraseña.
const express = require('express');
const bcrypt = require('bcryptjs');
const { flash, entero } = require('../../middleware/auth');
const { crearUsuario, validarMaster, validarClave, cambiarClave, hacerMaster } = require('../../lib/usuarios');

const router = express.Router();

function listar(db) {
  return db.prepare("SELECT id, nombre, email, creado_en FROM usuarios WHERE rol = 'admin' ORDER BY id").all();
}

function pagina(req, res, { errores = [], datos = {}, erroresClave = [] } = {}, status = 200) {
  const db = req.app.get('db');
  const portal = db.prepare("SELECT id, nombre, email, creado_en FROM usuarios WHERE rol = 'cliente' AND password_hash != '!' ORDER BY id DESC").all();
  res.status(status).render('admin/usuarios', { titulo: 'Usuarios', masters: listar(db), portal, errores, datos, erroresClave });
}

router.get('/', (req, res) => pagina(req, res));

router.post('/', (req, res) => {
  const db = req.app.get('db');
  const datos = { nombre: (req.body.nombre || '').trim(), email: (req.body.email || '').trim().toLowerCase() };
  const errores = validarMaster(db, { ...datos, password: req.body.password, password2: req.body.password2 });
  if (errores.length) return pagina(req, res, { errores, datos }, 400);
  crearUsuario(db, { ...datos, password: req.body.password, rol: 'admin' });
  flash(req, 'ok', `Usuario master creado: ${datos.email}. Ya puede ingresar con su contraseña.`);
  res.redirect('/admin/usuarios');
});

router.post('/:id/hacer-master', (req, res) => {
  const db = req.app.get('db');
  const u = db.prepare("SELECT email FROM usuarios WHERE id = ? AND rol = 'cliente'").get(entero(req.params.id));
  if (u && hacerMaster(db, u.email)) flash(req, 'ok', `${u.email} ahora es usuario master.`);
  res.redirect('/admin/usuarios');
});

router.post('/clave', (req, res) => {
  const db = req.app.get('db');
  const yo = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(req.session.usuario.id);
  const erroresClave = [];
  if (!yo || !bcrypt.compareSync(String(req.body.actual || ''), yo.password_hash)) erroresClave.push('La contraseña actual no es correcta.');
  erroresClave.push(...validarClave(req.body.password, req.body.password2));
  if (erroresClave.length) return pagina(req, res, { erroresClave }, 400);
  cambiarClave(db, yo.id, req.body.password);
  flash(req, 'ok', 'Tu contraseña fue cambiada.');
  res.redirect('/admin/usuarios');
});

router.post('/:id/eliminar', (req, res) => {
  const db = req.app.get('db');
  const id = entero(req.params.id);
  if (id === req.session.usuario.id) {
    flash(req, 'error', 'No puedes eliminar tu propio usuario.');
  } else if (db.prepare("SELECT 1 FROM usuarios WHERE id = ? AND rol = 'admin'").get(id)) {
    // Se conserva el historial (pagos, documentos) que registró: solo se le quita el acceso.
    db.prepare("UPDATE usuarios SET rol = 'cliente', password_hash = '!' WHERE id = ?").run(id);
    flash(req, 'ok', 'Se quitó el acceso a ese usuario.');
  }
  res.redirect('/admin/usuarios');
});

module.exports = router;
