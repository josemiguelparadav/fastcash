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
    cookie: () => cookie,
    post: async (r, form, desde) => pedir('POST', r, { ...form, _csrf: await csrf(desde || r) }),
    postSinToken: (r, form) => pedir('POST', r, form),
    subir: async (r, fd) => {
      const res = await fetch(base + r, { method: 'POST', redirect: 'manual', headers: { cookie }, body: fd });
      return { status: res.status, location: res.headers.get('location'), html: await res.text() };
    },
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

  // CSRF obligatorio: un formulario sin token no hace nada y vuelve a la página
  const sinToken = await anon.postSinToken('/login', { email: 'x', password: 'y' });
  assert.equal(sinToken.status, 303);
  assert.equal(sinToken.location, '/login');
  assert.match((await anon.get('/login')).html, /desactualizada/);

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
  assert.match((await adm.get('/admin')).html, /Por cobrar/);
  const det = await adm.get(`/admin/solicitudes/${solId}`);
  assert.match(det.html, /Evaluación de crédito/);
  const apr = await adm.post(`/admin/solicitudes/${solId}/aprobar`, { tasa: '10', monto: '3000', fecha_desembolso: '2026-01-05' }, `/admin/solicitudes/${solId}`);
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

  // Registrarse con un CI que ya tiene ficha no da acceso a esa ficha
  const intruso = cliente(base);
  const dup = await intruso.post('/registro', { nombre: 'Intruso', email: 'intruso@test.com', documento: '1234567', telefono: '72222222', password: 'secreta123', password2: 'secreta123' });
  assert.equal(dup.status, 400);
  assert.match(dup.html, /ya está registrado/);
});

