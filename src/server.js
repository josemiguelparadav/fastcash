'use strict';
const { abrir } = require('./db');
const { crearApp } = require('./app');
const { asegurarAdmin, promoverMastersDeEntorno } = require('./lib/usuarios');
const { cargarCarteraInicial } = require('./lib/cartera-inicial');
const { resolverRutas, avisoAlmacen } = require('./lib/almacen');

const rutas = resolverRutas();
if (rutas.docs && !process.env.DOCS_PATH) process.env.DOCS_PATH = rutas.docs;
const archivo = rutas.db;
const aviso = avisoAlmacen(archivo);
console.log(`Base de datos: ${archivo}${aviso ? '  ⚠️  NO PERSISTENTE' : ''}`);
if (aviso) console.warn('⚠️  ' + aviso);
const db = abrir(archivo);
asegurarAdmin(db);
promoverMastersDeEntorno(db);
cargarCarteraInicial(db);

if (!process.env.SESSION_SECRET) {
  console.warn('⚠️  SESSION_SECRET no está definido: las sesiones se perderán al reiniciar.');
}

const puerto = Number(process.env.PORT) || 3000;
crearApp({ db, avisoAlmacen: aviso }).listen(puerto, () => {
  console.log(`FastCash escuchando en http://localhost:${puerto}`);
});
