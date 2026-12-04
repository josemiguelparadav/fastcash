'use strict';
const express = require('express');
const { requiereRol } = require('../../middleware/auth');

const router = express.Router();
router.use(requiereRol('admin'));
router.use('/', require('./panel'));
router.use('/', require('./cobranza'));
router.use('/', require('./creditos'));
router.use('/clientes', require('./clientes'));
router.use('/carteras', require('./carteras'));
router.use('/solicitudes', require('./solicitudes'));
router.use('/configuracion', require('./configuracion'));
router.use('/importar', require('./importar'));
router.use('/usuarios', require('./usuarios'));

module.exports = router;