test('panel admin: cliente, crédito directo, cobranza, calendario, pago rápido, documentos', async (t) => {
  const os = require('node:os');
  const fs = require('node:fs');
  const path = require('node:path');
  process.env.DOCS_PATH = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-docs-'));
  t.after(() => fs.rmSync(process.env.DOCS_PATH, { recursive: true, force: true }));
  const fechas = require('../src/lib/fechas');
  const db = abrir(':memory:');
  crearUsuario(db, { nombre: 'Admin', email: 'admin@test.com', password: 'admin12345', rol: 'admin' });
  const server = crearApp({ db, secreto: 'test' }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const adm = cliente(base);
  await adm.post('/login', { email: 'admin@test.com', password: 'admin12345' });

  const cl = await adm.post('/admin/clientes', { nombre: 'Beatriz Prueba', ci: '5550001', telefono: '70012345', email: 'bea@test.com', institucion: 'UAGRM' }, '/admin/clientes/nuevo');
  assert.equal(cl.status, 302);
  const clienteUrl = cl.location;
  const clienteId = clienteUrl.split('/').pop();
  assert.equal((await adm.post('/admin/clientes', { nombre: 'Duplicado', ci: '5550001' }, '/admin/clientes/nuevo')).status, 400);

  db.prepare("INSERT INTO carteras (nombre, inversionista, rendimiento_mensual) VALUES ('Cartera 2', 'Inv', 5)").run();
  const hace40 = fechas.sumarDias(fechas.hoy(), -40);
  const cr = await adm.post('/admin/creditos', { cliente_id: clienteId, cartera_id: '1', sistema: 'plano', tasa: '10', monto: '4000', plazo: '4', frecuencia: 'mensual', fecha_desembolso: hace40, descripcion: 'Artículos' }, '/admin/creditos/nuevo');
  assert.equal(cr.status, 302);
  const credito = await adm.get(cr.location);
  assert.match(credito.html, /Bs\s?1\.400,00/);
  assert.match((await adm.get(`${cr.location}/recibo`)).html, /Recibo de crédito/);

  const sim = JSON.parse((await adm.get('/admin/creditos/simular?monto=10000&plazo=5&tasa=10&sistema=plano&frecuencia=mensual&fecha_primera_cuota=2026-11-01')).html);
  assert.equal(sim.cuota, 300_000);

  // Cobranza: la primera cuota está vencida
  const cob = await adm.get('/admin/cobranza');
  assert.match(cob.html, /Beatriz Prueba/);
  assert.match(cob.html, /canal=whatsapp/);
  // Contactar por WhatsApp redirige a wa.me con el mensaje y deja registro
  const cuotaId = db.prepare('SELECT id FROM cuotas ORDER BY numero LIMIT 1').get().id;
  const wa = await adm.get(`/admin/contactar?canal=whatsapp&cliente=${clienteId}&cuota=${cuotaId}`);
  assert.equal(wa.status, 302);
  assert.match(wa.location, /^https:\/\/wa\.me\/59170012345\?text=/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gestiones WHERE tipo = 'whatsapp'").get().n, 1);

  // Calendario e .ics
  const venc = db.prepare('SELECT fecha_vencimiento FROM cuotas WHERE id = ?').get(cuotaId).fecha_vencimiento;
  assert.match((await adm.get(`/admin/calendario?mes=${venc.slice(0, 7)}&dia=${venc}`)).html, /Beatriz Prueba/);
  assert.match((await adm.get('/admin/calendario.ics')).html, /BEGIN:VCALENDAR[\s\S]*TRIGGER:-P1D/);

  // Pago rápido
  const pg = await adm.post(`/admin/cuotas/${cuotaId}/pagar`, { metodo: 'qr', volver: '/admin/cobranza' }, '/admin/cobranza');
  assert.equal(pg.location, '/admin/cobranza');
  assert.equal(db.prepare('SELECT estado FROM cuotas WHERE id = ?').get(cuotaId).estado, 'pagada');
  assert.equal((await adm.post(`/admin/cuotas/${cuotaId}/pagar`, { volver: 'https://malo.com' }, '/admin/cobranza')).location, cr.location);

  // Gestión / promesa
  await adm.post('/admin/gestiones', { cliente_id: clienteId, tipo: 'promesa', fecha_promesa: fechas.hoy(), nota: 'Paga el lunes' }, clienteUrl);
  assert.match((await adm.get(clienteUrl)).html, /Paga el lunes/);

  // Subir documento (multipart) y descargarlo
  const ficha = await adm.get(clienteUrl);
  const token = ficha.html.match(/name="_csrf" value="([^"]+)"/)[1];
  const fd = new FormData();
  fd.append('tipo', 'ci_anverso');
  fd.append('archivos', new Blob(['%PDF-1.4 prueba'], { type: 'application/pdf' }), 'ci.pdf');
  const subida = await adm.subir(`${clienteUrl}/documentos?_csrf=${encodeURIComponent(token)}`, fd);
  assert.equal(subida.status, 302);
  const doc = db.prepare('SELECT * FROM documentos').get();
  assert.equal(doc.nombre_original, 'ci.pdf');
  const bajada = await adm.get(`${clienteUrl}/documentos/${doc.id}`);
  assert.equal(bajada.html, '%PDF-1.4 prueba');
  assert.equal((await adm.get(`/admin/clientes/999/documentos/${doc.id}`)).status, 404);
  const rechazo = new FormData();
  rechazo.append('tipo', 'otro');
  rechazo.append('archivos', new Blob(['MZ'], { type: 'application/x-msdownload' }), 'virus.exe');
  await adm.subir(`${clienteUrl}/documentos?_csrf=${encodeURIComponent(token)}`, rechazo);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documentos').get().n, 1);

  // Importar cartera desde el panel (JSON + PDF)
  const imp = await adm.get('/admin/importar');
  const tk = imp.html.match(/name="_csrf" value="([^"]+)"|_csrf=([^"&]+)/);
  const tokenImp = decodeURIComponent(tk[1] || tk[2]);
  const fdi = new FormData();
  fdi.append('cartera', new Blob([JSON.stringify({ carteras: [{ clave: 'x', nombre: 'Cartera X', rendimiento_mensual: 5 }], clientes: [
    { nombre: 'Importada Prueba', ci: '5550099', telefono: '70000099', documentos: [{ archivo: 'exp.pdf', tipo: 'expediente' }],
      prestamos: [{ cartera: 'x', monto: 4000, plazo: 4, fecha_desembolso: '2026-09-01', cuotas_pagadas: 1 }] }] })], { type: 'application/json' }), 'cartera.json');
  fdi.append('archivos', new Blob(['%PDF-1.4 exp'], { type: 'application/pdf' }), 'exp.pdf');
  const ri = await adm.subir(`/admin/importar?_csrf=${encodeURIComponent(tokenImp)}`, fdi);
  assert.equal(ri.status, 200);
  assert.match(ri.html, /<strong>1<\/strong> clientes nuevos/);
  const nuevo = db.prepare("SELECT id FROM clientes WHERE ci = '5550099'").get();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documentos WHERE cliente_id = ?').get(nuevo.id).n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM cuotas c JOIN prestamos p ON p.id = c.prestamo_id WHERE p.cliente_id = ? AND c.estado = 'pagada'").get(nuevo.id).n, 1);

  for (const r of ['/admin', '/admin/proyeccion', '/admin/carteras', '/admin/prestamos', '/admin/clientes', '/admin/configuracion', '/admin/solicitudes', '/admin/cobranza?vista=promesas']) {
    assert.equal((await adm.get(r)).status, 200, r);
  }
});

