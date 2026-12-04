'use strict';
// Enlaces de contacto para el CRM de cobranza: WhatsApp, llamada y correo.

/** Normaliza un teléfono a formato internacional sin '+' (Bolivia: 591 + 8 dígitos). */
function telefonoInternacional(telefono, codigoPais = '591') {
  let d = String(telefono || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length <= 8) d = codigoPais + d;
  return d.length >= 10 ? d : null;
}

function enlaceWhatsApp(telefono, mensaje, codigoPais) {
  const t = telefonoInternacional(telefono, codigoPais);
  if (!t) return null;
  return `https://wa.me/${t}${mensaje ? `?text=${encodeURIComponent(mensaje)}` : ''}`;
}

function enlaceLlamada(telefono, codigoPais) {
  const t = telefonoInternacional(telefono, codigoPais);
  return t ? `tel:+${t}` : null;
}

function enlaceCorreo(email, asunto, cuerpo) {
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  const q = new URLSearchParams();
  if (asunto) q.set('subject', asunto);
  if (cuerpo) q.set('body', cuerpo);
  const qs = q.toString().replace(/\+/g, '%20');
  return `mailto:${email}${qs ? `?${qs}` : ''}`;
}

/** Reemplaza {campo} en una plantilla. */
function rellenar(plantilla, datos) {
  return String(plantilla || '').replace(/\{(\w+)\}/g, (m, k) => (datos[k] !== undefined && datos[k] !== null ? String(datos[k]) : m));
}

module.exports = { telefonoInternacional, enlaceWhatsApp, enlaceLlamada, enlaceCorreo, rellenar };
