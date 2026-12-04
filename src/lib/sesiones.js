'use strict';
// Sesiones guardadas en la misma base SQLite: sobreviven reinicios y despliegues,
// así el usuario no vuelve a ver "Sesión expirada" cada vez que se actualiza la app.
const session = require('express-session');

class AlmacenSqlite extends session.Store {
  constructor(db) {
    super();
    this.db = db;
    db.exec('CREATE TABLE IF NOT EXISTS sesiones (sid TEXT PRIMARY KEY, datos TEXT NOT NULL, expira INTEGER NOT NULL)');
    this.limpiar();
    this.timer = setInterval(() => this.limpiar(), 60 * 60 * 1000);
    this.timer.unref();
  }

  limpiar() {
    this.db.prepare('DELETE FROM sesiones WHERE expira < ?').run(Date.now());
  }

  expira(sess) {
    const e = sess?.cookie?.expires;
    return e ? new Date(e).getTime() : Date.now() + 24 * 60 * 60 * 1000;
  }

  get(sid, cb) {
    try {
      const fila = this.db.prepare('SELECT datos, expira FROM sesiones WHERE sid = ?').get(sid);
      if (!fila || fila.expira < Date.now()) return cb(null, null);
      cb(null, JSON.parse(fila.datos));
    } catch (e) { cb(e); }
  }

  set(sid, sess, cb = () => {}) {
    try {
      this.db.prepare('INSERT INTO sesiones (sid, datos, expira) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET datos = excluded.datos, expira = excluded.expira')
        .run(sid, JSON.stringify(sess), this.expira(sess));
      cb(null);
    } catch (e) { cb(e); }
  }

  touch(sid, sess, cb = () => {}) {
    try {
      this.db.prepare('UPDATE sesiones SET expira = ? WHERE sid = ?').run(this.expira(sess), sid);
      cb(null);
    } catch (e) { cb(e); }
  }

  destroy(sid, cb = () => {}) {
    try {
      this.db.prepare('DELETE FROM sesiones WHERE sid = ?').run(sid);
      cb(null);
    } catch (e) { cb(e); }
  }
}

module.exports = { AlmacenSqlite };