test('usuarios master: primer arranque, crear masters y cambiar contraseña', async (t) => {
  const db = abrir(':memory:');
  const server = crearApp({ db, secreto: 'test' }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  // Sin master, todo lleva a /configurar (no hay clave por defecto)
  const anon = cliente(base);
  assert.equal((await anon.get('/')).location, '/configurar');
  assert.equal((await anon.get('/login')).location, '/configurar');
  assert.equal((await anon.post('/configurar', { nombre: 'Bruna', email: 'bruna@test.com', password: 'corta', password2: 'corta' })).status, 400);
  const cfg = await anon.post('/configurar', { nombre: 'Bruna Alvarez', email: 'Bruna@Test.com', password: 'claveSegura1', password2: 'claveSegura1' });
  assert.equal(cfg.location, '/admin');
  const pan = await anon.get('/admin');
  assert.equal(pan.status, 200);
  assert.match(pan.html, /Master/);
  // Ya existe: /configurar no permite crear otro
  const otro = cliente(base);
  assert.equal((await otro.get('/configurar')).location, '/login');
  assert.equal((await otro.get('/')).status, 200);

  // Un master crea otro master
  assert.equal((await anon.get('/admin/usuarios')).status, 200);
  assert.equal((await anon.post('/admin/usuarios', { nombre: 'Socio Uno', email: 'bruna@test.com', password: 'claveSocio1', password2: 'claveSocio1' })).status, 400);
  assert.equal((await anon.post('/admin/usuarios', { nombre: 'Socio Uno', email: 'socio@test.com', password: 'claveSocio1', password2: 'claveSocio1' })).location, '/admin/usuarios');
  const socio = cliente(base);
  assert.equal((await socio.post('/login', { email: 'socio@test.com', password: 'claveSocio1' })).location, '/admin');

  // Cambiar mi contraseña
  assert.equal((await socio.post('/admin/usuarios/clave', { actual: 'mala', password: 'nuevaClave9', password2: 'nuevaClave9' }, '/admin/usuarios')).status, 400);
  assert.equal((await socio.post('/admin/usuarios/clave', { actual: 'claveSocio1', password: 'nuevaClave9', password2: 'nuevaClave9' }, '/admin/usuarios')).location, '/admin/usuarios');
  assert.equal((await cliente(base).post('/login', { email: 'socio@test.com', password: 'claveSocio1' })).status, 401);
  assert.equal((await cliente(base).post('/login', { email: 'socio@test.com', password: 'nuevaClave9' })).location, '/admin');

  // Quitar acceso a otro master (no a uno mismo)
  const socioId = db.prepare("SELECT id FROM usuarios WHERE email = 'socio@test.com'").get().id;
  await anon.post(`/admin/usuarios/${socioId}/eliminar`, {}, '/admin/usuarios');
  assert.equal((await cliente(base).post('/login', { email: 'socio@test.com', password: 'nuevaClave9' })).status, 401);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM usuarios WHERE rol = 'admin'").get().n, 1);
});

test('la sesión del master sobrevive a un reinicio de la app', async (t) => {
  const db = abrir(':memory:');
  crearUsuario(db, { nombre: 'Admin', email: 'admin@test.com', password: 'admin12345', rol: 'admin' });
  const s1 = crearApp({ db, secreto: 'fijo' }).listen(0);
  const base1 = `http://127.0.0.1:${s1.address().port}`;
  const adm = cliente(base1);
  await adm.post('/login', { email: 'admin@test.com', password: 'admin12345' });
  assert.equal((await adm.get('/admin')).status, 200);
  const token = (await adm.get('/admin/usuarios')).html.match(/name="_csrf" value="([^"]+)"/)[1];
  s1.close();

  // "Reinicio": app nueva sobre la misma base, mismo secreto. La misma cookie sigue adentro.
  const s2 = crearApp({ db, secreto: 'fijo' }).listen(0);
  t.after(() => s2.close());
  const cookie = adm.cookie();
  const r = await fetch(`http://127.0.0.1:${s2.address().port}/admin`, { redirect: 'manual', headers: { cookie } });
  assert.equal(r.status, 200);
  // Un formulario abierto antes del reinicio sigue siendo válido
  const f = await fetch(`http://127.0.0.1:${s2.address().port}/admin/usuarios/clave`, {
    method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: token, actual: 'admin12345', password: 'otraClave99', password2: 'otraClave99' }).toString(),
  });
  assert.equal(f.headers.get('location'), '/admin/usuarios');
});

