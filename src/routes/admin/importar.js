'use strict';
// Importar cartera desde el panel: el archivo cartera.json más los PDFs del expediente.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const { importarCartera } = require('../../lib/importar');
const svc = require('../../lib/servicio');
const { flash } = require('../../middleware/auth');

const router = express.Router();
const subida = multer({
  dest: path.join(os.tmpdir(), 'fastcash-import'),
  limits: { fileSize: 25 * 1024 * 1024, files: 60 },
  fileFilter(req, file, cb) {
    const ok = file.fieldname === 'cartera' ? /\.json$/i.test(file.originalname) : /\.(pdf|jpe?g|png|webp|heic)$/i.test(file.originalname);
    cb(null, ok);
  },
});

router.get('/', (req, res) => res.render('admin/importar', { titulo: 'Importar cartera', resultado: null, avisos: [] }));

router.post('/', (req, res, next) => {
  subida.fields([{ name: 'cartera', maxCount: 1 }, { name: 'archivos', maxCount: 50 }])(req, res, (err) => {
    const temporales = Object.values(req.files || {}).flat();
    const limpiar = () => temporales.forEach((f) => fs.rmSync(f.path, { force: true }));
    if (err) {
      limpiar();
      flash(req, 'error', err.code === 'LIMIT_FILE_SIZE' ? 'Cada archivo puede pesar hasta 25 MB.' : 'No se pudieron subir los archivos.');
      return res.redirect('/admin/importar');
    }
    try {
      const json = req.files?.cartera?.[0];
      if (!json) {
        flash(req, 'error', 'Selecciona el archivo cartera.json.');
        return res.redirect('/admin/importar');
      }
      let datos;
      try { datos = JSON.parse(fs.readFileSync(json.path, 'utf8')); } catch { throw new svc.ErrorNegocio('El archivo no es un JSON válido'); }
      // Los PDFs se buscan por su nombre original (renombrados con el prefijo del archivo también).
      const porNombre = new Map((req.files?.archivos || []).map((f) => [path.basename(f.originalname).toLowerCase(), f]));
      const avisos = [];
      const db = req.app.get('db');
      const resultado = importarCartera(db, datos, {
        adminId: req.session.usuario.id,
        buscarArchivo: (nombre) => {
          const f = porNombre.get(path.basename(nombre).toLowerCase());
          if (!f) return null;
          const destino = path.join(path.dirname(f.path), path.basename(f.originalname));
          fs.renameSync(f.path, destino);
          f.path = destino;
          return destino;
        },
        avisar: (m) => avisos.push(m),
      });
      limpiar();
      res.render('admin/importar', { titulo: 'Importar cartera', resultado, avisos });
    } catch (e) {
      limpiar();
      if (!(e instanceof svc.ErrorNegocio)) return next(e);
      flash(req, 'error', e.message);
      res.redirect('/admin/importar');
    }
  });
});

module.exports = router;
