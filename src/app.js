'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const { leerConfig } = require('./db');
const { ETIQUETAS_FRECUENCIA, SISTEMAS } = require('./lib/amortizacion');
const { TIPOS_EMPLEO } = require('./lib/scoring');
const fechas = require('./lib/fechas');
const contacto = require('./lib/contacto');
const { hayMaster } = require('./lib/usuarios');
const { AlmacenSqlite } = require('./lib/sesiones');

function crearApp({ db, secreto = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'), avisoAlmacen = null }) {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.set('db', db);
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });
  app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));
  app.use(express.urlencoded({ extended: false, limit: '50kb' }));
  app.use(
    session({
      name: '__session', // Firebase Hosting solo reenvía la cookie "__session" a Cloud Run
      secret: secreto,
      store: new AlmacenSqlite(db),
      resave: false,
      saveUninitialized: false,
      rolling: true, // cada visita renueva el plazo: quien usa la app no tiene que volver a ingresar
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.COOKIE_SECURE === '1',
        maxAge: 1000 * 60 * 60 * 24 * 30, // 30 días sin usarla
      },
    })
  );

  app.use((req, res, next) => {
    if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
    next();
  });

  // El rol se lee de la base en cada visita: si un master convierte a alguien en master (o le quita el acceso),
  // el cambio vale al instante, sin tener que salir y volver a entrar.
  app.use((req, res, next) => {
    const u = req.session.usuario;
    if (!u) return next();
    const fila = db.prepare('SELECT rol, nombre, password_hash FROM usuarios WHERE id = ?').get(u.id);
    if (!fila || fila.password_hash === '!') { delete req.session.usuario; return next(); }
    if (fila.rol !== u.rol) {
      u.rol = fila.rol;
      if (fila.rol === 'cliente') u.clienteId = db.prepare('SELECT id FROM clientes WHERE usuario_id = ?').get(u.id)?.id || null;
    }
    // Un master que abre el portal de cliente (p. ej. se registró ahí antes de ser master) va al panel.
    if (u.rol === 'admin' && req.path.startsWith('/mi-cuenta')) return res.redirect('/admin');
    next();
  });

  // Variables y helpers disponibles en todas las vistas.
  app.use((req, res, next) => {
    const config = leerConfig(db);
    const fmt = new Intl.NumberFormat('es-BO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    res.locals.config = config;
    res.locals.usuario = req.session.usuario || null;
    res.locals.avisoAlmacen = avisoAlmacen;
    res.locals.csrf = req.session.csrf;
    res.locals.ruta = req.path;
    res.locals.hoyStr = fechas.hoy();
    res.locals.flash = req.session.flash || null;
    delete req.session.flash;
    res.locals.dinero = (cents) => `${config.moneda} ${fmt.format((cents || 0) / 100)}`;
    res.locals.num = (cents) => ((cents || 0) / 100).toFixed(2);
    res.locals.fecha = (f) => {
      if (!f) return '—';
      const [a, m, d] = String(f).slice(0, 10).split('-');
      return `${d}/${m}/${a}`;
    };
    // Mensaje de cobro listo para WhatsApp/correo, según la cuota esté por vencer o vencida.
    res.locals.mensajeCobro = (cl, cuota) => {
      const empresa = config.razon_social || config.nombre_empresa;
      const nombre = String(cl.nombre || '').split(' ')[0];
      if (!cuota) return `Hola ${nombre}, le saluda ${empresa}.`;
      const dias = fechas.diasEntre(cuota.fecha_vencimiento, res.locals.hoyStr);
      const pendiente = cuota.monto_cents - cuota.pagado_cents + cuota.mora_cents - cuota.mora_pagada_cents;
      return contacto.rellenar(dias > 0 ? config.plantilla_mora : config.plantilla_recordatorio, {
        nombre, empresa, cuota: cuota.plazo ? `${cuota.numero}/${cuota.plazo}` : cuota.numero,
        monto: res.locals.dinero(pendiente), fecha: res.locals.fecha(cuota.fecha_vencimiento), dias,
      });
    };
    res.locals.telValido = (t) => Boolean(contacto.telefonoInternacional(t, config.codigo_pais));
    res.locals.correoValido = (e) => Boolean(contacto.enlaceCorreo(e));
    res.locals.diasEntre = fechas.diasEntre;
    res.locals.tasaTxt = (p) => `${Number(p.tasa)}% ${p.sistema === 'frances' ? 'anual' : 'mensual'}`;
    res.locals.SISTEMAS = SISTEMAS;
    res.locals.ESTADOS = { activo: 'Activo', en_mora: 'En mora', pagado: 'Cancelado totalmente' };
    res.locals.METODOS_PAGO = { efectivo: 'Efectivo', transferencia: 'Transferencia', qr: 'QR', debito_automatico: 'Débito automático', descuento_planilla: 'Descuento por planilla' };
    res.locals.FRECUENCIAS = ETIQUETAS_FRECUENCIA;
    res.locals.TIPOS_EMPLEO = TIPOS_EMPLEO;
    next();
  });

  // Protección CSRF: token por sesión en todos los formularios POST.
  app.use((req, res, next) => {
    if (req.method === 'POST') {
      // Los formularios con archivos (multipart) envían el token en la URL.
      const enviado = String(req.body?._csrf || req.query._csrf || '');
      const esperado = req.session.csrf;
      const ok = enviado.length === esperado.length && crypto.timingSafeEqual(Buffer.from(enviado), Buffer.from(esperado));
      if (!ok) {
        // Formulario viejo (p. ej. la página quedó abierta durante una actualización): se vuelve a la página
        // con un token nuevo en lugar de mostrar un error. Si ya hay sesión, no se pierde.
        const volver = req.path === '/login' || req.path === '/configurar' ? req.path : (req.get('referer') || '').replace(/^https?:\/\/[^/]+/, '');
        if (volver && volver.startsWith('/') && !volver.startsWith('//')) {
          req.session.flash = { tipo: 'error', mensaje: 'La página estaba desactualizada. Vuelve a enviar el formulario.' };
          return req.session.save(() => res.redirect(303, volver));
        }
        return res.status(403).render('error', { titulo: 'Formulario vencido', mensaje: 'Vuelve a abrir la página e inténtalo de nuevo.' });
      }
    }
    next();
  });

  // Primer arranque: mientras no exista ningún usuario master, todo lleva a crearlo.
  let masterListo = false;
  app.use((req, res, next) => {
    if (masterListo || req.path === '/configurar') return next();
    if (hayMaster(db)) { masterListo = true; return next(); }
    res.redirect('/configurar');
  });

  app.use('/', require('./routes/publico'));
  app.use('/mi-cuenta', require('./routes/cliente'));
  app.use('/admin', require('./routes/admin/index'));

  app.use((req, res) => res.status(404).render('error', { titulo: 'Página no encontrada', mensaje: 'La página que buscas no existe.' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).render('error', { titulo: 'Error', mensaje: 'Ocurrió un error inesperado.' });
  });
  return app;
}

module.exports = { crearApp };