test('un master convierte en master a una cuenta registrada desde el portal', async (t) => {
  const db = abrir(':memory:');
  crearUsuario(db, { nombre: 'Admin', email: 'admin@test.com', password: 'admin12345', rol: 'admin' });
  const server = crearApp({ db, secreto: 'test' }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const nuevo = cliente(base);
  await nuevo.post('/registro', { nombre: 'Persona Equipo', email: 'equipo@test.com', documento: '7778889', telefono: '70012345', password: 'claveEquipo1', password2: 'claveEquipo1' });
  assert.equal((await nuevo.get('/admin')).status, 403);

  const adm = cliente(base);
  await adm.post('/login', { email: 'admin@test.com', password: 'admin12345' });
  const lista = await adm.get('/admin/usuarios');
  assert.match(lista.html, /equipo@test\.com/);
  const id = db.prepare("SELECT id FROM usuarios WHERE email = 'equipo@test.com'").get().id;
  await adm.post(`/admin/usuarios/${id}/hacer-master`, {}, '/admin/usuarios');
  // Sin salir: ya entra al panel
  assert.equal((await nuevo.get('/admin')).status, 200);
  assert.equal((await nuevo.get('/mi-cuenta')).location, '/admin');

  // También por variable de entorno
  const { promoverMastersDeEntorno } = require('../src/lib/usuarios');
  crearUsuario(db, { nombre: 'Otra', email: 'otra@test.com', password: 'claveOtra12' });
  promoverMastersDeEntorno(db, { MASTERS: ' Otra@Test.com ' });
  assert.equal(db.prepare("SELECT rol FROM usuarios WHERE email = 'otra@test.com'").get().rol, 'admin');
});

test('editar crédito, cliente nuevo desde el crédito, transferir, eliminar crédito y cartera', async (t) => {
  const db = abrir(':memory:');
  crearUsuario(db, { nombre: 'Admin', email: 'admin@test.com', password: 'admin12345', rol: 'admin' });
  db.prepare("INSERT INTO carteras (nombre, inversionista, rendimiento_mensual) VALUES ('Cartera A', 'Inv A', 5), ('Cartera B', 'Inv B', 5)").run();
  const server = crearApp({ db, secreto: 'test' }).listen(0);
  t.after(() => server.close());
  const adm = cliente(`http://127.0.0.1:${server.address().port}`);
  await adm.post('/login', { email: 'admin@test.com', password: 'admin12345' });

  // Cliente nuevo directamente desde "nuevo crédito en esta cartera"
  assert.match((await adm.get('/admin/creditos/nuevo?cartera=1')).html, /Cliente nuevo/);
  const cr = await adm.post('/admin/creditos', { cliente_id: 'nuevo', nuevo_nombre: 'Cliente Ficticio Uno', nuevo_ci: '1231231', nuevo_telefono: '70012345', nuevo_institucion: 'UAGRM',
    cartera_id: '1', sistema: 'plano', tasa: '10', monto: '3000', plazo: '3', frecuencia: 'mensual', fecha_desembolso: '2026-06-27', fecha_primera_cuota: '2026-07-01' }, '/admin/creditos/nuevo');
  assert.equal(cr.status, 302);
  const id = Number(cr.location.split('/').pop());
  assert.equal(db.prepare('SELECT nombre FROM clientes WHERE ci = ?').get('1231231').nombre, 'Cliente Ficticio Uno');
  await adm.post(`/admin/cuotas/${db.prepare('SELECT id FROM cuotas WHERE prestamo_id = ? AND numero = 1').get(id).id}/pagar`, { fecha: '2026-07-01' }, `/admin/prestamos/${id}`);

  // Editar: cambia fechas y tipo a indefinido; el pago se conserva
  assert.equal((await adm.get(`/admin/prestamos/${id}/editar`)).status, 200);
  const ed = await adm.post(`/admin/prestamos/${id}/editar`, { cartera_id: '1', sistema: 'interes', tasa: '10', monto: '3000', plazo: '12', frecuencia: 'mensual', fecha_desembolso: '2026-07-10', fecha_primera_cuota: '2026-08-01' }, `/admin/prestamos/${id}/editar`);
  assert.equal(ed.location, `/admin/prestamos/${id}`);
  const p = db.prepare('SELECT * FROM prestamos WHERE id = ?').get(id);
  assert.equal(p.sistema, 'interes');
  assert.equal(p.fecha_primera_cuota, '2026-08-01');
  assert.equal(db.prepare('SELECT SUM(pagado_cents) AS s FROM cuotas WHERE prestamo_id = ?').get(id).s, 130_000);
  // Un plan menor que lo ya pagado se rechaza
  assert.equal((await adm.post(`/admin/prestamos/${id}/editar`, { sistema: 'plano', tasa: '0', monto: '100', plazo: '1', frecuencia: 'mensual', fecha_desembolso: '2026-07-10', fecha_primera_cuota: '2026-08-01' }, `/admin/prestamos/${id}/editar`)).status, 400);

  // Abono a capital: vista previa, registro y aparece en la página del crédito
  const pagina = (await adm.get(`/admin/prestamos/${id}`)).html;
  assert.match(pagina, /Abono a capital/);
  const capPorVencer = db.prepare("SELECT SUM(capital_cents) AS s FROM cuotas WHERE prestamo_id = ? AND pagado_cents = 0 AND fecha_vencimiento > date('now')").get(id).s;
  if (capPorVencer > 50_000) {
    const prev = await adm.get(`/admin/prestamos/${id}/abono-simular?monto=500&modo=cuota`);
    assert.match(prev.html, /"ok":true/);
    const ab = await adm.post(`/admin/prestamos/${id}/abono`, { monto: '500', modo: 'cuota', metodo: 'efectivo' }, `/admin/prestamos/${id}`);
    assert.equal(ab.location, `/admin/prestamos/${id}`);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pagos WHERE prestamo_id = ? AND tipo = 'abono_cuota'").get(id).n, 1);
    assert.match((await adm.get(`/admin/prestamos/${id}`)).html, /Abono a capital ·/);
  }
  assert.match((await adm.get(`/admin/prestamos/${id}/abono-simular?monto=99999999`)).html, /"ok":false/);

  // Transferir de cartera
  await adm.post(`/admin/prestamos/${id}/cartera`, { cartera_id: '2' }, `/admin/prestamos/${id}`);
  assert.equal(db.prepare('SELECT cartera_id FROM prestamos WHERE id = ?').get(id).cartera_id, 2);
  assert.match((await adm.get(`/admin/prestamos/${id}`)).html, /transferido de «Cartera A» a «Cartera B»/);

  // Cierre mensual y cancelado totalmente
  assert.match((await adm.get('/admin/carteras/2/cierre')).html, /Cierre mensual/);
  assert.equal((await adm.post('/admin/carteras/2/cierre/pagos', { mes: '2026-08', monto: '100', fecha: '2026-08-05' }, '/admin/carteras/2/cierre')).status, 302);
  assert.match((await adm.get(`/admin/prestamos/${id}`)).html, /Cancelar totalmente/);

  // Eliminar cartera: código y contraseña obligatorios
  const pag = await adm.get('/admin/carteras/2/eliminar');
  const codigo = pag.html.match(/letter-spacing:3px[^>]*>([A-Z0-9]{5})</)[1];
  const tok = pag.html.match(/name="_csrf" value="([^"]+)"/)[1];
  const mal = await adm.postSinToken('/admin/carteras/2/eliminar', { _csrf: tok, codigo, password: 'mala' });
  assert.equal(mal.status, 400);
  const pag2 = await adm.get('/admin/carteras/2/eliminar');
  const codigo2 = pag2.html.match(/letter-spacing:3px[^>]*>([A-Z0-9]{5})</)[1];
  await adm.postSinToken('/admin/carteras/2/eliminar', { _csrf: tok, codigo: codigo2.toLowerCase(), password: 'admin12345', creditos: 'conservar' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM carteras WHERE id = 2').get().n, 0);
  assert.equal(db.prepare('SELECT cartera_id FROM prestamos WHERE id = ?').get(id).cartera_id, null);

  await adm.post(`/admin/prestamos/${id}/cancelar`, { monto: '0', fecha: '2026-08-05' }, `/admin/prestamos/${id}`);
  assert.equal(db.prepare('SELECT estado FROM prestamos WHERE id = ?').get(id).estado, 'pagado');
  assert.match((await adm.get(`/admin/prestamos/${id}`)).html, /Cancelado totalmente/);

  // Eliminar crédito con contraseña
  await adm.post(`/admin/prestamos/${id}/eliminar`, { password: 'mala' }, `/admin/prestamos/${id}`);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prestamos').get().n, 1);
  await adm.post(`/admin/prestamos/${id}/eliminar`, { password: 'admin12345' }, `/admin/prestamos/${id}`);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prestamos').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pagos').get().n, 0);
});

test('respaldo y aviso de datos no persistentes', async (t) => {
  const db = abrir(':memory:');
  crearUsuario(db, { nombre: 'Admin', email: 'admin@test.com', password: 'admin12345', rol: 'admin' });
  const server = crearApp({ db, secreto: 'test', avisoAlmacen: 'Render BORRA' }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const adm = cliente(base);
  await adm.post('/login', { email: 'admin@test.com', password: 'admin12345' });
  assert.match((await adm.get('/admin')).html, /no se están guardando/);
  const r = await fetch(base + '/admin/configuracion/respaldo', { headers: { cookie: adm.cookie() } });
  assert.equal(r.status, 200);
  assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0, 15).toString(), 'SQLite format 3');
});
