'use strict';
// Prueba de punta a punta por HTTP: registro → solicitud → aprobación → pago.
const test = require('node:test');
const assert = require('node:assert/strict');
const { abrir } = require('../src/db');
const { crearApp } = require('../src/app');
const { crearUsuario } = require('../src/lib/usuarios');

function cliente(base) {
  let cookie = '';
  async function pedir(metodo, ruta, form) {
    const res = await fetch(base + ruta, {
      method: metodo,
      redirect: 'manual',
      headers: { cookie, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const html = await res.text();
    return { status: res.status, location: res.headers.get('location'), html };
  }
  async function csrf(ruta) {
    const { html } = await pedir('GET', ruta);
    return html.match(/name="_csrf" value="([^"]+)"/)[1];
  }
  return {
    get: (r) => pedir('GET', r),
    post: async (r, form, desde) => pedir('POST', r, { ...form, _csrf: await csrf(desde || r) }),
    postSinToken: (r, form) => pedir('POST', r, form),
  };
}

test('flujo web completo', async (t) => {
  const db = abrir(':memory:');
  crearUsuario(db, { nombre: 'Admin', email: 'admin@test.com', password: 'admin12345', rol: 'admin' });
  const server = crearApp({ db, secreto: 'test' }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const anon = cliente(base);
  assert.equal((await anon.get('/')).status, 200);
  assert.equal((await anon.get('/admin')).location, '/login');

  // CSRF obligatorio
  assert.equal((await anon.postSinToken('/login', { email: 'x', password: 'y' })).status, 403);

  // Registro de cliente
  const ana = cliente(base);
  const reg = await ana.post('/registro', {
    nombre: 'Ana Pérez', email: 'ana@test.com', documento: '1234567', telefono: '70000000', password: 'secreta123', password2: 'secreta123',
  });
  assert.equal(reg.status, 302);
  assert.equal(reg.location, '/mi-cuenta');
  assert.equal((await ana.get('/admin')).status, 403);

  // Solicitud con error de validación
  const mala = await ana.post('/mi-cuenta/solicitar', { monto: '10', plazo_meses: '6', frecuencia: 'mensual' }, '/mi-cuenta/solicitar');
  assert.equal(mala.status, 400);

  // Solicitud válida
  const ok = await ana.post('/mi-cuenta/solicitar', {
    monto: '3000', plazo_meses: '3', frecuencia: 'mensual', ingreso_mensual: '8000', gastos_mensuales: '2000',
    deudas_mensuales: '0', tipo_empleo: 'dependiente', antiguedad_meses: '24', acepto: '1',
  }, '/mi-cuenta/solicitar');
  assert.equal(ok.status, 302);
  const solId = ok.location.split('/').pop();
  assert.match((await ana.get(ok.location)).html, /califica de forma preliminar/);

  // Admin aprueba
  const adm = cliente(base);
  assert.equal((await adm.post('/login', { email: 'admin@test.com', password: 'admin12345' })).location, '/admin');
  assert.match((await adm.get('/admin')).html, /Solicitudes pendientes/);
  const det = await adm.get(`/admin/solicitudes/${solId}`);
  assert.match(det.html, /Evaluación de crédito/);
  const apr = await adm.post(`/admin/solicitudes/${solId}/aprobar`, { tasa_anual: '36', monto: '3000', fecha_desembolso: '2026-01-05' }, `/admin/solicitudes/${solId}`);
  assert.equal(apr.status, 302);
  const prestamoUrl = apr.location;
  assert.match(prestamoUrl, /^\/admin\/prestamos\/\d+$/);

  // Registrar pago
  const pago = await adm.post(`${prestamoUrl}/pagos`, { monto: '500', fecha: '2026-01-20', metodo: 'efectivo' }, prestamoUrl);
  assert.equal(pago.status, 302);
  assert.match((await adm.get(prestamoUrl)).html, /Pago registrado correctamente/);

  // El cliente ve su préstamo, pero no el de otros
  const prestamoId = prestamoUrl.split('/').pop();
  assert.match((await ana.get(`/mi-cuenta/prestamos/${prestamoId}`)).html, /Plan de pagos/);
  const otro = cliente(base);
  await otro.post('/registro', { nombre: 'Otro Cliente', email: 'otro@test.com', documento: '7654321', telefono: '71111111', password: 'secreta123', password2: 'secreta123' });
  assert.equal((await otro.get(`/mi-cuenta/prestamos/${prestamoId}`)).status, 404);
});
