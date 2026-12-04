'use strict';
const path = require('node:path');
const { abrir } = require('./db');
const { crearApp } = require('./app');
const { asegurarAdmin, promoverMastersDeEntorno } = require('./lib/usuarios');
const { cargarCarteraInicial } = require('./lib/cartera-inicial');

const archivo = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'fastcash.db');
const db = abrir(archivo);
asegurarAdmin(db);
promoverMastersDeEntorno(db);
cargarCarteraInicial(db);

if (!process.env.SESSION_SECRET) {
  console.warn('⚠️  SESSION_SECRET no está definido: las sesiones se perderán al reiniciar.');
}

const puerto = Number(process.env.PORT) || 3000;
crearApp({ db }).listen(puerto, () => {
  console.log(`FastCash escuchando en http://localhost:${puerto}`);
});
